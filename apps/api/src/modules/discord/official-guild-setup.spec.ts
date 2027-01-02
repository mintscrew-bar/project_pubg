import { PermissionFlagsBits } from "discord.js";
import {
  ALERT_SECRET_NAME,
  OFFICIAL_CATEGORIES,
  OFFICIAL_RULES_AGREE_ID,
  OFFICIAL_STREAMER_ROLE_ID,
  OFFICIAL_STREAMER_ROLE_NAME,
  buildOfficialRulesMessage,
  buildOfficialWelcomeMessage,
  welcomeOwnerOf,
  formatOfficialSetupReport,
  officialOverwrites,
  officialRoles,
  type OfficialSetupReport,
} from "./official-guild-setup";
import { ALERT_ON_ID } from "./guild-setup-panel";
import { detectStreamerPlatform } from "../streamer/streamer-platform-hosts";

const ids = {
  everyone: "1",
  member: "2",
  admin: "3",
  subAdmin: "4",
  bot: "9",
};
const VIEW = PermissionFlagsBits.ViewChannel;
const SEND = PermissionFlagsBits.SendMessages;
const CONNECT = PermissionFlagsBits.Connect;
const of = (list: ReturnType<typeof officialOverwrites>, id: string) =>
  list.find((o) => o.id === id)!;

describe("공식 서버 구성표", () => {
  it("같은 종류의 채널 이름이 겹치지 않는다 (이름으로 이미 있는지 찾는다)", () => {
    const names = OFFICIAL_CATEGORIES.flatMap((c) =>
      c.channels.map((ch) => `${ch.kind}:${ch.name}`),
    );
    expect(new Set(names).size).toBe(names.length);
  });

  it("운영 알림 다섯 종류가 모두 운영진 채널 하나씩에 걸려 있다", () => {
    const alerts = OFFICIAL_CATEGORIES.flatMap((c) => c.channels).filter(
      (ch) => ch.alert,
    );
    expect(alerts.map((ch) => ch.alert).sort()).toEqual(
      Object.keys(ALERT_SECRET_NAME).sort(),
    );
    expect(alerts.every((ch) => ch.access === "staff")).toBe(true);
  });

  it("규칙·게임 모집 채널이 하나씩 있다", () => {
    const all = OFFICIAL_CATEGORIES.flatMap((c) => c.channels);
    expect(all.filter((ch) => ch.purpose === "rules")).toHaveLength(1);
    expect(all.filter((ch) => ch.purpose === "announce")).toHaveLength(1);
  });

  it("기본 역할 이름은 넘겨받은 이름을 쓴다", () => {
    expect(officialRoles("멤버").find((r) => r.key === "member")?.name).toBe(
      "멤버",
    );
  });
});

describe("채널 권한", () => {
  it("공지·규칙은 누구나 보지만 운영진·봇만 쓴다", () => {
    const o = officialOverwrites("open-read", "text", ids);
    expect(of(o, ids.everyone).deny & VIEW).toBe(0n);
    expect(of(o, ids.everyone).deny & SEND).toBe(SEND);
    expect(of(o, ids.admin).allow & SEND).toBe(SEND);
    expect(of(o, ids.bot).allow).toBe(VIEW | SEND);
  });

  it("동의 전에는 일반 채널이 안 보이고, 동의하면 보인다", () => {
    const o = officialOverwrites("member", "text", ids);
    expect(of(o, ids.everyone).deny & VIEW).toBe(VIEW);
    expect(of(o, ids.member).allow & VIEW).toBe(VIEW);
    // 쓰기는 막지 않는다
    expect(of(o, ids.everyone).deny & SEND).toBe(0n);
  });

  it("게임 모집은 동의한 사람이 보기만 한다", () => {
    const o = officialOverwrites("member-read", "text", ids);
    expect(of(o, ids.everyone).deny).toBe(VIEW | SEND);
    expect(of(o, ids.member).allow).toBe(VIEW);
    expect(of(o, ids.bot).allow & SEND).toBe(SEND);
  });

  it("운영진 채널은 기본 역할에게 열리지 않는다", () => {
    const o = officialOverwrites("staff", "text", ids);
    expect(o.find((x) => x.id === ids.member)).toBeUndefined();
    expect(of(o, ids.everyone).deny & VIEW).toBe(VIEW);
    expect(of(o, ids.subAdmin).allow & VIEW).toBe(VIEW);
  });

  it("음성 채널은 쓰기 대신 연결 권한을 쓴다", () => {
    const o = officialOverwrites("staff", "voice", ids);
    expect(of(o, ids.bot).allow).toBe(VIEW | CONNECT);
  });

  it("봇이 가진 권한(보기·쓰기·연결)만 쓴다", () => {
    const allowed = VIEW | SEND | CONNECT;
    for (const access of [
      "open-read",
      "member-read",
      "member",
      "staff",
    ] as const)
      for (const kind of ["text", "voice", "category"] as const)
        for (const o of officialOverwrites(access, kind, ids))
          expect((o.allow | o.deny) & ~allowed).toBe(0n);
  });
});

