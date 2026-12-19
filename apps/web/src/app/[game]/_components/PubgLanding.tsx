// 배그 전용 랜딩. 비로그인 사용자가 `/pubg` 에 들어오면 보이는 본문이다.
//
// 서버 컴포넌트다 — `[game]/page.tsx` 가 서버에서 렌더해 prop 으로 넘기므로
// 검색봇과 첫 화면에 본문이 HTML 로 그대로 나간다. 종합 홈(`/`)의
// `LandingContent` 와 같은 방식이다.
//
// 이 화면은 `/pubg` 아래라 앱 셸이 `.game-pubg` 토큰을 씌운다. 그래서 색은
// 하드코딩하지 않고 토큰(bg-bg-*, text-accent-primary, rounded-panel,
// font-figure)만 쓴다 — 배그 테마를 고치면 랜딩도 같이 따라간다.
import Link from "next/link";
import type { LucideIcon } from "lucide-react";
import {
  ArrowRight,
  BarChart3,
  Check,
  ChevronRight,
  Crosshair,
  Radar,
  Shuffle,
  Timer,
  Trophy,
  UserRoundCheck,
} from "lucide-react";
import {
  BATTLE_ROYALE_ROUNDS,
  DEFAULT_PUBG_POINT_RULE,
  KILL_MATCH_DURATION_MINUTES,
  KILL_MATCH_POINT_RULE,
  PUBG_PLATFORM_LABELS,
  PUBG_PLATFORMS,
  calculateScrimPoints,
  getPubgGameMode,
} from "@nexus/types";

/** 로그인 뒤 돌아올 곳. 로그인하면 같은 주소에서 대시보드가 열린다. */
const LOGIN_HREF = "/auth/login?redirect=/pubg";

/** 진행시간·경기 수 범위는 방 생성 DTO 와 같은 공용 상수에서 읽는다. */
const KILL_MATCH_MINUTES = KILL_MATCH_DURATION_MINUTES;

/** 정원 배열 → "8·12·16명" 처럼 이어 붙인다. */
function joinSizes(sizes: readonly number[]): string {
  return `${sizes.join("·")}명`;
}

/** 정원 배열 → "2~4팀" 처럼 4인 스쿼드 기준 팀 수 범위로 바꾼다. */
function squadRange(sizes: readonly number[]): string {
  const min = Math.min(...sizes) / 4;
  const max = Math.max(...sizes) / 4;
  return `${min}~${max}팀`;
}

/** 부호를 붙인 점수 표기. 음수는 진짜 마이너스 기호(−)로 쓴다. */
function signed(value: number): string {
  if (value > 0) return `+${value}`;
  if (value < 0) return `−${Math.abs(value)}`;
  return "0";
}

const killMatch = getPubgGameMode("KILL_MATCH");
const battleRoyale = getPubgGameMode("BATTLE_ROYALE");

// ─── 히어로 오른쪽 견본 리더보드 ──────────────────────────────
// 실제 점수 함수(`calculateScrimPoints`)와 기본 규칙표로 계산한다.
// 숫자를 손으로 적어 두면 규칙표가 바뀌었을 때 견본만 틀린 채로 남는다.
const sampleRounds: Array<{
  team: string;
  /** 판마다 [순위, 킬] */
  rounds: Array<[number, number]>;
}> = [
  {
    team: "스쿼드 알파",
    rounds: [
      [1, 9],
      [3, 6],
      [2, 7],
    ],
  },
  {
    team: "새벽 낙하조",
    rounds: [
      [2, 11],
      [1, 4],
      [6, 8],
    ],
  },
  {
    team: "보급상자 4인",
    rounds: [
      [4, 5],
      [2, 9],
      [1, 3],
    ],
  },
  {
    team: "자기장 탈출",
    rounds: [
      [3, 4],
      [5, 7],
      [4, 6],
    ],
  },
  {
    team: "파밍 장인들",
    rounds: [
      [7, 3],
      [4, 2],
      [3, 5],
    ],
  },
];

