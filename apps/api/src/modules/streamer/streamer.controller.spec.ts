import { StreamerController } from "./streamer.controller";
import { ROUTE_ARGS_METADATA } from "@nestjs/common/constants";

describe("StreamerController", () => {
  const chzzkOAuth = {
    createAuthorizationUrl: jest.fn(),
  };
  const verificationService = {
    issueCode: jest.fn(),
    confirm: jest.fn(),
  };

  const controller = new StreamerController(
    {} as never,
    verificationService as never,
    chzzkOAuth as never,
    {} as never,
    {} as never,
  );

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("reads the user id from the JWT subject", () => {
    // 토큰에는 id 가 아니라 sub 로 들어 있다. "id" 로 읽으면 항상 비어서
    // 스트리머 본인이 자기 페이지 주인으로 안 잡히고(공지 쓰기 칸이 안 뜸) 방송 알림도 안 걸렸다.
    for (const method of [
      "issueCode",
      "confirm",
      "startChzzkOAuth",
      "list",
      "page",
      "follow",
      "unfollow",
      "createNotice",
      "updateNotice",
      "deleteNotice",
      "updatePage",
    ]) {
      const metadata = Reflect.getMetadata(
        ROUTE_ARGS_METADATA,
        StreamerController,
        method,
      ) as Record<string, { data?: string }>;

      expect(Object.values(metadata).some(({ data }) => data === "sub")).toBe(
        true,
      );
    }
  });

  it("passes the authenticated user id to channel verification", async () => {
    verificationService.issueCode.mockResolvedValue({ code: "NEXUS-1234" });
    verificationService.confirm.mockResolvedValue({ verified: true });

    await controller.issueCode("user-1", { platform: "SOOP" } as never);
    await controller.confirm("user-1", { platform: "SOOP" } as never);

    expect(verificationService.issueCode).toHaveBeenCalledWith(
      "user-1",
      "SOOP",
    );
    expect(verificationService.confirm).toHaveBeenCalledWith("user-1", "SOOP");
  });

  it("binds the CHZZK OAuth state to the authenticated user id", async () => {
    chzzkOAuth.createAuthorizationUrl.mockResolvedValue({
      url: "https://chzzk.naver.com/account-interlock",
    });

    await controller.startChzzkOAuth("user-1");

    expect(chzzkOAuth.createAuthorizationUrl).toHaveBeenCalledWith(
      "user-1",
      undefined,
    );
  });
});
