import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  CategoryChannel,
  ChannelType,
  Colors,
  EmbedBuilder,
  Guild,
  OverwriteResolvable,
  PermissionFlagsBits,
  Role,
  TextChannel,
  VoiceChannel,
} from "discord.js";
import { ALERT_ON_ID } from "./guild-setup-panel";

/*
 * 공식 디스코드 서버 한 번에 꾸리기 (`/drop setupserver`).
 *
 * 빈 서버에 봇을 넣고 명령 한 번이면 역할·카테고리·채널·규칙 동의 버튼까지 만든다.
 * 여러 번 돌려도 안전하다 — 이름이 같은 역할·채널이 이미 있으면 새로 만들지 않는다.
 * 대신 있던 것의 안쪽(역할 색·묶어 보이기, 채널의 카테고리·설명·정원·권한, 규칙 글)을
 * 지금 구성표에 맞게 고친다(사용자 결정 2027-01-02). 구성표에 없는 역할의 권한 덮어쓰기와
 * 운영자가 따로 쓴 글은 그대로 둔다. 지우는 동작은 없다.
 *
 * 들어온 사람은 #공지·#규칙 만 보이고, #규칙 의 「규칙에 동의합니다」 를 누르면 서버 기본
 * 역할이 붙어 나머지 채널이 열린다(사용자 결정 2027-01-01: 인증 없이 규칙 동의만).
 *
 * 구성표(OFFICIAL_ROLES·OFFICIAL_CATEGORIES)와 권한 계산은 순수 함수라 따로 검사한다.
 */

/** #규칙 의 동의 버튼 */
export const OFFICIAL_RULES_AGREE_ID = "nx_official:agree";
/** 입장 인사 글의 동의 버튼 — 뒤에 들어온 사람의 디스코드 ID 가 붙는다 */
export const OFFICIAL_WELCOME_AGREE_PREFIX = "nx_official:agree:w:";
/** 「스트리머 역할 받기」 버튼 */
export const OFFICIAL_STREAMER_ROLE_ID = "nx_official:streamer";
/** 방송 주소를 받는 입력 창 */
export const OFFICIAL_STREAMER_MODAL_ID = "nx_official:streamer:modal";
export const OFFICIAL_STREAMER_URL_INPUT_ID = "nx_official:streamer:url";
/** 공식 서버의 스트리머 역할 이름 — officialRoles 의 이름과 같아야 한다 */
export const OFFICIAL_STREAMER_ROLE_NAME = "스트리머";
/** 봇이 사이트 티어표를 옮겨 적는 채널 이름 (discord-tier-board.service.ts) */
export const OFFICIAL_TIER_CHANNEL_NAME = "티어표";
/** 규칙 글·입장 인사가 올라가는 채널 이름 */
export const OFFICIAL_RULES_CHANNEL_NAME = "규칙";

/** 운영 알림 종류 — discord-admin-alert.service.ts 의 채널 종류와 같다 */
export type OfficialAlertKind =
  "APPROVAL" | "REPORT" | "APPEAL" | "OPERATION" | "SECURITY";

/**
 * 채널을 누가 보고 쓰는지.
 *  - open-read   : 누구나 보고, 운영진만 쓴다 (공지·규칙)
 *  - member-read : 규칙에 동의한 사람이 보고, 운영진·봇만 쓴다 (내전 모집·업데이트)
 *  - member      : 규칙에 동의한 사람이 보고 쓴다
 *  - staff       : 운영진만
 */
export type OfficialAccess = "open-read" | "member-read" | "member" | "staff";

export interface OfficialRoleSpec {
  key: "admin" | "subAdmin" | "streamer" | "member";
  name: string;
  color: `#${string}`;
  /** 멤버 목록에서 따로 묶어 보일지 */
  hoist: boolean;
}

export interface OfficialChannelSpec {
  name: string;
  kind: "text" | "voice";
  access: OfficialAccess;
  topic?: string;
  /** 음성 채널 정원 (0 = 제한 없음) */
  userLimit?: number;
  /** 이 채널로 보낼 운영 알림 종류 */
  alert?: OfficialAlertKind;
  /** 봇이 특별히 쓰는 채널 */
  purpose?: "rules" | "announce" | "notice";
}

export interface OfficialCategorySpec {
  name: string;
  channels: OfficialChannelSpec[];
}

