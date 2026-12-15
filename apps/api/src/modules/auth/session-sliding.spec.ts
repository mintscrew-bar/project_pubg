import { JwtService } from "@nestjs/jwt";
import { REFRESH_SESSION_MS } from "@nexus/types";
import { AuthController } from "./auth.controller";
import { AuthService } from "./auth.service";
import { JwtRefreshStrategy } from "./strategies/jwt-refresh.strategy";

/**
 * 로그인 유지 — "마지막으로 들어온 날부터 7일" (사용자 결정 2026-12-15).
 *
 * 전에는 로그인한 날부터 7일 고정이었다. 세션 행·쿠키·토큰 exp 가 모두 로그인 시점에
 * 박혀 한 번도 늘지 않아, 매일 들어오는 사람도 7일마다 풀렸다(운영 nginx 기록 12-10~15:
 * 풀린 4건 전부 쿠키 없음, 서버 거절 0건).
 *
 * 이제 갱신(/auth/refresh) 때 세션 행을 늘리고 쿠키를 다시 심는다. 토큰 exp 는 늘릴 수
 * 없으므로(토큰을 바꾸면 여러 탭이 서로의 세션을 끊는다) 세션 행만 기준으로 삼는다.
 */
const DAY = 24 * 60 * 60 * 1000;
const SECRET = "refresh-secret-for-test";

const user = {
  id: "u1",
  username: "tester",
  role: "USER",
  isBanned: false,
  banUntil: null,
  isRestricted: false,
  restrictedUntil: null,
};

function serviceWith(session: { id: string; expiresAt: Date } | null) {
  const findUnique = jest
    .fn()
    .mockResolvedValue(session ? { ...session, userId: "u1", user } : null);
  const update = jest.fn().mockResolvedValue({});
  const del = jest.fn().mockResolvedValue({});
  const service: AuthService = Object.assign(
    Object.create(AuthService.prototype),
    {
      prisma: { session: { findUnique, update, delete: del } },
      jwtService: { signAsync: jest.fn().mockResolvedValue("access.jwt") },
      configService: { get: () => undefined },
    },
  );
  return { service, update, del };
}

describe("AuthService.refreshTokens — 들어올 때마다 7일로 다시 늘린다", () => {
  it("남은 기간이 6일보다 짧으면 지금부터 7일로 늘리고 알린다", async () => {
    const { service, update } = serviceWith({
      id: "s1",
      expiresAt: new Date(Date.now() + 2 * DAY),
    });

    const before = Date.now();
    const result = await service.refreshTokens("u1", "raw.refresh.token");

    expect(result).toMatchObject({
      accessToken: "access.jwt",
      sessionRenewed: true,
    });
    expect(update).toHaveBeenCalledTimes(1);
    const { where, data } = update.mock.calls[0][0];
    expect(where).toEqual({ id: "s1" });
    const extended = (data.expiresAt as Date).getTime();
    expect(extended).toBeGreaterThanOrEqual(before + REFRESH_SESSION_MS);
    expect(extended).toBeLessThanOrEqual(Date.now() + REFRESH_SESSION_MS);
  });

  it("오늘 이미 늘린 세션은 다시 쓰지 않는다 — 15분마다 오는 갱신이 DB 를 치지 않게", async () => {
    const { service, update } = serviceWith({
      id: "s1",
      expiresAt: new Date(Date.now() + 6.5 * DAY),
    });

    const result = await service.refreshTokens("u1", "raw.refresh.token");

    expect(result).toMatchObject({
      accessToken: "access.jwt",
      sessionRenewed: false,
    });
    expect(update).not.toHaveBeenCalled();
  });

  it("7일 넘게 안 들어와 만료된 세션은 늘리지 않고 거절한다", async () => {
    const { service, update, del } = serviceWith({
      id: "s1",
      expiresAt: new Date(Date.now() - 1000),
    });

    await expect(
      service.refreshTokens("u1", "raw.refresh.token"),
    ).rejects.toThrow("Refresh token expired");
    expect(del).toHaveBeenCalledWith({ where: { id: "s1" } });
    expect(update).not.toHaveBeenCalled();
  });
});

describe("AuthController.refresh — 세션을 늘리면 쿠키도 다시 심는다", () => {
  function controllerWith(sessionRenewed: boolean) {
    const authService = {
      readRefreshTokenCookie: (value?: string) => value ?? null,
      shouldUpgradeRefreshCookie: () => false,
      createRefreshCookieValue: (token: string) => `sealed(${token})`,
      refreshTokens: jest
        .fn()
        .mockResolvedValue({ accessToken: "access.jwt", sessionRenewed }),
    };
    const controller: AuthController = Object.assign(
      Object.create(AuthController.prototype),
      {
        authService,
        configService: { get: () => "production" },
        logger: { error: jest.fn() },
      },
    );
    const res = { cookie: jest.fn(), json: jest.fn((body) => body) };
    const req = {
      user: { sub: "u1" },
      cookies: { refresh_token: "raw.refresh.token" },
    };
    return { controller, req, res };
  }

  it("늘렸으면 같은 토큰을 7일짜리 쿠키로 다시 내려보낸다", async () => {
    const { controller, req, res } = controllerWith(true);

    await controller.refresh(req as never, res as never);

    expect(res.cookie).toHaveBeenCalledWith(
      "refresh_token",
      "sealed(raw.refresh.token)",
      expect.objectContaining({
        maxAge: REFRESH_SESSION_MS,
        httpOnly: true,
        path: "/api/auth",
      }),
    );
    expect(res.json).toHaveBeenCalledWith({ accessToken: "access.jwt" });
  });

  it("늘리지 않았으면 쿠키를 건드리지 않는다", async () => {
    const { controller, req, res } = controllerWith(false);

    await controller.refresh(req as never, res as never);

    expect(res.cookie).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({ accessToken: "access.jwt" });
  });
});

describe("JwtRefreshStrategy — 만료는 세션 행으로만 본다", () => {
  type Outcome = { ok: boolean; user?: unknown };

  /** passport 가 하는 것처럼 전략을 한 번 돌려 통과·거절을 받는다 */
  function run(token: string): Promise<Outcome> {
    const strategy = new JwtRefreshStrategy(
      { get: () => SECRET } as never,
      { readRefreshTokenCookie: (value?: string) => value ?? null } as never,
    ) as unknown as {
      success: (user: unknown) => void;
      fail: () => void;
      error: () => void;
      authenticate: (req: unknown) => void;
    };
    return new Promise((resolve) => {
      strategy.success = (user) => resolve({ ok: true, user });
      strategy.fail = () => resolve({ ok: false });
      strategy.error = () => resolve({ ok: false });
      strategy.authenticate({ cookies: { refresh_token: token } });
    });
  }

  const jwt = new JwtService();

  it("토큰에 박힌 7일이 지났어도 서명이 맞으면 통과시킨다 — 살아 있는 세션인지는 서비스가 본다", async () => {
    const expired = jwt.sign(
      { sub: "u1", username: "tester", role: "USER" },
      { secret: SECRET, expiresIn: -60 },
    );

    const outcome = await run(expired);

    expect(outcome.ok).toBe(true);
    expect(outcome.user).toMatchObject({ sub: "u1" });
  });

  it("서명이 다른 토큰은 여전히 거절한다", async () => {
    const forged = jwt.sign(
      { sub: "u1", username: "tester", role: "USER" },
      { secret: "another-secret", expiresIn: "7d" },
    );

    expect((await run(forged)).ok).toBe(false);
  });
});
