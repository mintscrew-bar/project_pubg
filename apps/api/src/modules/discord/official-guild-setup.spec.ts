import { PermissionFlagsBits } from "discord.js";
import {
  ALERT_SECRET_NAME,
  OFFICIAL_CATEGORIES,
  formatOfficialSetupReport,
  officialOverwrites,
  officialRoles,
  type OfficialSetupReport,
} from "./official-guild-setup";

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

  it("규칙·내전 모집 채널이 하나씩 있다", () => {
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

  it("내전 모집은 동의한 사람이 보기만 한다", () => {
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
    channelsCreated: ["#공지"],
    channelsKept: [],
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
});