/** 만들 역할 — 위에서부터 높은 순서. 「인증됨」 자리는 서버 기본 역할 이름으로 바뀐다 */
export function officialRoles(memberRoleName: string): OfficialRoleSpec[] {
  return [
    { key: "admin", name: "운영자", color: "#E8590C", hoist: true },
    { key: "subAdmin", name: "부운영자", color: "#F59F00", hoist: true },
    {
      key: "streamer",
      name: OFFICIAL_STREAMER_ROLE_NAME,
      color: "#9775FA",
      hoist: true,
    },
    { key: "member", name: memberRoleName, color: "#7F8C8D", hoist: false },
  ];
}

export const OFFICIAL_CATEGORIES: OfficialCategorySpec[] = [
  {
    name: "📌 안내",
    channels: [
      {
        name: "공지",
        kind: "text",
        access: "open-read",
        topic: "DROP.ing 공지가 올라와요. 사이트 공지와 이어져 있어요.",
        purpose: "notice",
      },
      {
        name: "규칙",
        kind: "text",
        access: "open-read",
        topic: "규칙을 읽고 아래 버튼을 누르면 나머지 채널이 열려요.",
        purpose: "rules",
      },
      {
        name: "사이트-업데이트",
        kind: "text",
        access: "member-read",
        topic: "사이트에 바뀐 점을 알려요.",
      },
      {
        name: OFFICIAL_TIER_CHANNEL_NAME,
        kind: "text",
        access: "member-read",
        topic:
          "사이트 티어표를 그대로 보여 줘요. 등급이 바뀌면 봇이 글을 고쳐요.",
      },
    ],
  },
  {
    name: "🎮 게임",
    channels: [
      {
        name: "게임-모집",
        kind: "text",
        access: "member-read",
        topic: "DROP.ing 게임 모집 공지가 올라오는 채널이에요.",
        purpose: "announce",
      },
      {
        name: "팀원-구해요",
        kind: "text",
        access: "member",
        topic: "같이 할 사람을 구해요.",
      },
      {
        name: "결과-자랑",
        kind: "text",
        access: "member",
        topic: "게임 결과와 명장면을 올려요.",
      },
    ],
  },
  {
    name: "💬 커뮤니티",
    channels: [
      { name: "자유", kind: "text", access: "member" },
      {
        name: "클립-방송",
        kind: "text",
        access: "member",
        topic: "방송 알림과 클립을 올려요.",
      },
      {
        name: "건의-버그제보",
        kind: "text",
        access: "member",
        topic: "사이트·봇에 바라는 점과 오류를 알려 주세요.",
      },
    ],
  },
  {
    // 게임용 음성 채널은 두지 않는다 — 방을 만들면 그 방 전용 음성 채널이 따로 열린다.
    // 여기는 게임 밖에서 쓰는 곳이다: 그냥 떠드는 자유 채널과, 같이 할 사람을 구하는 모집 채널.
    name: "🔊 음성",
    channels: [
      { name: "자유 1", kind: "voice", access: "member" },
      { name: "자유 2", kind: "voice", access: "member" },
      { name: "스쿼드 모집 1", kind: "voice", access: "member", userLimit: 4 },
      { name: "스쿼드 모집 2", kind: "voice", access: "member", userLimit: 4 },
      { name: "스쿼드 모집 3", kind: "voice", access: "member", userLimit: 4 },
    ],
  },
  {
    name: "🔒 운영진",
    channels: [
      {
        name: "운영-공지",
        kind: "text",
        access: "staff",
        topic: "운영진끼리 알릴 일을 적어요.",
      },
      { name: "운영-회의", kind: "text", access: "staff" },
      {
        name: "티어-조정",
        kind: "text",
        access: "staff",
        topic: "티어·능력치 조정을 의논해요.",
      },
      {
        name: "서버-연동-승인",
        kind: "text",
        access: "staff",
        topic: "디스코드 서버 연동 승인 요청 알림",
        alert: "APPROVAL",
      },
      {
        name: "신고",
        kind: "text",
        access: "staff",
        topic: "사이트에 들어온 신고 알림",
        alert: "REPORT",
      },
      {
        name: "이의제기",
        kind: "text",
        access: "staff",
        topic: "제재 이의제기 알림",
        alert: "APPEAL",
      },
      {
        name: "운영-기록",
        kind: "text",
        access: "staff",
        topic: "운영자 작업 기록과 전적 수집 문제 알림",
        alert: "OPERATION",
      },
      {
        name: "보안-알림",
        kind: "text",
        access: "staff",
        topic: "봇 권한 문제 등 보안 알림",
        alert: "SECURITY",
      },
      { name: "운영 음성", kind: "voice", access: "staff" },
    ],
  },
];

