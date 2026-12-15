import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  UnauthorizedException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { JwtService } from "@nestjs/jwt";
import { AuthProviderType } from "@nexus/database";
import { nextSessionExpiry, shouldRenewSession } from "@nexus/types";
import * as bcrypt from "bcrypt";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  randomUUID,
} from "crypto";
import { PrismaService } from "../prisma/prisma.service";
import { RedisService } from "../redis/redis.service";
import {
  encryptSensitive,
  sensitiveLookup,
} from "../../common/security/data-protection";
import type { SignupAttribution } from "../common/signup-attribution.util";
import { isUserAccessRevoked } from "../../common/security/access-revocation";

const REFRESH_COOKIE_PREFIX = "v2";
const REFRESH_TOKEN_HASH_PREFIX = "sha256:";

export interface OAuthProfile {
  provider: "discord";
  providerId: string;
  email?: string;
  username: string;
  avatar?: string;
  metadata?: any;
}

export interface TokenPayload {
  sub: string; // User ID
  username: string;
  role: string; // UserRole: USER | MODERATOR | ADMIN
}

export interface RegisterDto {
  email: string;
  password: string;
  username: string;
  termsOfService: boolean;
  privacyPolicy: boolean;
  ageVerification: boolean;
  marketingConsent?: boolean;
}

