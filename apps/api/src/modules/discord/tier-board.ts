import {
  PUBG_NEWBIE_TIER,
  PUBG_TIERS,
  PUBG_TIER_BANDS,
  pubgTierLabel,
  type PubgTierBand,
} from "@nexus/types";

/**
 * 디스코드 #티어표 글 만들기 (사용자 결정 2027-01-02: 닉네임만, 티어마다 글 하나).
 *
 * 사이트 티어표와 같은 말을 쓴다 — 상·중·하, 임시, 배린이, 등급 산정 전.
 * 편성 점수는 운영자 전용이라 여기에는 싣지 않는다.
 * 순수 함수라 디스코드 없이 따로 검사한다.
 */

/** 맨 위 안내 글의 제목 — 이 제목으로 안내 글을 알아본다 */
export const TIER_BOARD_HEAD_TITLE = "DROP.ing 티어표";
/** 디스코드 임베드 본문 한도(4096)보다 조금 작게 */
export const TIER_BOARD_BODY_MAX = 3900;

export interface TierBoardEntry {
  /** 배그 닉네임(없으면 사이트 이름) */
  name: string;
  tier: string | null;
  band: PubgTierBand | null;
  /** 판수가 모자라 「임시」인지 */
  provisional: boolean;
}

export interface TierBoardSection {
  /** 어느 글인지 — "head", "1"~"10", "none" */
  key: string;
  title: string;
  body: string;
}

/** 닉네임의 `_`·`*` 같은 글자가 디스코드에서 기울임·굵게로 먹지 않게 한다 */
export function escapeDiscordText(text: string): string {
  return text.replace(/([\\_*~`|>])/g, "\\$1");
}

function nameOf(entry: TierBoardEntry): string {
  return `${escapeDiscordText(entry.name)}${entry.provisional ? " (임시)" : ""}`;
}

function byName(a: TierBoardEntry, b: TierBoardEntry): number {
  return a.name.localeCompare(b.name, "ko");
}

/** 한도를 넘으면 이름 단위로 뒤를 자르고 몇 명이 빠졌는지 적는다 */
function fitBody(lines: string[], total: number): string {
  const body = lines.join("\n");
  if (body.length <= TIER_BOARD_BODY_MAX) return body;
  const cut = body.slice(0, TIER_BOARD_BODY_MAX);
  const trimmed = cut.slice(0, cut.lastIndexOf(","));
  // 줄마다 첫 이름 하나 + 쉼표 하나에 이름 하나
  const shown = trimmed.split("\n").length + (trimmed.match(/,/g)?.length ?? 0);
  return `${trimmed} … 외 ${Math.max(1, total - shown)}명은 사이트에서 볼 수 있어요.`;
}

/**
 * 티어표 글 목록 — 안내 글, 사람이 있는 티어(높은 순), 배린이, 등급 산정 전 순서.
 * 사람이 없는 티어는 글을 만들지 않는다.
 */
export function buildTierBoardSections(
  entries: TierBoardEntry[],
  siteUrl: string,
): TierBoardSection[] {
  const sections: TierBoardSection[] = [
    {
      key: "head",
      title: TIER_BOARD_HEAD_TITLE,
      body: [
        "사이트에서 등급이 바뀌면 이 채널의 글도 따라 바뀌어요.",
        `KDA·평딜 같은 기록은 사이트 티어표에서 볼 수 있어요 → ${siteUrl}`,
      ].join("\n"),
    },
  ];

  for (const tier of PUBG_TIERS) {
    const members = entries.filter((e) => e.tier === tier).sort(byName);
    if (members.length === 0) continue;
    const title = `${pubgTierLabel(tier)} · ${members.length}명`;
    // 배린이는 상·중·하로 나누지 않는다
    const lines =
      tier === PUBG_NEWBIE_TIER
        ? [members.map(nameOf).join(", ")]
        : PUBG_TIER_BANDS.map((band) => {
            // 구간이 비어 있는 사람은 가운데로 본다(사이트와 같은 기준)
            const inBand = members.filter((e) => (e.band ?? "중") === band);
            return inBand.length
              ? `**${band}**  ${inBand.map(nameOf).join(", ")}`
              : null;
          }).filter((line): line is string => line !== null);
    sections.push({
      key: tier,
      title,
      body: fitBody(lines, members.length),
    });
  }

  const unrated = entries.filter((e) => !e.tier).sort(byName);
  if (unrated.length > 0) {
    sections.push({
      key: "none",
      title: `${pubgTierLabel(null)} · ${unrated.length}명`,
      body: fitBody([unrated.map(nameOf).join(", ")], unrated.length),
    });
  }
  return sections;
}

/** 글 제목 → 어느 글인지. 티어표 글이 아니면 null */
export function tierBoardKeyOfTitle(
  title: string | null | undefined,
): string | null {
  if (!title) return null;
  if (title === TIER_BOARD_HEAD_TITLE) return "head";
  const label = title.split(" · ")[0];
  if (label === pubgTierLabel(null)) return "none";
  return PUBG_TIERS.find((tier) => pubgTierLabel(tier) === label) ?? null;
}