/** 운영 알림 종류 → GitHub 시크릿 이름 */
export const ALERT_SECRET_NAME: Record<OfficialAlertKind, string> = {
  APPROVAL: "ADMIN_ALERT_DISCORD_APPROVAL_CHANNEL_ID",
  REPORT: "ADMIN_ALERT_DISCORD_REPORT_CHANNEL_ID",
  APPEAL: "ADMIN_ALERT_DISCORD_APPEAL_CHANNEL_ID",
  OPERATION: "ADMIN_ALERT_DISCORD_OPERATION_CHANNEL_ID",
  SECURITY: "ADMIN_ALERT_DISCORD_SECURITY_CHANNEL_ID",
};

export interface OfficialRoleIds {
  everyone: string;
  member: string;
  admin: string;
  subAdmin: string;
  bot: string;
}

const VIEW = PermissionFlagsBits.ViewChannel;
const SEND = PermissionFlagsBits.SendMessages;
const CONNECT = PermissionFlagsBits.Connect;

/**
 * 채널 권한 덮어쓰기 계산.
 *
 * 봇 자신에게는 항상 보기·쓰기(음성은 연결)를 준다 — @everyone 의 보기를 막는 채널에서
 * 봇까지 막히면 공지·알림을 못 올린다. 봇이 가진 권한(보기·쓰기·연결)만 쓰므로 관리자
 * 권한이 없어도 설정할 수 있다.
 */
export function officialOverwrites(
  access: OfficialAccess,
  kind: "text" | "voice" | "category",
  ids: OfficialRoleIds,
): Array<{ id: string; allow: bigint; deny: bigint }> {
  // 음성은 「쓰기」 자리에 「연결」 을 쓴다. 카테고리는 둘 다 건다(아래 채널이 물려받는다).
  const use =
    kind === "voice" ? CONNECT : kind === "text" ? SEND : SEND | CONNECT;
  const staff = [ids.admin, ids.subAdmin];
  const bot = { id: ids.bot, allow: VIEW | use, deny: 0n };

  switch (access) {
    case "open-read":
      return [
        { id: ids.everyone, allow: 0n, deny: use },
        ...staff.map((id) => ({ id, allow: VIEW | use, deny: 0n })),
        bot,
      ];
    case "member-read":
      return [
        { id: ids.everyone, allow: 0n, deny: VIEW | use },
        { id: ids.member, allow: VIEW, deny: 0n },
        ...staff.map((id) => ({ id, allow: VIEW | use, deny: 0n })),
        bot,
      ];
    case "member":
      return [
        { id: ids.everyone, allow: 0n, deny: VIEW },
        { id: ids.member, allow: VIEW, deny: 0n },
        ...staff.map((id) => ({ id, allow: VIEW, deny: 0n })),
        bot,
      ];
    case "staff":
      return [
        { id: ids.everyone, allow: 0n, deny: VIEW },
        ...staff.map((id) => ({ id, allow: VIEW | use, deny: 0n })),
        bot,
      ];
  }
}

/**
 * 이미 있는 채널·카테고리의 권한 덮어쓰기를 구성표에 맞춘다. 고친 게 있으면 true.
 *
 * 구성표가 다루는 대상(@everyone·기본 역할·운영진·봇)만 비교해서 고치고, 운영자가 따로 넣은
 * 다른 역할·사람의 덮어쓰기는 그대로 둔다. 이미 같으면 디스코드에 요청하지 않는다.
 */
async function syncOverwrites(
  channel: CategoryChannel | TextChannel | VoiceChannel,
  wanted: Array<{ id: string; allow: bigint; deny: bigint }>,
): Promise<boolean> {
  const current = channel.permissionOverwrites.cache;
  const same = wanted.every((w) => {
    const have = current.get(w.id);
    return (
      !!have && have.allow.bitfield === w.allow && have.deny.bitfield === w.deny
    );
  });
  if (same) return false;
  const wantedIds = new Set(wanted.map((w) => w.id));
  const others = current
    .filter((o) => !wantedIds.has(o.id))
    .map((o) => ({
      id: o.id,
      type: o.type,
      allow: o.allow.bitfield,
      deny: o.deny.bitfield,
    }));
  await channel.permissionOverwrites.set(
    [...others, ...wanted] as OverwriteResolvable[],
    "DROP.ing 공식 서버 구성 맞추기",
  );
  return true;
}