export interface LoginDto {
  email: string;
  password: string;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly redis: RedisService,
  ) {}

  // ========================================
  // OAuth (Google, Discord)
  // ========================================

  /**
   * 필수 약관 동의(서비스/개인정보/연령)가 완료되었는지 확인
   */
  private async hasRequiredTermsAgreement(userId: string): Promise<boolean> {
    const agreement = await this.prisma.termsAgreement.findFirst({
      where: {
        userId,
        termsOfService: true,
        privacyPolicy: true,
        ageVerification: true,
      },
      select: { id: true },
    });

    return !!agreement;
  }

  /**
   * OAuth 유저 검증 및 생성
   * @returns { user, isNewUser } — isNewUser가 true이면 약관 동의 페이지로 리다이렉트 필요
   */
  async validateOAuthUser(
    profile: OAuthProfile,
  ): Promise<{ user: any; isNewUser: boolean }> {
    // 이미 연동된 OAuth 제공자가 있으면 기존 유저로 처리
    const authProvider = await this.prisma.authProvider.findUnique({
      where: {
        provider_providerId: {
          provider: profile.provider.toUpperCase() as AuthProviderType,
          providerId: profile.providerId,
        },
      },
      include: { user: true },
    });

    if (authProvider) {
      const hasTermsAgreement = await this.hasRequiredTermsAgreement(
        authProvider.userId,
      );

      // 재로그인 시 커스텀 아바타는 유지하되, Discord CDN URL이면 항상 최신으로 갱신
      // (Discord는 프로필 사진 변경 시 이전 CDN 해시를 삭제하므로 갱신 필수)
      const updateData: Record<string, string> = {};
      if (profile.avatar) {
        const current = authProvider.user.avatar ?? "";
        // 부분 문자열 매칭(cdn.discordapp.com.evil.com 우회)을 막기 위해
        // URL 호스트명을 파싱해 정확히 Discord CDN 도메인인지 확인한다.
        let isDiscordAvatar = false;
        try {
          const host = new URL(current).hostname.toLowerCase();
          isDiscordAvatar =
            host === "cdn.discordapp.com" || host.endsWith(".discordapp.com");
        } catch {
          // URL 파싱 실패(빈 값/상대경로 등)는 Discord 아바타가 아님
          isDiscordAvatar = false;
        }
        if (!current || isDiscordAvatar) {
          updateData.avatar = profile.avatar;
        }
      }

      if (Object.keys(updateData).length > 0) {
        const updated = await this.prisma.user.update({
          where: { id: authProvider.userId },
          data: updateData,
        });
        return { user: updated, isNewUser: !hasTermsAgreement };
      }
      return { user: authProvider.user, isNewUser: !hasTermsAgreement };
    }

    // 동일 이메일로 기존 계정이 있으면 OAuth 제공자 연결 (신규 아님)
    if (profile.email) {
      const emailLookupHash = sensitiveLookup(profile.email);
      const existingUser = await this.prisma.user.findFirst({
        // Legacy fallback is removed by the post-deploy backfill. It prevents
        // existing accounts from being locked out between migration and backfill.
        where: { OR: [{ emailLookupHash }, { email: profile.email }] },
      });

      if (existingUser) {
        await this.prisma.authProvider.create({
          data: {
            userId: existingUser.id,
            provider: profile.provider.toUpperCase() as AuthProviderType,
            providerId: profile.providerId,
            metadata: profile.metadata,
          },
        });
        const hasTermsAgreement = await this.hasRequiredTermsAgreement(
          existingUser.id,
        );
        return { user: existingUser, isNewUser: !hasTermsAgreement };
      }
    }

    // 완전히 새로운 유저 — 약관 동의 없이 계정만 생성
    // 약관 동의는 /auth/agree 페이지에서 명시적으로 처리 (개인정보보호법 제21조)
    const user = await this.prisma.user.create({
      data: {
        email: null,
        ...(profile.email
          ? {
              emailEncrypted: encryptSensitive(profile.email),
              emailLookupHash: sensitiveLookup(profile.email),
            }
          : {}),
        emailVerified: !!profile.email,
        username: profile.username,
        avatar: profile.avatar,
        authProviders: {
          create: {
            provider: profile.provider.toUpperCase() as AuthProviderType,
            providerId: profile.providerId,
            metadata: profile.metadata,
          },
        },
      },
    });

    return { user, isNewUser: true };
  }

  /**
   * 신규 OAuth 가입자에게 약관 동의 전용 임시 토큰 발급 (10분 유효)
   * 정식 JWT 발급 전 약관 동의를 강제하기 위해 Redis에만 저장
   */
  /**
   * OAuth 로그인 CSRF 방어용 state 발급.
   *
   * state가 없으면 공격자가 자기 계정의 인가 코드를 피해자 브라우저에 흘려보내
   * 피해자를 공격자 계정으로 로그인시킬 수 있다(로그인 CSRF).
   * Redis는 단회성·만료를 담당하고, 브라우저 결속은 컨트롤러가 심는
   * HttpOnly 쿠키가 담당한다. 둘 다 맞아야 통과시킨다.
   *
   * Redis만으로는 부족하다 — 공격자도 정상적으로 flow를 시작해
   * 유효한 state를 얻을 수 있기 때문이다. 쿠키는 공격자가 피해자 브라우저에
   * 심을 수 없으므로 그쪽이 실제 결속 수단이다.
   */
  async issueOAuthLoginState(): Promise<string> {
    const state = randomUUID();
    // 10분 — 약관을 읽거나 Discord 로그인을 새로 하는 시간까지 감안
    await this.redis.set(`oauth_login_state:${state}`, "1", 600);
    return state;
  }

  /** state를 1회 소비한다. 유효하지 않거나 이미 쓰였으면 false. */
  async consumeOAuthLoginState(state: string | undefined): Promise<boolean> {
    if (!state) return false;
    const key = `oauth_login_state:${state}`;
    const stored = await this.redis.get(key);
    if (!stored) return false;
    await this.redis.del(key);
    return true;
  }

  async generatePendingTermsToken(userId: string): Promise<string> {
    const token = randomUUID();
    // 10분 유효 (약관을 읽고 동의하기에 충분한 시간)
    await this.redis.set(`pending_terms:${token}`, userId, 600);
    return token;
  }

  /**
   * 임시 토큰을 검증하고 userId 반환 (1회용 — 검증 후 즉시 삭제)
   */
  async verifyPendingTermsToken(token: string): Promise<string> {
    const key = `pending_terms:${token}`;
    const userId = await this.redis.get(key);
    if (!userId) {
      throw new UnauthorizedException(
        "유효하지 않거나 만료된 약관 동의 토큰입니다.",
      );
    }
    await this.redis.del(key);
    return userId;
  }

  /**
   * 사용자의 약관 동의 저장 (신규 OAuth 가입자 전용)
   */
  async agreeToTerms(
    userId: string,
    dto: {
      termsOfService: boolean;
      privacyPolicy: boolean;
      ageVerification: boolean;
      marketingConsent?: boolean;
    },
  ) {
    if (!dto.termsOfService || !dto.privacyPolicy || !dto.ageVerification) {
      throw new BadRequestException(
        "이용약관, 개인정보처리방침, 연령 확인에 동의해야 합니다.",
      );
    }

    // 이미 필수 약관 동의가 존재하면 중복 생성하지 않고 성공 처리
    const hasTermsAgreement = await this.hasRequiredTermsAgreement(userId);
    if (hasTermsAgreement) return;

    await this.prisma.termsAgreement.create({
      data: {
        userId,
        termsOfService: dto.termsOfService,
        privacyPolicy: dto.privacyPolicy,
        ageVerification: dto.ageVerification,
        marketingConsent: dto.marketingConsent || false,
      },
    });
  }

  async linkOAuthProvider(userId: string, profile: OAuthProfile) {
    // Check if this OAuth account is already linked to another user
    const existingProvider = await this.prisma.authProvider.findUnique({
      where: {
        provider_providerId: {
          provider: profile.provider.toUpperCase() as AuthProviderType,
          providerId: profile.providerId,
        },
      },
    });

    if (existingProvider) {
      if (existingProvider.userId === userId) {
        throw new ConflictException("This account is already linked");
      } else {
        throw new ConflictException(
          "This account is already linked to another user",
        );
      }
    }

    // Link OAuth provider to user
    await this.prisma.authProvider.create({
      data: {
        userId,
        provider: profile.provider.toUpperCase() as AuthProviderType,
        providerId: profile.providerId,
        metadata: profile.metadata,
      },
    });

    // Update user avatar if not set
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user?.avatar && profile.avatar) {
      await this.prisma.user.update({
        where: { id: userId },
        data: { avatar: profile.avatar },
      });
    }

    return { success: true, message: "Account linked successfully" };
  }

  // ========================================
  // Email Registration & Login
  // ========================================

  /**
   * 가입 유입 경로를 유저에 **한 번만** 기록한다.
   *
   * 이미 값이 있거나(재호출) 가입한 지 오래된 계정이면 건드리지 않는다. OAuth 로
   * 기존 계정을 연결할 때도 `isNewUser` 가 true 일 수 있어, 가입 직후 계정으로만
   * 한정하지 않으면 예전 계정에 지금의 유입 경로가 찍힌다. 통계용 부가 기록이라
   * 실패해도 가입·로그인을 막지 않는다.
   */
  async recordSignupAttribution(
    userId: string,
    attribution: SignupAttribution | null,
  ): Promise<void> {
    if (!attribution) return;
    try {
      await this.prisma.user.updateMany({
        where: {
          id: userId,
          signupSource: null,
          createdAt: { gte: new Date(Date.now() - 10 * 60_000) },
        },
        data: {
          signupSource: attribution.source,
          signupMedium: attribution.medium,
          signupReferrer: attribution.referrer,
        },
      });
    } catch (error) {
      this.logger.warn(
        `가입 유입 경로 기록 실패 (${userId}): ${(error as Error).message}`,
      );
    }
  }

  async register(
    dto: RegisterDto,
    attribution: SignupAttribution | null = null,
  ) {
    // Validate terms agreement
    if (!dto.termsOfService || !dto.privacyPolicy || !dto.ageVerification) {
      throw new BadRequestException("Must agree to required terms");
    }

    // Check if email exists
    const emailLookupHash = sensitiveLookup(dto.email);
    const existingUser = await this.prisma.user.findFirst({
      where: { OR: [{ emailLookupHash }, { email: dto.email }] },
    });

    if (existingUser) {
      throw new ConflictException("Email already registered");
    }

    // Hash password
    const hashedPassword = await bcrypt.hash(dto.password, 12);

    // Create user
    const user = await this.prisma.user.create({
      data: {
        email: null,
        emailEncrypted: encryptSensitive(dto.email),
        emailLookupHash,
        password: hashedPassword,
        username: dto.username,
        authProviders: {
          create: {
            provider: AuthProviderType.EMAIL,
            // Do not duplicate an email address in auth_providers. The HMAC is
            // stable for uniqueness but cannot be reversed without the secret.
            providerId: emailLookupHash,
          },
        },
        termsAgreements: {
          create: {
            termsOfService: dto.termsOfService,
            privacyPolicy: dto.privacyPolicy,
            ageVerification: dto.ageVerification,
            marketingConsent: dto.marketingConsent || false,
          },
        },
      },
    });

    await this.recordSignupAttribution(user.id, attribution);

    return this.generateTokens(user);
  }

  async login(dto: LoginDto, ip: string = "unknown") {
    const loginSubject = sensitiveLookup(dto.email);
    const failKey = `login_fail:${loginSubject}:${sensitiveLookup(ip)}`;
    const lockKey = `login_lock:${loginSubject}`;

    // 계정 잠금 확인 (10회 이상 실패 → 30분 잠금)
    const accountLocked = await this.redis.exists(lockKey);
    if (accountLocked) {
      throw new HttpException(
        "로그인 시도가 너무 많습니다. 30분 후에 다시 시도해주세요.",
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    // IP+이메일 조합 잠금 확인 (5회 이상 실패 → 15분 잠금)
    const failCountStr = await this.redis.get(failKey);
    const failCount = failCountStr ? parseInt(failCountStr, 10) || 0 : 0;
    if (failCount >= 5) {
      throw new HttpException(
        "로그인 시도가 너무 많습니다. 15분 후에 다시 시도해주세요.",
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    // Find user
    const user = await this.prisma.user.findFirst({
      where: { OR: [{ emailLookupHash: loginSubject }, { email: dto.email }] },
    });

    if (!user || !user.password) {
      // 실패 카운터 증가 (유저가 없어도 타이밍 공격 방지를 위해 카운트)
      await this.incrementLoginFailure(failKey, lockKey);
      throw new UnauthorizedException("Invalid credentials");
    }

    // Verify password
    const isPasswordValid = await bcrypt.compare(dto.password, user.password);

    if (!isPasswordValid) {
      // 실패 카운터 증가
      await this.incrementLoginFailure(failKey, lockKey);
      throw new UnauthorizedException("Invalid credentials");
    }

    // 로그인 성공 → 실패 카운터 초기화
    await Promise.all([this.redis.del(failKey), this.redis.del(lockKey)]);

    // Check if banned
    if (user.isBanned) {
      if (user.banUntil && user.banUntil <= new Date()) {
        // Temporary ban expired — lift it
        await this.prisma.user.update({
          where: { id: user.id },
          data: {
            isBanned: false,
            banReason: null,
            bannedAt: null,
            banUntil: null,
          },
        });
      } else {
        const until = user.banUntil
          ? ` until ${user.banUntil.toISOString()}`
          : " permanently";
        throw new UnauthorizedException(
          `Account is banned${until}. Reason: ${user.banReason || "N/A"}`,
        );
      }
    }

    // Check if restricted
    if (user.isRestricted && user.restrictedUntil) {
      if (user.restrictedUntil > new Date()) {
        throw new UnauthorizedException(
          `Account restricted until ${user.restrictedUntil.toISOString()}`,
        );
      } else {
        // Lift restriction
        await this.prisma.user.update({
          where: { id: user.id },
          data: { isRestricted: false, restrictedUntil: null },
        });
      }
    }

    return this.generateTokens(user);
  }

  /**
   * 로그인 실패 카운터 증가 및 계정 잠금 처리
   * - IP+이메일 조합: 15분 TTL
   * - 10회 이상 실패 시 계정 자체를 30분 잠금
   */
  private async incrementLoginFailure(
    failKey: string,
    lockKey: string,
  ): Promise<void> {
    const count = await this.redis.incr(failKey);

    // 첫 번째 실패 시 TTL 설정 (15분)
    if (count === 1) {
      await this.redis.expire(failKey, 900);
    }

    // 10회 이상 실패 시 계정 잠금 (30분)
    if (count >= 10) {
      await this.redis.set(lockKey, "1", 1800);
    }
  }

  // ========================================
  // Token Management
  // ========================================

  private getRefreshCookieKey(): Buffer {
    const secret =
      this.configService.get<string>("REFRESH_COOKIE_SECRET") ||
      this.configService.get<string>("JWT_REFRESH_SECRET");

    if (!secret) {
      throw new UnauthorizedException(
        "Refresh token encryption is not configured",
      );
    }

    return createHash("sha256").update(secret).digest();
  }

  private sealSensitiveValue(value: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv(
      "aes-256-gcm",
      this.getRefreshCookieKey(),
      iv,
    );
    const encrypted = Buffer.concat([
      cipher.update(value, "utf8"),
      cipher.final(),
    ]);
    const tag = cipher.getAuthTag();

    return [
      REFRESH_COOKIE_PREFIX,
      iv.toString("base64url"),
      tag.toString("base64url"),
      encrypted.toString("base64url"),
    ].join(".");
  }

  private unsealSensitiveValue(value: string): string | null {
    const parts = value.split(".");
    if (parts[0] !== REFRESH_COOKIE_PREFIX || parts.length !== 4) {
      return null;
    }

    try {
      const [, iv, tag, encrypted] = parts;
      const decipher = createDecipheriv(
        "aes-256-gcm",
        this.getRefreshCookieKey(),
        Buffer.from(iv, "base64url"),
      );
      decipher.setAuthTag(Buffer.from(tag, "base64url"));
      return Buffer.concat([
        decipher.update(Buffer.from(encrypted, "base64url")),
        decipher.final(),
      ]).toString("utf8");
    } catch {
      return null;
    }
  }

  createRefreshCookieValue(refreshToken: string): string {
    return this.sealSensitiveValue(refreshToken);
  }

  readRefreshTokenCookie(cookieValue?: string | null): string | null {
    if (!cookieValue) return null;

    const parts = cookieValue.split(".");
    if (parts[0] !== REFRESH_COOKIE_PREFIX) {
      return cookieValue; // legacy plaintext refresh-token cookie
    }

    return this.unsealSensitiveValue(cookieValue);
  }

  shouldUpgradeRefreshCookie(cookieValue?: string | null): boolean {
    return (
      !!cookieValue && !cookieValue.startsWith(`${REFRESH_COOKIE_PREFIX}.`)
    );
  }

  private hashRefreshToken(refreshToken: string): string {
    return `${REFRESH_TOKEN_HASH_PREFIX}${createHash("sha256")
      .update(refreshToken)
      .digest("base64url")}`;
  }

  /**
   * Check if user is banned/restricted before issuing tokens.
   * Call this before generateTokens for OAuth flows.
   */
  async checkAccountStatus(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        isBanned: true,
        banUntil: true,
        banReason: true,
        bannedAt: true,
        isRestricted: true,
        restrictedUntil: true,
      },
    });
    if (!user) return;

    if (user.isBanned) {
      if (user.banUntil && user.banUntil <= new Date()) {
        await this.prisma.user.update({
          where: { id: userId },
          data: {
            isBanned: false,
            banReason: null,
            bannedAt: null,
            banUntil: null,
          },
        });
      } else {
        const until = user.banUntil
          ? ` until ${user.banUntil.toISOString()}`
          : " permanently";
        throw new UnauthorizedException(
          `Account is banned${until}. Reason: ${user.banReason || "N/A"}`,
        );
      }
    }

    if (user.isRestricted && user.restrictedUntil) {
      if (user.restrictedUntil > new Date()) {
        throw new UnauthorizedException(
          `Account restricted until ${user.restrictedUntil.toISOString()}`,
        );
      } else {
        await this.prisma.user.update({
          where: { id: userId },
          data: { isRestricted: false, restrictedUntil: null },
        });
      }
    }
  }

  async generateTokens(user: {
    id: string;
    email?: string | null;
    username: string;
    role?: string;
  }) {
    const payload: TokenPayload = {
      sub: user.id,
      username: user.username,
      role: user.role || "USER",
    };

    // access token에도 jti 포함 — 로그아웃 시 블랙리스트 등록에 사용
    const [accessToken, refreshToken] = await Promise.all([
      this.jwtService.signAsync(payload, {
        secret: this.configService.get("JWT_ACCESS_SECRET"),
        expiresIn: this.configService.get("JWT_ACCESS_EXPIRES_IN") || "15m",
        jwtid: randomUUID(),
      }),
      // 리프레시 토큰의 exp 는 검사에 쓰이지 않는다(jwt-refresh.strategy 의 ignoreExpiration).
      // 로그인 유지 기간은 아래 세션 행이 정한다.
      this.jwtService.signAsync(payload, {
        secret: this.configService.get("JWT_REFRESH_SECRET"),
        expiresIn: this.configService.get("JWT_REFRESH_EXPIRES_IN") || "7d",
        jwtid: randomUUID(),
      }),
    ]);

    // Store only a one-way hash; the raw refresh token lives only in the HTTP-only cookie.
    // 만료의 기준은 이 행의 expiresAt 하나다 — 들어올 때마다 refreshTokens 가 다시 늘린다.
    // (리프레시 토큰에 박힌 exp 는 보지 않는다: jwt-refresh.strategy)
    await this.prisma.session.create({
      data: {
        userId: user.id,
        refreshToken: this.hashRefreshToken(refreshToken),
        expiresAt: nextSessionExpiry(),
      },
    });

    return { accessToken, refreshToken };
  }

  async refreshTokens(userId: string, refreshToken?: string | null) {
    if (!refreshToken) {
      throw new UnauthorizedException("Missing refresh token");
    }

    const refreshTokenHash = this.hashRefreshToken(refreshToken);
    let usedLegacyPlaintextSession = false;

    // Validate session (DB read only — no rotation)
    let session = await this.prisma.session.findUnique({
      where: { refreshToken: refreshTokenHash },
      include: { user: true },
    });

    if (!session) {
      session = await this.prisma.session.findUnique({
        where: { refreshToken },
        include: { user: true },
      });
      usedLegacyPlaintextSession = !!session;
    }

    if (!session || session.userId !== userId) {
      throw new UnauthorizedException("Invalid refresh token");
    }

    if (session.expiresAt < new Date()) {
      await this.prisma.session.delete({ where: { id: session.id } });
      throw new UnauthorizedException("Refresh token expired");
    }

    // Check if user is banned
    if (session.user.isBanned) {
      if (!session.user.banUntil || session.user.banUntil > new Date()) {
        throw new UnauthorizedException("Account is banned");
      }
    }

    // Check if user is restricted
    if (
      session.user.isRestricted &&
      session.user.restrictedUntil &&
      session.user.restrictedUntil > new Date()
    ) {
      throw new UnauthorizedException("Account is restricted");
    }

    // 들어올 때마다 "지금부터 7일" 로 다시 늘린다(사용자 결정 2026-12-15).
    // 전에는 로그인한 날부터 7일 고정이라 매일 들어와도 7일마다 풀렸다.
    // 하루에 한 번만 쓴다 — 접속 토큰이 15분마다 갱신되므로 매번 쓰면 낭비다.
    const sessionRenewed = shouldRenewSession(session.expiresAt);

    if (usedLegacyPlaintextSession || sessionRenewed) {
      await this.prisma.session.update({
        where: { id: session.id },
        data: {
          ...(usedLegacyPlaintextSession
            ? { refreshToken: refreshTokenHash }
            : {}),
          ...(sessionRenewed ? { expiresAt: nextSessionExpiry() } : {}),
        },
      });
    }

    // Issue a new access token only — refresh token stays the same.
    // No session rotation means: no race condition with multiple tabs.
    // 세션을 늘릴 때도 토큰은 그대로 두고 행의 만료만 옮긴다 — 여러 탭이 동시에
    // 갱신해도 같은 값을 쓰는 것뿐이라 서로를 끊지 않는다.
    const payload: TokenPayload = {
      sub: session.user.id,
      username: session.user.username,
      role: session.user.role || "USER",
    };

    const accessToken = await this.jwtService.signAsync(payload, {
      secret: this.configService.get("JWT_ACCESS_SECRET"),
      expiresIn: this.configService.get("JWT_ACCESS_EXPIRES_IN") || "15m",
    });

    // sessionRenewed 가 참이면 컨트롤러가 쿠키도 같은 기간으로 다시 심는다.
    return { accessToken, sessionRenewed };
  }

  async logout(
    userId: string,
    refreshToken?: string | null,
    accessToken?: string,
  ) {
    if (refreshToken) {
      // Delete specific session
      await this.prisma.session.deleteMany({
        where: {
          userId,
          refreshToken: {
            in: [this.hashRefreshToken(refreshToken), refreshToken],
          },
        },
      });
    } else {
      // Delete all sessions for user
      await this.prisma.session.deleteMany({
        where: { userId },
      });
    }

    // access token의 jti를 Redis 블랙리스트에 등록
    // access token 만료 시간(기본 15분) 동안 재사용 불가하도록 TTL 설정
    if (accessToken) {
      await this.blacklistAccessToken(accessToken);
    }
  }

  /**
   * Access token을 즉시 무효화한다.
   * JWT의 jti(JWT ID)를 Redis 블랙리스트에 등록하고,
   * 토큰 만료 시간까지 남은 시간을 TTL로 설정한다.
   * 관리자가 특정 사용자를 강제 로그아웃시킬 때도 사용한다.
   */
  async blacklistAccessToken(accessToken: string): Promise<void> {
    try {
      const decoded = this.jwtService.decode(accessToken) as {
        jti?: string;
        exp?: number;
      } | null;
      if (!decoded?.jti || !decoded?.exp) return;

      const now = Math.floor(Date.now() / 1000);
      const ttlSeconds = Math.max(1, decoded.exp - now);

      await this.redis.set(`blacklist:jti:${decoded.jti}`, "1", ttlSeconds);
    } catch {
      // 블랙리스트 등록 실패는 로그아웃 자체를 실패시키지 않음
    }
  }

  /**
   * Access token의 jti가 블랙리스트에 있는지 확인한다.
   * JwtAuthGuard에서 매 요청마다 호출한다.
   */
  async isTokenBlacklisted(jti: string): Promise<boolean> {
    return this.redis.exists(`blacklist:jti:${jti}`);
  }

  /**
   * 특정 사용자의 모든 세션을 강제 종료하고 현재 access token을 즉시 무효화.
   * 관리자가 계정 해킹 의심 시 긴급 차단에 사용한다.
   */
  async forceLogoutUser(
    targetUserId: string,
    currentAccessToken?: string,
  ): Promise<void> {
    // 모든 refresh session 삭제
    await this.prisma.session.deleteMany({ where: { userId: targetUserId } });
    // 현재 access token도 즉시 무효화
    if (currentAccessToken) {
      await this.blacklistAccessToken(currentAccessToken);
    }
  }

  /**
   * 소켓 접속 때 게이트웨이들이 부른다. 밴·제한을 건 사람은 토큰이 만료 전이어도 null —
   * 끊긴 뒤 다시 붙으려 해도 막힌다(common/security/access-revocation).
   */
  async validateToken(token: string): Promise<TokenPayload | null> {
    let payload: TokenPayload;
    try {
      payload = await this.jwtService.verifyAsync<TokenPayload>(token, {
        secret: this.configService.get("JWT_ACCESS_SECRET"),
      });
    } catch {
      return null;
    }
    if (await isUserAccessRevoked(this.redis, payload.sub)) return null;
    return payload;
  }

  // ========================================
  // User Retrieval
  // ========================================

  async getUserById(id: string) {
    try {
      const user = await this.prisma.user.findUnique({
        where: { id },
        // /auth/me is consumed by the browser. Keep it deliberately small:
        // emails, Riot identifiers(puuid·summonerId), providerId, provider
        // metadata, and token hashes must never be serialized into a normal
        // user session response.
        select: {
          id: true,
          username: true,
          avatar: true,
          profileBanner: true,
          role: true,
          // 온보딩 안내 모달 노출 판단용 — 계정 기준이어야 기기가 바뀌어도 다시 뜨지 않는다.
          settings: { select: { onboardingSeenAt: true } },
          // 설정 페이지 "내전 참여 준비" 카드가 디스코드 연동·라이엇 계정·주 라인을
          // 이 응답에서 판정한다. 예전에 응답을 줄이면서 이 값이 빠져, 연동한
          // 사람에게도 전부 "안 됨"으로 보였다(2026-10-07 확인). 판정에 필요한
          // 최소 정보만 둔다 — 연동 종류, 라이엇 표시명·태그(프로필에 공개되는 값),
          // 주/부 라인. puuid·summonerId·providerId 는 넣지 않는다.
          authProviders: { select: { provider: true } },
          riotAccounts: {
            select: {
              gameName: true,
              tagLine: true,
              mainRole: true,
              subRole: true,
              isPrimary: true,
            },
            // 화면은 첫 번째를 대표 계정으로 쓴다
            orderBy: [{ isPrimary: "desc" }, { verifiedAt: "desc" }],
          },
        },
      });

      if (!user) {
        throw new UnauthorizedException("User not found");
      }

      const { settings, ...profile } = user;

      return {
        ...profile,
        // 이미 Riot 계정과 주 라인을 등록한 기존 유저는 온보딩을 마친 것으로 본다.
        // (설정 행이 없어 백필되지 않은 유저를 위한 런타임 판정)
        onboardingSeen:
          !!settings?.onboardingSeenAt ||
          user.riotAccounts.some((account) => account.mainRole !== null),
      };
    } catch (e) {
      console.error("Error in getUserById:", e);
      throw e; // Re-throw the original error to trigger a 500 response
    }
  }

  // ========================================
  // OAuth 콜백 코드 교환 (토큰 URL 노출 방지)
  // ========================================

  /**
   * OAuth 인증 완료 후 토큰을 URL에 직접 노출하지 않기 위해
   * 단회용 임시 코드(UUID)를 Redis에 저장하고 반환한다. (60초 유효)
   */
  async generateOAuthCode(tokens: {
    accessToken: string;
    refreshToken: string;
  }): Promise<string> {
    const code = randomUUID();
    await this.redis.set(
      `oauth_code:${code}`,
      this.sealSensitiveValue(JSON.stringify(tokens)),
      60, // 60초 유효 — 충분히 짧아 탈취 위험 최소화
    );
    return code;
  }

  /**
   * 임시 코드로 실제 토큰을 교환한다. 단회용이므로 조회 즉시 삭제.
   */
  async exchangeOAuthCode(code: string): Promise<{
    accessToken: string;
    refreshToken: string;
  }> {
    const key = `oauth_code:${code}`;
    const data = await this.redis.get(key);
    if (!data) {
      throw new UnauthorizedException(
        "유효하지 않거나 만료된 인증 코드입니다.",
      );
    }
    // 단회용 — 조회 즉시 삭제하여 재사용 방지
    await this.redis.del(key);
    const unsealed = this.unsealSensitiveValue(data) ?? data;
    return JSON.parse(unsealed);
  }

  // ========================================
  // Account Linking Helpers
  // ========================================

  async generateLinkToken(userId: string, provider: string): Promise<string> {
    const linkToken = randomUUID();
    const key = `link_token:${linkToken}`;

    // Store userId and provider in Redis for 5 minutes
    await this.redis.set(key, JSON.stringify({ userId, provider }), 300);

    return linkToken;
  }

  async verifyLinkToken(linkToken: string, provider: string): Promise<string> {
    const key = `link_token:${linkToken}`;
    const data = await this.redis.get(key);

    if (!data) {
      throw new UnauthorizedException("Invalid or expired link token");
    }

    const { userId, provider: storedProvider } = JSON.parse(data);

    if (storedProvider !== provider) {
      throw new UnauthorizedException("Provider mismatch");
    }

    // Delete token after use (one-time use)
    await this.redis.del(key);

    return userId;
  }

  async isValidLinkToken(
    linkToken: string,
    provider: string,
  ): Promise<boolean> {
    const key = `link_token:${linkToken}`;
    const data = await this.redis.get(key);

    if (!data) return false;

    try {
      const parsed = JSON.parse(data);
      return parsed.provider === provider && typeof parsed.userId === "string";
    } catch {
      return false;
    }
  }

  async getDiscordProfile(code: string): Promise<any> {
    // Exchange code for access token
    const tokenResponse = await fetch("https://discord.com/api/oauth2/token", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        client_id: this.configService.get("DISCORD_CLIENT_ID")!,
        client_secret: this.configService.get("DISCORD_CLIENT_SECRET")!,
        grant_type: "authorization_code",
        code,
        redirect_uri:
          this.configService.get("DISCORD_LINK_CALLBACK_URL") ||
          this.configService.get("DISCORD_CALLBACK_URL") ||
          "",
      }),
    });

    if (!tokenResponse.ok) {
      throw new BadRequestException("Failed to exchange Discord code");
    }

    const { access_token } = await tokenResponse.json();

    // Get user profile
    const profileResponse = await fetch("https://discord.com/api/users/@me", {
      headers: {
        Authorization: `Bearer ${access_token}`,
      },
    });

    if (!profileResponse.ok) {
      throw new BadRequestException("Failed to get Discord profile");
    }

    const profile = await profileResponse.json();

    return {
      id: profile.id,
      username:
        profile.discriminator !== "0"
          ? `${profile.username}#${profile.discriminator}`
          : profile.username,
      email: profile.email,
      avatar: profile.avatar
        ? `https://cdn.discordapp.com/avatars/${profile.id}/${profile.avatar}.${profile.avatar.startsWith("a_") ? "gif" : "png"}`
        : undefined,
    };
  }
}