describe("결과 보고", () => {
  const base: OfficialSetupReport = {
    blocked: null,
    rolesCreated: ["운영자"],
    rolesKept: [],
    rolesUpdated: [],
    channelsCreated: ["#공지"],
    channelsKept: [],
    channelsUpdated: [],
    failed: [],
    rulesPosted: true,
    announceChannelId: "50",
    noticeChannelId: "51",
    alertChannelIds: { REPORT: "77" },
  };

  it("권한이 없으면 이유만 알린다", () => {
    expect(
      formatOfficialSetupReport(
        { ...base, blocked: "권한 없음" },
        { guildId: "g", announceNote: null },
      ),
    ).toBe("❌ 권한 없음");
  });

  it("운영 알림에 넣을 값을 적어 준다", () => {
    const text = formatOfficialSetupReport(base, {
      guildId: "g1",
      announceNote: null,
    });
    expect(text).toContain("ADMIN_ALERT_DISCORD_GUILD_ID=g1");
    expect(text).toContain("ADMIN_ALERT_DISCORD_REPORT_CHANNEL_ID=77");
    expect(text.length).toBeLessThanOrEqual(1950);
  });

  it("다시 돌렸을 때 고친 것과 그대로 둔 것을 나눠 알린다", () => {
    const text = formatOfficialSetupReport(
      {
        ...base,
        rolesCreated: [],
        rolesUpdated: ["스트리머"],
        channelsCreated: [],
        channelsUpdated: ["#규칙"],
        channelsKept: ["#공지"],
        rulesPosted: false,
        rulesButtonsUpdated: true,
      },
      { guildId: "g1", announceNote: null },
    );
    expect(text).toContain("구성에 맞게 고친 역할");
    expect(text).toContain("구성에 맞게 고친 채널");
    expect(text).toContain("이미 있던 채널(그대로)");
    expect(text).not.toContain("새로 만든 채널");
  });
});

describe("역할 받기 버튼", () => {
  const idsOf = (message: { components: any[] }) =>
    message.components.flatMap((row) =>
      row.toJSON().components.map((c: any) => c.custom_id),
    );

  it("#규칙 글에 규칙 동의·스트리머 역할·게임 알림 버튼이 나란히 있다", () => {
    expect(idsOf(buildOfficialRulesMessage())).toEqual([
      OFFICIAL_RULES_AGREE_ID,
      OFFICIAL_STREAMER_ROLE_ID,
      ALERT_ON_ID,
    ]);
  });

  it("스트리머 역할 이름이 역할 구성표와 같다", () => {
    expect(
      officialRoles("인증됨").find((r) => r.key === "streamer")?.name,
    ).toBe(OFFICIAL_STREAMER_ROLE_NAME);
  });

  it("입장 인사는 들어온 사람만 부르고, 동의 버튼에 그 사람 ID 를 담는다", () => {
    const message = buildOfficialWelcomeMessage("123");
    expect(message.content).toContain("<@123>");
    expect(message.allowedMentions).toEqual({ users: ["123"] });
    const [agree, streamer] = idsOf(message);
    expect(welcomeOwnerOf(agree)).toBe("123");
    expect(streamer).toBe(OFFICIAL_STREAMER_ROLE_ID);
  });

  it("#규칙 글의 동의 버튼은 입장 인사로 보지 않는다", () => {
    expect(welcomeOwnerOf(OFFICIAL_RULES_AGREE_ID)).toBeNull();
  });
});

describe("방송 주소로 플랫폼 알아내기", () => {
  it.each([
    ["https://chzzk.naver.com/abc123", "CHZZK"],
    ["chzzk.naver.com/abc123", "CHZZK"],
    ["https://www.sooplive.co.kr/station/someone", "SOOP"],
    ["https://ch.sooplive.co.kr/someone", "SOOP"],
    ["https://www.youtube.com/@someone", "YOUTUBE"],
  ])("%s → %s", (url, platform) => {
    expect(detectStreamerPlatform(url)).toBe(platform);
  });

  it.each(["", "그냥 글자", "https://twitch.tv/someone", "https://naver.com"])(
    "받지 않는 주소 %p 는 null",
    (url) => {
      expect(detectStreamerPlatform(url)).toBeNull();
    },
  );
});