/** 카테고리에 거는 권한 — 안의 채널 중 가장 많이 막힌 쪽에 맞춘다 */
function categoryAccess(category: OfficialCategorySpec): OfficialAccess {
  const all = category.channels.map((c) => c.access);
  if (all.every((a) => a === "staff")) return "staff";
  if (all.every((a) => a === "open-read")) return "open-read";
  return all.includes("open-read") ? "open-read" : "member";
}

/** #규칙 에 올리는 기본 규칙 글 — 운영자가 `/drop rules` 로 고쳐 다시 올릴 수 있다 */
export function buildOfficialRulesMessage() {
  const embed = new EmbedBuilder()
    .setColor(Colors.Orange)
    .setTitle("DROP.ing 서버 규칙")
    .setDescription(
      [
        "**1. 서로 존중해요**",
        "욕설·비하·차별 발언, 특정인을 깎아내리는 말은 하지 않아요.",
        "",
        "**2. 게임 약속을 지켜요**",
        "참가를 신청했으면 시간에 맞춰 들어와요. 말없이 빠지거나 일부러 경기를 망치지 않아요.",
        "",
        "**3. 정정당당하게 해요**",
        "핵·비인가 프로그램, 대리, 계정 돌려쓰기는 안 돼요.",
        "",
        "**4. 광고·도배·사칭 금지**",
        "허락받지 않은 홍보, 같은 글 반복, 다른 사람인 척하는 행동은 안 돼요.",
        "",
        "**5. 판정은 운영자가 해요**",
        "점수·결과에 다툼이 생기면 운영자 판단을 따라요.",
        "",
        "규칙을 어기면 경고, 게임 참가 제한, 내보내기 순으로 조치해요.",
        "",
        "아래 버튼을 누르면 나머지 채널이 열려요.",
        "방송을 하신다면 「스트리머 역할 받기」 로 방송 주소를 알려 주세요.",
      ].join("\n"),
    );
  return { embeds: [embed], components: [buildOfficialRoleButtons()] };
}

/** 「스트리머 역할 받기」 버튼 — 규칙 글과 입장 인사가 같이 쓴다 */
function streamerRoleButton() {
  return new ButtonBuilder()
    .setCustomId(OFFICIAL_STREAMER_ROLE_ID)
    .setLabel("스트리머 역할 받기")
    .setStyle(ButtonStyle.Secondary);
}

/**
 * #규칙 글 아래 버튼 줄 — 규칙 동의 · 스트리머 역할 · 게임 알림.
 * 이미 올라간 규칙 글에도 이 줄만 갈아 끼운다(`/drop setupserver` 를 다시 돌리면).
 */
export function buildOfficialRoleButtons() {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(OFFICIAL_RULES_AGREE_ID)
      .setLabel("규칙에 동의합니다")
      .setStyle(ButtonStyle.Success),
    streamerRoleButton(),
    new ButtonBuilder()
      .setCustomId(ALERT_ON_ID)
      .setLabel("게임 알림 받기")
      .setStyle(ButtonStyle.Secondary),
  );
}

/** 입장 인사의 동의 버튼 ID 에서 그 글의 주인(디스코드 ID)을 꺼낸다. 인사 글이 아니면 null */
export function welcomeOwnerOf(customId: string): string | null {
  return customId.startsWith(OFFICIAL_WELCOME_AGREE_PREFIX)
    ? customId.slice(OFFICIAL_WELCOME_AGREE_PREFIX.length) || null
    : null;
}

/**
 * 새로 들어온 사람에게 #규칙 에 올리는 인사 글.
 * 그 사람을 불러 알림이 가게 하고, 버튼을 바로 붙여 #규칙 글을 찾아 내려갈 필요가 없게 한다.
 * 동의하면 봇이 이 글을 지운다(채널에 인사 글이 쌓이지 않게).
 */