const sampleLeaderboard = sampleRounds
  .map(({ team, rounds }) => {
    const placementPoints = rounds.reduce(
      (sum, [placement]) =>
        sum + calculateScrimPoints(placement, 0, DEFAULT_PUBG_POINT_RULE),
      0,
    );
    const kills = rounds.reduce((sum, [, k]) => sum + k, 0);
    const chickens = rounds.filter(([placement]) => placement === 1).length;
    const total = rounds.reduce(
      (sum, [placement, k]) =>
        sum + calculateScrimPoints(placement, k, DEFAULT_PUBG_POINT_RULE),
      0,
    );
    return { team, placementPoints, kills, chickens, total };
  })
  .sort((a, b) => b.total - a.total);

// ─── 진행 흐름 4단계 ─────────────────────────────────────────
const steps: Array<{
  index: string;
  icon: LucideIcon;
  title: string;
  description: string;
}> = [
  {
    index: "01",
    icon: UserRoundCheck,
    title: "배그 계정 연결",
    description: `${PUBG_PLATFORMS.map((p) => PUBG_PLATFORM_LABELS[p].long).join("·")} 닉네임을 조회해 확인한 뒤 등록합니다. 한 번 연결하면 기록 수집과 편성 점수에 그대로 쓰입니다.`,
  },
  {
    index: "02",
    icon: Shuffle,
    title: "모집과 스쿼드 편성",
    description:
      "방을 열고 인원을 모은 뒤 경매·스네이크·자동 편성·자유 선택 중에서 4인 스쿼드를 짭니다. 방장이 결과를 확인하고 확정합니다.",
  },
  {
    index: "03",
    icon: Radar,
    title: "경기 기록 수집",
    description:
      "끝난 경기의 순위·킬을 PUBG 기록에서 가져옵니다. 킬내기는 서버가 시간 안의 경기를 자동으로 모으고, 배틀로얄은 판마다 수집하거나 직접 입력합니다.",
  },
  {
    index: "04",
    icon: BarChart3,
    title: "리더보드와 전적",
    description:
      "판별·누적 순위표와 점수 추이 그래프로 흐름을 보고, 참가 이력·평균 순위·킬이 개인 전적에 쌓입니다.",
  },
];

const heroSignals = [
  "스팀·카카오 모두 지원",
  "4인 스쿼드 자동 편성",
  "완료 경기 기록 자동 수집",
];

