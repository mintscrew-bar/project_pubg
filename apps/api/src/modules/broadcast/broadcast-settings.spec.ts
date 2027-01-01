import {
  DEFAULT_BROADCAST_SETTINGS,
  normalizeBroadcastSettings,
  withTextToggles,
} from "@nexus/types";

describe("normalizeBroadcastSettings (방송 커스터마이징 정규화)", () => {
  it("빈 값·옛 모양이면 기본값 전체를 돌려준다", () => {
    expect(normalizeBroadcastSettings(null)).toEqual(
      DEFAULT_BROADCAST_SETTINGS,
    );
    expect(normalizeBroadcastSettings("엉뚱한 값")).toEqual(
      DEFAULT_BROADCAST_SETTINGS,
    );
  });

  it("올바른 값은 지키고, 일부만 와도 나머지는 기본값으로 채운다", () => {
    const result = normalizeBroadcastSettings({
      colors: { accent: "#ff00aa" },
      font: "display",
      background: { type: "aurora", intensity: 70 },
      sfx: { enabled: true },
    });
    expect(result.colors).toEqual({ accent: "#FF00AA", blue: null, red: null });
    expect(result.font).toBe("display");
    expect(result.background).toEqual({
      ...DEFAULT_BROADCAST_SETTINGS.background,
      type: "aurora",
      intensity: 70,
    });
    expect(result.sfx).toEqual({ enabled: true, volume: 60 });
    expect(result.show).toEqual(DEFAULT_BROADCAST_SETTINGS.show);
  });

  it("허용하지 않는 값은 기본값으로 돌린다", () => {
    const result = normalizeBroadcastSettings({
      colors: { accent: "red; background:url(x)" },
      preset: "neon",
      scale: 9,
      background: { type: "video", intensity: -5 },
      transition: { style: "spin" },
      nameDisplay: "email",
    });
    expect(result.colors.accent).toBeNull();
    expect(result.preset).toBe("default");
    expect(result.scale).toBe(1.2);
    expect(result.background).toEqual({
      ...DEFAULT_BROADCAST_SETTINGS.background,
      type: "aurora",
      intensity: 0,
    });
    expect(result.transition.style).toBe("wipe");
    expect(result.nameDisplay).toBe("nickname");
  });

  it("로고는 https 주소나 같은 사이트 경로만 받는다", () => {
    expect(
      normalizeBroadcastSettings({ logoUrl: "https://cdn.example.com/a.webp" })
        .logoUrl,
    ).toBe("https://cdn.example.com/a.webp");
    expect(
      normalizeBroadcastSettings({ logoUrl: "/uploads/a.webp" }).logoUrl,
    ).toBe("/uploads/a.webp");
    for (const bad of ["javascript:alert(1)", "//evil.com/a.png", "http://x"]) {
      expect(normalizeBroadcastSettings({ logoUrl: bad }).logoUrl).toBeNull();
    }
  });

  it("새 배경 옵션과 사용자 이미지 설정을 보존하고 잘못된 주소를 거른다", () => {
    for (const type of ["aurora", "studio", "technical", "image"]) {
      const background = normalizeBroadcastSettings({
        background: {
          type,
          imageUrl: "/uploads/broadcast-backgrounds/test.webp",
          imageFit: "contain",
          imageDim: 65,
        },
      }).background;
      expect(background.type).toBe(type);
      expect(background.imageUrl).toBe(
        "/uploads/broadcast-backgrounds/test.webp",
      );
      expect(background.imageFit).toBe("contain");
      expect(background.imageDim).toBe(65);
    }
    for (const imageUrl of [
      "javascript:alert(1)",
      "//evil.com/a",
      "http://example.com/a",
    ]) {
      expect(
        normalizeBroadcastSettings({
          background: { imageUrl, imageFit: "stretch", imageDim: 150 },
        }).background,
      ).toMatchObject({ imageUrl: null, imageFit: "cover", imageDim: 100 });
    }
  });

  it("문구는 앞뒤 공백을 자르고 길이를 제한하며, 빈 문자열은 기본값(null)", () => {
    const result = normalizeBroadcastSettings({
      title: "  금요 게임  ",
      subtitle: "",
      pauseText: { title: "가".repeat(100) },
    });
    expect(result.title).toBe("금요 게임");
    expect(result.subtitle).toBeNull();
    expect(result.pauseText.title).toHaveLength(40);
  });

  it("대기·휴식 문구는 하나 — 옛 설정은 대기 문구를(비었으면 휴식 문구를) 옮기고 켜 둔다", () => {
    const fromIdle = normalizeBroadcastSettings({
      idle: { title: "곧 시작", subtitle: null },
      breakScreen: { title: "쉬는 중", subtitle: "BRB" },
    });
    expect(fromIdle.pauseText).toEqual({
      on: true,
      title: "곧 시작",
      subtitle: null,
    });
    const fromBreak = normalizeBroadcastSettings({
      breakScreen: { title: "쉬는 중", subtitle: "BRB" },
    });
    expect(fromBreak.pauseText).toEqual({
      on: true,
      title: "쉬는 중",
      subtitle: "BRB",
    });
    // 새 모양이 있으면 그것만 본다
    expect(
      normalizeBroadcastSettings({
        pauseText: { on: false, title: "새 문구" },
        idle: { title: "옛 문구" },
      }).pauseText,
    ).toEqual({ on: false, title: "새 문구", subtitle: null });
  });

  it("문구 켜기 — 기본은 켜짐(비어 있으면 어차피 기본 문구), 끄면 써 둔 문구를 지우지 않는다", () => {
    expect(DEFAULT_BROADCAST_SETTINGS.titleOn).toBe(true);
    expect(DEFAULT_BROADCAST_SETTINGS.pauseText.on).toBe(true);
    const off = normalizeBroadcastSettings({
      title: "금요 게임",
      titleOn: false,
    });
    expect(off.titleOn).toBe(false);
    expect(off.title).toBe("금요 게임");
  });

  it("화면에 쓸 문구 — 꺼 두면 기본 문구(null)로", () => {
    const settings = normalizeBroadcastSettings({
      title: "금요 게임",
      subtitle: "시참",
      titleOn: false,
      pauseText: { on: true, title: "10분 뒤 재개" },
    });
    const shown = withTextToggles(settings);
    expect(shown.title).toBeNull();
    expect(shown.subtitle).toBeNull();
    expect(shown.pauseText.title).toBe("10분 뒤 재개");
    const pauseOff = withTextToggles({
      ...settings,
      pauseText: { ...settings.pauseText, on: false },
    });
    expect(pauseOff.pauseText.title).toBeNull();
    // 원본은 그대로(설정 화면에선 써 둔 문구가 보여야 한다)
    expect(settings.title).toBe("금요 게임");
  });

  it("공지 프리셋은 문자열만, 80자·6개까지 남긴다", () => {
    const s = normalizeBroadcastSettings({
      announcementPresets: [
        "  잠시 후 경매 시작  ",
        "",
        42,
        "x".repeat(120),
        "a",
        "b",
        "c",
        "d",
        "e",
      ],
    });
    expect(s.announcementPresets).toEqual([
      "잠시 후 경매 시작",
      "x".repeat(80),
      "a",
      "b",
      "c",
      "d",
    ]);
    expect(normalizeBroadcastSettings({}).announcementPresets).toEqual([]);
  });
});