export function buildOfficialWelcomeMessage(memberId: string) {
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`${OFFICIAL_WELCOME_AGREE_PREFIX}${memberId}`)
      .setLabel("규칙에 동의합니다")
      .setStyle(ButtonStyle.Success),
    streamerRoleButton(),
  );
  return {
    content: [
      `<@${memberId}> 님, DROP.ing 서버에 오신 걸 환영해요.`,
      "위 규칙을 읽고 **「규칙에 동의합니다」** 를 누르면 나머지 채널이 열려요.",
      "방송을 하신다면 **「스트리머 역할 받기」** 로 방송 주소를 알려 주세요.",
    ].join("\n"),
    components: [row],
    // 이 글로 부를 사람은 들어온 본인 한 명뿐이다
    allowedMentions: { users: [memberId] },
  };
}

export interface OfficialSetupReport {
  /** 권한이 모자라 시작도 못 했을 때의 이유 */
  blocked: string | null;
  rolesCreated: string[];
  rolesKept: string[];
  /** 이미 있었고 지금 구성에 맞게 고친 역할 */
  rolesUpdated: string[];
  channelsCreated: string[];
  channelsKept: string[];
  /** 이미 있었고 지금 구성에 맞게 고친 채널·카테고리 */
  channelsUpdated: string[];
  /** 만들다 실패한 항목과 이유 */
  failed: string[];
  rulesPosted: boolean;
  /** 이미 있던 규칙 글의 글·버튼을 지금 구성으로 고쳤는지 */
  rulesButtonsUpdated?: boolean;
  announceChannelId: string | null;
  /** 사이트 공지와 이어지는 #공지 */
  noticeChannelId: string | null;
  alertChannelIds: Partial<Record<OfficialAlertKind, string>>;
}

/**
 * 서버를 구성표대로 꾸린다. 없는 것만 만들고, 결과를 보고서로 돌려준다.
 * (디스코드 호출 실패는 항목별로 모아 끝까지 진행한다)
 */