export function PubgLanding() {
  return (
    <div className="w-full">
      {/* ─── 히어로 ─────────────────────────────────────────── */}
      <section className="px-4 pb-16 pt-10 sm:px-6 md:pb-24 md:pt-16">
        <div className="mx-auto grid max-w-[1280px] items-center gap-12 lg:grid-cols-[1fr_1fr] lg:gap-16">
          <div>
            <p className="font-figure text-xs font-semibold uppercase tracking-[0.2em] text-accent-primary">
              BATTLEGROUNDS · 4인 스쿼드 내전
            </p>
            <h1 className="mt-5 break-keep text-[clamp(2.5rem,5.5vw,4.75rem)] font-black leading-[1.02] tracking-[-0.04em] text-text-primary">
              배그 내전,
              <br />
              편성부터
              <br />
              <span className="text-accent-primary">최종 순위까지</span>
            </h1>
            <p className="mt-6 max-w-xl break-keep text-base leading-7 text-text-secondary sm:text-lg sm:leading-8">
              킬내기와 배틀로얄 중 하나를 고르면 스쿼드 편성, 경기 기록 수집,
              리더보드까지 한 흐름으로 이어집니다.
            </p>
            <div className="mt-8 flex flex-col gap-3 sm:flex-row">
              <Link
                href={LOGIN_HREF}
                className="group inline-flex min-h-12 items-center justify-center gap-2 rounded-control bg-accent-primary px-6 text-sm font-bold text-accent-on transition-colors hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-gold"
              >
                배그 내전 시작하기
                <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-1" />
              </Link>
              <Link
                href="/pubg/tournaments"
                className="inline-flex min-h-12 items-center justify-center gap-2 rounded-control border border-text-primary/15 px-6 text-sm font-semibold text-text-secondary transition-colors hover:bg-bg-tertiary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-gold"
              >
                열린 내전 보기
                <ChevronRight className="h-4 w-4" />
              </Link>
            </div>
            <ul
              className="mt-6 flex flex-wrap gap-x-5 gap-y-2 text-xs font-medium text-text-tertiary"
              aria-label="서비스 특징"
            >
              {heroSignals.map((signal) => (
                <li
                  key={signal}
                  className="flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Check
                    className="h-3.5 w-3.5 text-accent-primary"
                    aria-hidden="true"
                  />
                  {signal}
                </li>
              ))}
            </ul>
          </div>

          <SampleLeaderboard />
        </div>
      </section>

      {/* ─── 두 가지 진행 방식 ──────────────────────────────── */}
      <section className="border-y border-text-primary/[0.07] bg-bg-secondary/40 px-4 py-16 sm:px-6 md:py-24">
        <div className="mx-auto max-w-[1280px]">
          <SectionHeading
            eyebrow="진행 방식"
            title="방을 열 때 하나만 고르면 됩니다"
            description="두 방식 모두 4인 스쿼드 단위로 점수를 누적하고, 규칙표는 방마다 바꿀 수 있습니다."
          />
          <div className="mt-10 grid gap-4 md:grid-cols-2">
            <ModeCard
              icon={Timer}
              label={killMatch.label}
              summary="제한시간 동안 붙어 싸우는 소규모 내전"
              facts={[
                [
                  "정원",
                  `${joinSizes(killMatch.roomSizes)} (${squadRange(killMatch.roomSizes)})`,
                ],
                [
                  "진행",
                  `제한시간 ${KILL_MATCH_MINUTES.min}~${KILL_MATCH_MINUTES.max}분`,
                ],
                ["집계", "시간 안에 시작한 경기를 자동 수집"],
              ]}
              rules={[
                ["킬", signed(KILL_MATCH_POINT_RULE.killPoints)],
                ["사망", signed(KILL_MATCH_POINT_RULE.deathPoints ?? 0)],
                ["치킨", signed(KILL_MATCH_POINT_RULE.placementPoints[0] ?? 0)],
              ]}
              note="사망이 감점이라 합계가 음수가 될 수 있습니다."
            />
            <ModeCard
              icon={Crosshair}
              label={battleRoyale.label}
              summary="여러 스쿼드가 한 판에 들어가는 대회형 내전"
              facts={[
                [
                  "정원",
                  `${Math.min(...battleRoyale.roomSizes)}~${Math.max(...battleRoyale.roomSizes)}명 (${squadRange(battleRoyale.roomSizes)})`,
                ],
                [
                  "진행",
                  `${BATTLE_ROYALE_ROUNDS.min}~${BATTLE_ROYALE_ROUNDS.max}판, 전 팀이 매 판 참가`,
                ],
                ["집계", "판마다 결과 수집 또는 직접 입력"],
              ]}
              rules={[
                ["킬", signed(DEFAULT_PUBG_POINT_RULE.killPoints)],
                [
                  `1~${DEFAULT_PUBG_POINT_RULE.placementPoints.length}위`,
                  DEFAULT_PUBG_POINT_RULE.placementPoints.join("·"),
                ],
              ]}
              note={`${DEFAULT_PUBG_POINT_RULE.placementPoints.length + 1}위 아래는 순위 점수 0점입니다.`}
            />
          </div>
        </div>
      </section>

      {/* ─── 진행 흐름 ──────────────────────────────────────── */}
      <section className="px-4 py-16 sm:px-6 md:py-24">
        <div className="mx-auto max-w-[1280px]">
          <SectionHeading
            eyebrow="진행 흐름"
            title="모집에서 기록까지 네 단계"
            description="단계마다 따로 도구를 켤 필요 없이 같은 방에서 이어집니다."
          />
          <ol className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {steps.map(({ index, icon: Icon, title, description }) => (
              <li
                key={index}
                className="rounded-panel border border-text-primary/[0.08] bg-bg-secondary p-5 sm:p-6"
              >
                <div className="flex items-center justify-between">
                  <span className="flex h-10 w-10 items-center justify-center rounded-control bg-accent-primary/10 text-accent-primary">
                    <Icon className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <span className="font-figure text-sm font-semibold text-text-muted">
                    {index}
                  </span>
                </div>
                <h3 className="mt-5 break-keep text-lg font-bold text-text-primary">
                  {title}
                </h3>
                <p className="mt-2 break-keep text-sm leading-6 text-text-secondary">
                  {description}
                </p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* ─── 마지막 행동 유도 ───────────────────────────────── */}
      <section className="px-4 pb-20 sm:px-6 md:pb-28">
        <div className="mx-auto flex max-w-[1280px] flex-col items-start gap-6 rounded-panel bg-accent-primary/[0.08] px-6 py-10 sm:px-10 md:flex-row md:items-center md:justify-between md:py-12">
          <div>
            <h2 className="break-keep text-2xl font-black tracking-[-0.03em] text-text-primary sm:text-3xl">
              이번 주 스쿼드, 여기서 짜보세요
            </h2>
            <p className="mt-2 break-keep text-sm text-text-secondary sm:text-base">
              Discord 계정으로 로그인하면 바로 방을 열 수 있습니다.
            </p>
          </div>
          <div className="flex w-full flex-col gap-3 sm:w-auto sm:flex-row">
            <Link
              href={LOGIN_HREF}
              className="inline-flex min-h-12 items-center justify-center gap-2 whitespace-nowrap rounded-control bg-accent-primary px-6 text-sm font-bold text-accent-on transition-colors hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-gold"
            >
              Discord로 시작하기
              <ArrowRight className="h-4 w-4" />
            </Link>
            <Link
              href="/pubg/ranking"
              className="inline-flex min-h-12 items-center justify-center gap-2 whitespace-nowrap rounded-control px-6 text-sm font-semibold text-text-secondary transition-colors hover:bg-bg-tertiary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-gold"
            >
              <Trophy className="h-4 w-4" aria-hidden="true" />
              랭킹 보기
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}

/** 섹션 머리말. 작은 영문 위 꼬리표 + 제목 + 설명. */
function SectionHeading({
  eyebrow,
  title,
  description,
}: {
  eyebrow: string;
  title: string;
  description: string;
}) {
  return (
    <div className="max-w-2xl">
      <p className="font-figure text-xs font-semibold uppercase tracking-[0.2em] text-accent-primary">
        {eyebrow}
      </p>
      <h2 className="mt-3 break-keep text-[clamp(1.75rem,3vw,2.5rem)] font-black leading-[1.1] tracking-[-0.03em] text-text-primary">
        {title}
      </h2>
      <p className="mt-3 break-keep text-sm leading-6 text-text-secondary sm:text-base">
        {description}
      </p>
    </div>
  );
}

/** 진행 방식 한 장. 위는 사실(정원·진행·집계), 아래는 기본 점수표. */
function ModeCard({
  icon: Icon,
  label,
  summary,
  facts,
  rules,
  note,
}: {
  icon: LucideIcon;
  label: string;
  summary: string;
  facts: Array<[string, string]>;
  rules: Array<[string, string]>;
  note: string;
}) {
  return (
    <article className="flex flex-col rounded-panel border border-text-primary/[0.08] bg-bg-secondary p-5 sm:p-7">
      <div className="flex items-center gap-3">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-control bg-accent-primary text-accent-on">
          <Icon className="h-5 w-5" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <h3 className="text-xl font-black text-text-primary">{label}</h3>
          <p className="break-keep text-sm text-text-tertiary">{summary}</p>
        </div>
      </div>

      <dl className="mt-6 space-y-3 text-sm">
        {facts.map(([term, value]) => (
          <div key={term} className="flex gap-4">
            <dt className="w-10 shrink-0 whitespace-nowrap text-text-muted">
              {term}
            </dt>
            <dd className="break-keep font-medium text-text-primary">
              {value}
            </dd>
          </div>
        ))}
      </dl>

      <div className="mt-6 rounded-control bg-bg-tertiary p-4">
        <p className="text-xs font-semibold text-text-muted">기본 점수</p>
        <ul className="mt-3 flex flex-wrap gap-2">
          {rules.map(([term, value]) => (
            <li
              key={term}
              className="flex items-baseline gap-2 rounded-chip bg-bg-elevated px-3 py-1.5 text-sm"
            >
              <span className="whitespace-nowrap text-text-secondary">
                {term}
              </span>
              <span className="font-figure font-bold text-accent-primary">
                {value}
              </span>
            </li>
          ))}
        </ul>
        <p className="mt-3 break-keep text-xs leading-5 text-text-tertiary">
          {note}
        </p>
      </div>
    </article>
  );
}

/**
 * 히어로 오른쪽 견본. 배틀로얄 3판을 마친 누적 순위표 모양이다.
 * 실제 화면이 아니라 설명용 그림이라 스크린리더에는 표로 읽히되 제목에 "예시"를 단다.
 */
function SampleLeaderboard() {
  return (
    <div className="rounded-panel border border-text-primary/[0.08] bg-bg-secondary p-4 sm:p-6">
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="font-figure text-[11px] font-semibold uppercase tracking-[0.18em] text-text-muted">
            예시 · 배틀로얄
          </p>
          <p className="mt-1 text-base font-bold text-text-primary">
            누적 순위
          </p>
        </div>
        <span className="whitespace-nowrap rounded-chip bg-accent-primary/10 px-2.5 py-1 font-figure text-xs font-semibold text-accent-primary">
          3 / 3판 종료
        </span>
      </div>

      <table className="mt-5 w-full text-sm">
        <caption className="sr-only">배틀로얄 3판 누적 순위 예시</caption>
        <thead>
          <tr className="text-left text-xs text-text-muted">
            <th scope="col" className="w-9 pb-2 font-medium">
              #
            </th>
            <th scope="col" className="pb-2 font-medium">
              스쿼드
            </th>
            <th
              scope="col"
              className="hidden pb-2 text-right font-medium sm:table-cell"
            >
              순위점
            </th>
            <th scope="col" className="pb-2 text-right font-medium">
              킬
            </th>
            <th scope="col" className="pb-2 text-right font-medium">
              합계
            </th>
          </tr>
        </thead>
        <tbody className="font-figure">
          {sampleLeaderboard.map((row, i) => (
            <tr
              key={row.team}
              // 1위만 옅은 노랑 바탕으로 구분한다 (왼쪽 색 막대는 쓰지 않는다).
              className={
                i === 0
                  ? "bg-accent-primary/[0.08]"
                  : "border-t border-text-primary/[0.06]"
              }
            >
              <td
                className={`py-2.5 pl-2 font-bold ${i === 0 ? "text-accent-primary" : "text-text-tertiary"}`}
              >
                {i + 1}
              </td>
              <td className="py-2.5 font-sans font-semibold text-text-primary">
                <span className="break-keep">{row.team}</span>
                {row.chickens > 0 && (
                  <span className="ml-2 whitespace-nowrap text-[11px] font-medium text-accent-gold">
                    치킨 {row.chickens}
                  </span>
                )}
              </td>
              <td className="hidden py-2.5 text-right text-text-secondary sm:table-cell">
                {row.placementPoints}
              </td>
              <td className="py-2.5 text-right text-text-secondary">
                {row.kills}
              </td>
              <td className="py-2.5 pr-2 text-right font-bold text-text-primary">
                {row.total}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <p className="mt-4 break-keep text-xs text-text-muted">
        기본 점수표(1위 {DEFAULT_PUBG_POINT_RULE.placementPoints[0]}점 · 킬당{" "}
        {DEFAULT_PUBG_POINT_RULE.killPoints}점)로 계산한 값입니다.
      </p>
    </div>
  );
}