export async function runOfficialGuildSetup(
  guild: Guild,
  memberRoleName: string,
): Promise<OfficialSetupReport> {
  const report: OfficialSetupReport = {
    blocked: null,
    rolesCreated: [],
    rolesKept: [],
    rolesUpdated: [],
    channelsCreated: [],
    channelsKept: [],
    channelsUpdated: [],
    failed: [],
    rulesPosted: false,
    announceChannelId: null,
    noticeChannelId: null,
    alertChannelIds: {},
  };

  const me = guild.members.me ?? (await guild.members.fetchMe());
  const missing = [
    !me.permissions.has(PermissionFlagsBits.ManageRoles) && "역할 관리",
    !me.permissions.has(PermissionFlagsBits.ManageChannels) && "채널 관리",
  ].filter(Boolean);
  if (missing.length) {
    report.blocked = `봇에게 ${missing.join("·")} 권한이 없어요. \`/drop setup\` 의 「권한 다시 주기」 로 권한을 채운 뒤 다시 실행해 주세요.`;
    return report;
  }

  // ── 역할 ──────────────────────────────────────────────
  const roles = await guild.roles.fetch();
  const roleByKey = new Map<OfficialRoleSpec["key"], Role>();
  for (const spec of officialRoles(memberRoleName)) {
    const existing = roles.find((r) => r.name === spec.name && !r.managed);
    if (existing) {
      roleByKey.set(spec.key, existing);
      // 이미 있는 역할은 새로 만들지 않고, 색·묶어 보이기만 구성표에 맞춘다
      const differs =
        existing.hexColor.toLowerCase() !== spec.color.toLowerCase() ||
        existing.hoist !== spec.hoist;
      if (!differs) {
        report.rolesKept.push(spec.name);
        continue;
      }
      try {
        await existing.edit({
          color: spec.color,
          hoist: spec.hoist,
          reason: "DROP.ing 공식 서버 구성 맞추기",
        });
        report.rolesUpdated.push(spec.name);
      } catch (err: any) {
        report.rolesKept.push(spec.name);
        report.failed.push(
          `역할 「${spec.name}」 고치기: ${err?.message ?? "실패"}`,
        );
      }
      continue;
    }
    try {
      const role = await guild.roles.create({
        name: spec.name,
        color: spec.color,
        hoist: spec.hoist,
        reason: "DROP.ing 공식 서버 구성",
      });
      roleByKey.set(spec.key, role);
      report.rolesCreated.push(spec.name);
    } catch (err: any) {
      report.failed.push(`역할 「${spec.name}」: ${err?.message ?? "실패"}`);
    }
  }

  const member = roleByKey.get("member");
  const admin = roleByKey.get("admin");
  const subAdmin = roleByKey.get("subAdmin");
  if (!member || !admin || !subAdmin) {
    report.blocked =
      "기본 역할을 만들지 못해 채널은 만들지 않았어요. 봇 권한을 확인해 주세요.";
    return report;
  }
  const ids: OfficialRoleIds = {
    everyone: guild.id,
    member: member.id,
    admin: admin.id,
    subAdmin: subAdmin.id,
    bot: me.id,
  };

  // ── 카테고리·채널 ─────────────────────────────────────
  const channels = await guild.channels.fetch();
  let rulesChannel: TextChannel | null = null;
  let rulesIsNew = false;

  for (const categorySpec of OFFICIAL_CATEGORIES) {
    let category = channels.find(
      (c) =>
        c?.type === ChannelType.GuildCategory && c.name === categorySpec.name,
    ) as CategoryChannel | undefined;
    if (!category) {
      try {
        category = await guild.channels.create({
          name: categorySpec.name,
          type: ChannelType.GuildCategory,
          permissionOverwrites: officialOverwrites(
            categoryAccess(categorySpec),
            "category",
            ids,
          ) as OverwriteResolvable[],
          reason: "DROP.ing 공식 서버 구성",
        });
      } catch (err: any) {
        report.failed.push(
          `카테고리 「${categorySpec.name}」: ${err?.message ?? "실패"}`,
        );
        continue;
      }
    } else {
      // 이미 있는 카테고리는 권한만 구성표에 맞춘다
      try {
        const fixed = await syncOverwrites(
          category,
          officialOverwrites(categoryAccess(categorySpec), "category", ids),
        );
        if (fixed) report.channelsUpdated.push(`📁 ${categorySpec.name}`);
      } catch (err: any) {
        report.failed.push(
          `카테고리 「${categorySpec.name}」 고치기: ${err?.message ?? "실패"}`,
        );
      }
    }

    for (const spec of categorySpec.channels) {
      const type =
        spec.kind === "voice" ? ChannelType.GuildVoice : ChannelType.GuildText;
      const label = spec.kind === "voice" ? `🔊 ${spec.name}` : `#${spec.name}`;
      let channel = channels.find(
        (c) => c?.type === type && c.name === spec.name,
      ) as TextChannel | VoiceChannel | undefined;
      let created = false;

      if (channel) {
        // 이미 있는 채널은 새로 만들지 않고 카테고리·설명·정원·권한을 구성표에 맞춘다
        try {
          let fixed = false;
          if (channel.parentId !== category.id) {
            // 권한은 아래에서 따로 맞추므로 카테고리 권한을 물려받지 않게 옮긴다
            await channel.setParent(category.id, { lockPermissions: false });
            fixed = true;
          }
          if (
            spec.kind === "text" &&
            ((channel as TextChannel).topic ?? "") !== (spec.topic ?? "")
          ) {
            await (channel as TextChannel).setTopic(spec.topic ?? null);
            fixed = true;
          }
          if (
            spec.kind === "voice" &&
            (channel as VoiceChannel).userLimit !== (spec.userLimit ?? 0)
          ) {
            await (channel as VoiceChannel).setUserLimit(spec.userLimit ?? 0);
            fixed = true;
          }
          if (
            await syncOverwrites(
              channel,
              officialOverwrites(spec.access, spec.kind, ids),
            )
          ) {
            fixed = true;
          }
          (fixed ? report.channelsUpdated : report.channelsKept).push(label);
        } catch (err: any) {
          report.channelsKept.push(label);
          report.failed.push(`${label} 고치기: ${err?.message ?? "실패"}`);
        }
      } else {
        try {
          channel = (await guild.channels.create({
            name: spec.name,
            type,
            parent: category.id,
            topic: spec.kind === "text" ? spec.topic : undefined,
            userLimit: spec.kind === "voice" ? spec.userLimit : undefined,
            permissionOverwrites: officialOverwrites(
              spec.access,
              spec.kind,
              ids,
            ) as OverwriteResolvable[],
            reason: "DROP.ing 공식 서버 구성",
          })) as TextChannel | VoiceChannel;
          created = true;
          report.channelsCreated.push(label);
        } catch (err: any) {
          report.failed.push(`${label}: ${err?.message ?? "실패"}`);
          continue;
        }
      }

      if (spec.alert) report.alertChannelIds[spec.alert] = channel.id;
      if (spec.purpose === "announce") report.announceChannelId = channel.id;
      if (spec.purpose === "notice") report.noticeChannelId = channel.id;
      if (spec.purpose === "rules") {
        rulesChannel = channel as TextChannel;
        rulesIsNew = created;
      }
    }
  }

  // ── 규칙 글 + 동의 버튼 ───────────────────────────────
  // 새로 만든 채널이거나, 있던 채널에 봇이 올린 글이 하나도 없을 때만 올린다(중복 방지).
  if (rulesChannel) {
    try {
      let already = false;
      if (!rulesIsNew) {
        const recent = await rulesChannel.messages.fetch({ limit: 30 });
        already = recent.some((m) => m.author.id === me.id);
        // 전에 올린 규칙 글(동의 버튼이 달린 글)은 새로 올리지 않고 글·버튼을 지금 것으로 고친다.
        // 입장 인사 글은 버튼 ID 가 달라 여기에 걸리지 않고, `/drop rules` 로 따로 쓴 글은
        // 동의 버튼이 없어 건드리지 않는다.
        const posted = recent.find(
          (m) =>
            m.author.id === me.id &&
            m.components.some((row) =>
              ((row as any).components ?? []).some(
                (c: any) => c.customId === OFFICIAL_RULES_AGREE_ID,
              ),
            ),
        );
        if (posted) {
          const count = posted.components.reduce(
            (sum, row) => sum + ((row as any).components?.length ?? 0),
            0,
          );
          const fresh = buildOfficialRulesMessage();
          const sameText =
            posted.embeds[0]?.description === fresh.embeds[0].data.description;
          if (
            !sameText ||
            count !== buildOfficialRoleButtons().components.length
          ) {
            await posted.edit(fresh);
            report.rulesButtonsUpdated = true;
          }
        }
      }
      if (!already) {
        await rulesChannel.send(buildOfficialRulesMessage());
        report.rulesPosted = true;
      }
    } catch (err: any) {
      report.failed.push(`규칙 글 올리기: ${err?.message ?? "실패"}`);
    }
  }

  return report;
}

/** 보고서를 명령 답글(나만 보임)로 옮긴다 */
export function formatOfficialSetupReport(
  report: OfficialSetupReport,
  extra: {
    guildId: string;
    announceNote: string | null;
    noticeNote?: string | null;
  },
): string {
  if (report.blocked) return `❌ ${report.blocked}`;
  const lines: string[] = ["✅ 공식 서버 구성을 마쳤어요.", ""];
  const list = (title: string, items: string[]) => {
    if (items.length) lines.push(`**${title}** ${items.join(", ")}`);
  };
  list("새로 만든 역할:", report.rolesCreated);
  list("구성에 맞게 고친 역할:", report.rolesUpdated);
  list("이미 있던 역할(그대로):", report.rolesKept);
  list("새로 만든 채널:", report.channelsCreated);
  list("구성에 맞게 고친 채널:", report.channelsUpdated);
  list("이미 있던 채널(그대로):", report.channelsKept);
  if (report.rulesPosted) {
    lines.push("**규칙:** 기본 규칙 글과 동의 버튼을 #규칙 에 올렸어요.");
  }
  if (report.rulesButtonsUpdated) {
    lines.push(
      "**규칙:** #규칙 에 있던 규칙 글과 버튼을 지금 구성으로 고쳤어요.",
    );
  }
  if (extra.announceNote) lines.push(`**게임 모집:** ${extra.announceNote}`);
  if (extra.noticeNote) lines.push(`**공지 연동:** ${extra.noticeNote}`);
  if (report.failed.length) {
    lines.push("", "**실패한 항목**", ...report.failed.map((f) => `- ${f}`));
  }

  const alerts = Object.entries(report.alertChannelIds) as Array<
    [OfficialAlertKind, string]
  >;
  if (alerts.length) {
    lines.push(
      "",
      "**운영 알림 연결에 넣을 값** (GitHub 시크릿)",
      "```",
      `ADMIN_ALERT_DISCORD_GUILD_ID=${extra.guildId}`,
      ...alerts.map(([kind, id]) => `${ALERT_SECRET_NAME[kind]}=${id}`),
      "```",
    );
  }
  lines.push(
    "",
    "**직접 해 주실 일**",
    "- 「운영자」「부운영자」「스트리머」 역할을 해당하는 사람에게 붙여 주세요.",
    "- 서버 설정 → 역할에서 봇 역할이 맨 위에 있는지 확인해 주세요.",
  );
  return lines.join("\n").slice(0, 1950);
}
