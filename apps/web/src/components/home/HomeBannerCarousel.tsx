"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  Bot,
  ChevronLeft,
  ChevronRight,
  Volume2,
} from "lucide-react";
import { useGamePrefix } from "@/hooks/useCurrentGame";
import { cn } from "@/lib/utils";

/**
 * 홈 배너 캐러셀 — DROP.ing 색(빨강→주황)과 배그 내전 내용으로 새로 짠 것.
 *
 * - 그림 파일을 쓰지 않는다. 그림은 전부 네모·선으로 직접 그린 화면 조각이다.
 * - 장마다 배치가 다르다(글 왼쪽 / 그림이 바닥을 가로지름 / 그림 왼쪽 / 가운데 정렬) —
 *   같은 틀이 네 번 되풀이되면 넘겨도 바뀐 느낌이 없다는 지적이 있었다.
 * - 장이 켜질 때 조각이 차례로 올라오고 숫자가 세어 올라간다. 마우스를 움직이면
 *   그림과 빛이 따라 움직이고, 올려 두면 자동 넘김이 멈춘다.
 * - 크기는 화면 폭이 아니라 배너 틀의 폭을 따른다(`bn:` = 틀이 좁을 때 = 폰).
 */

/** 한 장이 머무는 시간(ms) */
const SLIDE_MS = 6500;
/** 로고와 같은 빨강→주황 */
const BRAND = "linear-gradient(90deg,#EF4B5B 0%,#F7934C 100%)";
const BRAND_DOWN = "linear-gradient(180deg,#EF4B5B 0%,#F7934C 100%)";
const TEAM_COLORS = ["#E94D5F", "#4D9DE9", "#5FCB7A", "#E9B84D"];

/** 순서대로 나타나게 하는 지연 값 */
const delay = (ms: number) => ({ "--d": `${ms}ms` }) as React.CSSProperties;

/** 장이 켜지면 from 에서 to 까지 세어 올라가는 숫자 */
function useCountUp(active: boolean, from: number, to: number, wait = 500) {
  const [value, setValue] = useState(from);
  useEffect(() => {
    if (!active) return;
    let raf = 0;
    const startAt = performance.now() + wait;
    const tick = (now: number) => {
      const t = Math.min(1, Math.max(0, (now - startAt) / 900));
      // 끝으로 갈수록 느려진다
      setValue(Math.round(from + (to - from) * (1 - Math.pow(1 - t, 3))));
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      setValue(from);
    };
  }, [active, from, to, wait]);
  return value;
}

/* ─── 글 조각 ─── */

function Tag({ children }: { children: React.ReactNode }) {
  return (
    <span className="nx-bn-rise inline-flex w-fit items-center bg-white/[0.08] px-2 py-1 text-[11px] font-bold tracking-wide text-white/75 bn:text-[10px]">
      {children}
    </span>
  );
}

function Title({ a, b }: { a: string; b: string }) {
  return (
    <h2
      className="nx-bn-rise mt-3 break-keep text-[clamp(22px,3.5cqw,34px)] font-black leading-[1.16] tracking-[-0.03em] text-white bn:mt-2 bn:text-[21px]"
      style={delay(60)}
    >
      {a}
      <br />
      <span
        className="bg-clip-text text-transparent"
        style={{ backgroundImage: BRAND }}
      >
        {b}
      </span>
    </h2>
  );
}

function Body({ children }: { children: React.ReactNode }) {
  return (
    <p
      className="nx-bn-rise mt-2.5 break-keep text-[clamp(12px,1.55cqw,15px)] leading-snug text-white/60 bn:mt-1.5 bn:text-[12px]"
      style={delay(120)}
    >
      {children}
    </p>
  );
}

function Cta({ children }: { children: React.ReactNode }) {
  return (
    <span
      className="nx-bn-rise mt-4 inline-flex h-10 w-fit items-center gap-1.5 px-4 text-[13.5px] font-bold text-black bn:mt-3 bn:h-9 bn:px-3.5 bn:text-[12.5px]"
      style={{ background: BRAND, ...delay(180) }}
    >
      {children}
      <ArrowRight className="h-4 w-4 transition-transform group-hover/slide:translate-x-1" />
    </span>
  );
}

/** 그림 틀 — 안쪽 치수를 em 으로 잡아 틀 폭에 따라 통째로 커지고 작아진다.
 *  마우스 위치(--mx, --my)에 따라 살짝 밀린다. depth 가 클수록 많이 움직인다 */
function Art({
  children,
  className,
  depth = 1,
}: {
  children: React.ReactNode;
  className?: string;
  depth?: number;
}) {
  return (
    // 겉 틀은 자리만 잡고, 속 틀이 마우스에 밀린다 — 한 요소에 같이 두면
    // 밀림용 transform 이 자리 잡는 translate 를 덮어쓴다
    <div
      aria-hidden
      className={cn(
        "text-[clamp(9px,1.2cqw,13px)] bn:text-[2.75cqw]",
        className,
      )}
    >
      <div
        className="h-full w-full transition-transform duration-300 ease-out [display:inherit] [align-items:inherit] [flex-direction:inherit] [gap:inherit]"
        style={{
          transform: `translate(calc(var(--mx,0) * ${-10 * depth}px), calc(var(--my,0) * ${-7 * depth}px))`,
        }}
      >
        {children}
      </div>
    </div>
  );
}

/* ─── 1장: 점수 계산 — 글 왼쪽, 오른쪽에 킬내기 현황판(팀원별 · 판별 기록) ─── */

function ScoreSlide({ active }: { active: boolean }) {
  const gained = useCountUp(active, 0, 15, 1000);
  const total = useCountUp(active, 113, 128, 1300);
  // 팀원별 판마다의 킬 — 3번째 판이 방금 집계된 판
  const members = [
    { name: "낙하산", color: "#E94D5F", kills: [5, 6, 3] },
    { name: "파밍왕", color: "#F0A35B", kills: [3, 7, 2] },
    { name: "연막탄", color: "#B98AE8", kills: [4, 2, 1] },
    { name: "새벽반", color: "#5FCB7A", kills: [2, 4, 1] },
  ];
  const cols = "grid grid-cols-[minmax(0,1fr)_3.4em_3.4em_4.2em] items-center";
  return (
    <div className="flex h-full items-center gap-[4cqw] bn:flex-col-reverse bn:items-stretch bn:gap-3">
      <div className="flex min-w-0 flex-1 flex-col justify-center bn:flex-none">
        <Tag>킬내기 · 벽킬내기</Tag>
        <Title a="점수 계산은 맡기고" b="게임만 하세요" />
        <Body>판이 끝나면 킬과 치킨이 자동으로 집계돼요.</Body>
        <Cta>내전 찾기</Cta>
      </div>
      <Art className="w-[43%] flex-none bn:w-full bn:flex-1">
        <div className="w-full bg-[#1D1F2C] ring-1 ring-inset ring-white/10">
          {/* 팀 머리 — 팀 이름, 지금 점수, 목표까지 막대 */}
          <div className="bg-[#E94D5F]/[0.13] px-[1.1em] pb-[0.8em] pt-[0.9em]">
            <div className="flex items-center gap-[0.6em]">
              <span className="h-[0.8em] w-[0.8em] rounded-full bg-[#E94D5F]" />
              <span className="text-[1.25em] font-black text-white">1팀</span>
              <span
                className="px-[0.5em] py-[0.15em] text-[0.85em] font-black text-black"
                style={{ background: BRAND }}
              >
                방금 집계
              </span>
              <span className="ml-auto text-[1.9em] font-black leading-none tabular-nums text-white">
                {total}
              </span>
              <span className="text-[0.95em] font-bold text-white/45">
                / 150점
              </span>
            </div>
            <div className="mt-[0.6em] h-[0.5em] bg-white/[0.08]">
              <div
                className="nx-bn-fill h-full"
                style={{ width: "85%", background: BRAND, ...delay(1200) }}
              />
            </div>
          </div>
          {/* 팀원별 · 판별 킬 */}
          <div className="px-[1.1em] pb-[0.9em] pt-[0.6em]">
            <div
              className={cn(
                cols,
                "pb-[0.4em] text-[0.9em] font-bold text-white/40",
              )}
            >
              <span>팀원</span>
              <span className="text-center">1판</span>
              <span className="text-center">2판</span>
              <span className="text-center text-[#F7934C]">3판</span>
            </div>
            {members.map((m, i) => (
              <div
                key={m.name}
                className={cn(
                  cols,
                  "border-t border-white/[0.06] py-[0.42em]",
                  i > 1 && "bn:hidden",
                )}
              >
                <span className="flex min-w-0 items-center gap-[0.6em]">
                  <span
                    className="h-[1.5em] w-[1.5em] flex-none rounded-full"
                    style={{ background: m.color, opacity: 0.85 }}
                  />
                  <span className="truncate text-[1.05em] font-bold text-white/85">
                    {m.name}
                  </span>
                </span>
                <span className="text-center text-[1.05em] tabular-nums text-white/55">
                  {m.kills[0]}
                </span>
                <span className="text-center text-[1.05em] tabular-nums text-white/55">
                  {m.kills[1]}
                </span>
                <span
                  className="nx-bn-rise bg-[#F7934C]/[0.14] py-[0.15em] text-center text-[1.1em] font-black tabular-nums text-white"
                  style={delay(450 + i * 130)}
                >
                  {m.kills[2]}
                </span>
              </div>
            ))}
            {/* 판 점수 — 킬·치킨·데스를 합친 값 */}
            <div
              className={cn(
                cols,
                "border-t border-white/15 pt-[0.55em] text-[1.05em] font-bold",
              )}
            >
              <span className="flex items-center gap-[0.5em] text-white/55">
                판 점수
                <span className="bg-[#E9B84D]/20 px-[0.4em] text-[0.82em] font-black text-[#E9B84D]">
                  3판 치킨
                </span>
              </span>
              <span className="text-center tabular-nums text-white/55">
                +51
              </span>
              <span className="text-center tabular-nums text-white/55">
                +62
              </span>
              <span
                className="bg-clip-text text-center text-[1.3em] font-black tabular-nums text-transparent"
                style={{ backgroundImage: BRAND }}
              >
                +{gained}
              </span>
            </div>
          </div>
        </div>
      </Art>
    </div>
  );
}

/* ─── 2장: 티어표 — 글 왼쪽 위, 티어 탭과 카드 줄이 오른쪽·아래로 넘쳐 흐른다 ─── */

/** 그림 속 이름은 전부 지어낸 것이다 — 실제 유저 닉네임을 쓰지 않는다 */
/** 대기실 카드를 줄여 그린 것 — 등급 태그, 사진, 닉네임, 판·KDA·평딜 */
function MiniCard({
  tier,
  band,
  name,
  stats,
  wait,
}: {
  tier: string;
  band: string | null;
  name: string;
  stats: [string, string, string];
  wait: number;
}) {
  return (
    <div
      className={cn(
        "nx-bn-rise relative flex h-[13.2em] w-[9.4em] flex-none flex-col items-center overflow-hidden bg-[#232533] ring-1 ring-inset ring-white/[0.09] transition-transform duration-200 hover:-translate-y-[0.4em]",
      )}
      style={delay(wait)}
    >
      <span className="absolute left-[0.5em] top-[0.5em] flex items-center gap-[0.3em] bg-black/70 px-[0.4em] py-[0.15em] text-[0.82em] font-black text-[#F7934C]">
        {tier}
        {band && (
          <span className="bg-[#F7934C] px-[0.25em] text-[0.9em] leading-[1.25] text-black">
            {band}
          </span>
        )}
      </span>
      <span className="mt-[2.1em] h-[3.6em] w-[3.6em] rounded-full bg-white/[0.09] ring-1 ring-white/15" />
      <span className="mt-[0.6em] max-w-full truncate px-[0.5em] text-[1.05em] font-black text-white">
        {name}
      </span>
      <span className="mt-[0.15em] text-[0.8em] font-bold text-white/60">
        스팀
      </span>
      <span className="mx-[0.4em] mb-[0.4em] mt-auto grid w-[calc(100%-0.8em)] grid-cols-3 bg-black/45 py-[0.35em] text-center">
        {(["판", "KDA", "평딜"] as const).map((label, i) => (
          <span key={label}>
            <span className="block text-[0.9em] font-black leading-tight tabular-nums text-white">
              {stats[i]}
            </span>
            <span className="block text-[0.68em] leading-tight text-white/45">
              {label}
            </span>
          </span>
        ))}
      </span>
    </div>
  );
}

function TierSlide() {
  const tabs = ["5티어", "6티어", "7티어", "8티어", "9티어", "배린이"];
  return (
    <div className="relative h-full">
      <div className="relative z-10 flex h-full max-w-[44%] flex-col justify-center bn:h-auto bn:max-w-none">
        <Tag>티어표</Tag>
        <Title a="1티어부터 배린이까지" b="내 자리는 어디?" />
        <Body>내전 기록과 운영진 평가로 티어가 매겨져요.</Body>
        <Cta>티어표 보기</Cta>
      </div>
      {/* 티어표 화면 조각 — 탭 줄과 카드 줄. 오른쪽 끝 카드는 틀 밖으로 잘린다 */}
      <Art
        depth={0.8}
        className="absolute -right-[4.5cqw] top-1/2 w-[55%] -translate-y-1/2 bn:-right-4 bn:bottom-1 bn:left-0 bn:top-auto bn:w-auto bn:translate-y-0"
      >
        <div className="flex gap-[0.4em]">
          {tabs.map((t) => (
            <span
              key={t}
              className={cn(
                "px-[0.7em] py-[0.35em] text-[0.95em] font-black",
                t === "7티어" ? "text-black" : "bg-white/[0.07] text-white/55",
              )}
              style={t === "7티어" ? { background: BRAND } : undefined}
            >
              {t}
            </span>
          ))}
        </div>
        <div className="mt-[0.5em] flex gap-[0.4em] text-[0.9em] font-black">
          {["상", "중", "하"].map((b, i) => (
            <span
              key={b}
              className={cn(
                "px-[0.7em] py-[0.25em]",
                i === 0
                  ? "bg-white/20 text-white"
                  : "bg-white/[0.06] text-white/45",
              )}
            >
              {b}
            </span>
          ))}
        </div>
        <div className="mt-[0.8em] flex gap-[0.6em] bn:mt-[0.6em]">
          <MiniCard
            tier="7티어"
            band="상"
            name="파밍왕"
            stats={["31", "3.20", "340"]}
            wait={260}
          />
          <MiniCard
            tier="7티어"
            band="상"
            name="치킨각"
            stats={["18", "3.05", "318"]}
            wait={350}
          />
          <MiniCard
            tier="7티어"
            band="상"
            name="연막탄"
            stats={["24", "2.80", "296"]}
            wait={440}
          />
          <MiniCard
            tier="7티어"
            band="상"
            name="새벽반"
            stats={["20", "2.65", "274"]}
            wait={530}
          />
          <MiniCard
            tier="7티어"
            band="상"
            name="낙하산"
            stats={["15", "2.40", "251"]}
            wait={620}
          />
        </div>
      </Art>
    </div>
  );
}

/* ─── 3장: 방송 — 방송 화면이 왼쪽에 크게(실제 오버레이 점수판 구성), 글은 오른쪽 ─── */

function BroadcastSlide({ active }: { active: boolean }) {
  const first = useCountUp(active, 127, 128, 1700);
  // 실제 오버레이 표와 같은 칸: 순위 · 팀 · K · D · 이번 매치 · PTS
  const rows = [
    { name: "1팀", k: 41, d: 9, now: "+15", pts: first },
    { name: "2팀", k: 36, d: 12, now: "+8", pts: 104 },
    { name: "3팀", k: 30, d: 11, now: "+4", pts: 91 },
    { name: "4팀", k: 24, d: 15, now: "+2", pts: 67 },
  ];
  const cols =
    "grid grid-cols-[1.1em_minmax(0,1fr)_1.9em_1.9em_2.6em_2.7em] items-center gap-[0.35em]";
  const panel = "bg-[rgba(10,10,10,0.9)]";
  return (
    <div className="flex h-full items-center gap-[4cqw] bn:flex-col bn:items-stretch bn:gap-3">
      <Art className="w-[46%] flex-none bn:w-full bn:flex-1">
        <div className="relative aspect-video w-full overflow-hidden bg-[#0B0C12] ring-1 ring-inset ring-white/15 bn:aspect-auto bn:h-full">
          {/* 게임 화면 느낌 — 하늘과 땅 두 면, 가운데 조준점 */}
          <div className="absolute inset-0 bg-[linear-gradient(180deg,#2A3042_0%,#1E2230_58%,#151821_58%,#0F1117_100%)]" />
          <span className="absolute left-[62%] top-[58%] h-[1.6em] w-px -translate-x-1/2 -translate-y-1/2 bg-white/35" />
          <span className="absolute left-[62%] top-[58%] h-px w-[1.6em] -translate-x-1/2 -translate-y-1/2 bg-white/35" />

          {/* 왼쪽 점수판 — 위 줄(모드·남은 시간), 우리 팀 칸, 순위표 */}
          <div className="absolute left-[0.7em] top-[0.7em] flex w-[16.5em] flex-col gap-[0.4em] bn:w-[15.5em]">
            <div className={cn(panel, "flex h-[2.1em] items-center")}>
              <span
                className="flex h-full items-center px-[0.7em] text-[0.9em] font-black text-black"
                style={{ background: BRAND }}
              >
                벽킬내기
              </span>
              <span className="px-[0.6em] text-[1.2em] font-black tabular-nums text-white">
                42:10
              </span>
              <span className="text-[0.8em] font-bold text-white/55">남음</span>
              <span className="ml-auto pr-[0.7em] text-[0.8em] font-bold text-white/55">
                3 / 5 매치
              </span>
            </div>
            <div
              className={cn(
                panel,
                "px-[0.7em] pb-[0.6em] pt-[0.45em] bn:hidden",
              )}
            >
              <div className="flex items-baseline justify-between text-[0.78em] font-extrabold text-white/55">
                <span>우리 팀 · 1팀</span>
                <span className="text-[#F7934C]">목표까지 22</span>
              </div>
              <div className="mt-[0.1em] flex items-baseline gap-[0.4em]">
                <b className="text-[1.9em] font-black leading-none tabular-nums text-white">
                  {first}
                </b>
                <span className="text-[0.9em] font-bold text-white/50">
                  / 150
                </span>
              </div>
              <div className="mt-[0.4em] h-[0.4em] bg-white/10">
                <div
                  className="nx-bn-fill h-full"
                  style={{ width: "85%", background: BRAND, ...delay(700) }}
                />
              </div>
            </div>
            <div className={panel}>
              <div
                className={cn(
                  cols,
                  "border-b border-white/[0.08] px-[0.6em] py-[0.35em] text-[0.72em] font-extrabold text-white/45",
                )}
              >
                <span>#</span>
                <span>팀</span>
                <span className="text-right">K</span>
                <span className="text-right">D</span>
                <span className="text-right">이번</span>
                <span className="text-right">PTS</span>
              </div>
              {rows.map((r, i) => (
                <div
                  key={r.name}
                  className={cn(
                    cols,
                    "nx-bn-rise border-t border-white/[0.06] px-[0.6em] py-[0.32em] text-[0.95em] first-of-type:border-t-0",
                  )}
                  style={delay(350 + i * 110)}
                >
                  <span className="font-black text-white/50">{i + 1}</span>
                  <span className="flex min-w-0 items-center gap-[0.45em] font-extrabold text-white">
                    <span
                      className="h-[0.75em] w-[0.75em] flex-none"
                      style={{ background: TEAM_COLORS[i] }}
                    />
                    {r.name}
                  </span>
                  <span className="text-right tabular-nums text-white/75">
                    {r.k}
                  </span>
                  <span className="text-right tabular-nums text-white/75">
                    {r.d}
                  </span>
                  <span className="text-right">
                    <span
                      className={cn(
                        "px-[0.25em] text-[0.82em] font-black tabular-nums",
                        i === 0
                          ? "nx-bn-pop-once bg-[#F7934C] text-black"
                          : "bg-white/10 text-white/70",
                      )}
                    >
                      {r.now}
                    </span>
                  </span>
                  <span className="text-right text-[1.12em] font-black tabular-nums text-white">
                    {r.pts}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* 방송 중 표시와 캠 자리 */}
          <span className="absolute right-[0.8em] top-[0.8em] flex items-center gap-[0.4em] bg-black/60 px-[0.6em] py-[0.3em] text-[0.85em] font-black text-white">
            <span className="h-[0.6em] w-[0.6em] animate-pulse rounded-full bg-[#EF4B5B]" />
            LIVE
          </span>
          <div className="absolute bottom-[0.8em] right-[0.8em] flex h-[5.2em] w-[8em] items-end bg-white/[0.06] p-[0.4em] ring-1 ring-inset ring-white/15 bn:h-[4.2em] bn:w-[6.4em]">
            <span className="text-[0.75em] font-bold text-white/40">캠</span>
          </div>
        </div>
      </Art>
      <div className="flex min-w-0 flex-1 flex-col justify-center bn:flex-none">
        <Tag>방송</Tag>
        <Title a="방송 화면에" b="점수판을 그대로" />
        <Body>오버레이 주소 하나만 넣으면 방송에 점수가 떠요.</Body>
        <Cta>오버레이 등록하기</Cta>
      </div>
    </div>
  );
}

/* ─── 4장: 디스코드 봇 — 글은 가운데, 왼쪽에 봇이 만든 음성 채널, 오른쪽에 봇이 한 일 ─── */

function VoiceChannel({
  name,
  color,
  members,
  speaking,
  wait,
}: {
  name: string;
  color: string;
  members: string[];
  speaking: number;
  wait: number;
}) {
  return (
    <div
      className="nx-bn-rise bg-[#1D1F2C] p-[0.8em] ring-1 ring-inset ring-white/10"
      style={delay(wait)}
    >
      <div className="flex items-center gap-[0.5em] text-[1.02em] font-bold text-white/70">
        <Volume2 className="h-[1.2em] w-[1.2em] text-white/45" />
        {name}
        <span className="ml-auto text-[0.88em] tabular-nums text-white/40">
          {members.length}/4
        </span>
      </div>
      {/* 채널에 들어온 사람 — 말하는 사람은 둘레가 초록으로 번진다 */}
      <div className="mt-[0.5em] space-y-[0.4em] pl-[0.5em]">
        {members.map((m, i) => (
          <div
            key={m}
            className={cn(
              "flex items-center gap-[0.6em]",
              i > 1 && "bn:hidden",
            )}
          >
            <span
              className={cn(
                "h-[1.5em] w-[1.5em] flex-none rounded-full",
                i === speaking && "nx-bn-speak",
              )}
              style={{ background: color, opacity: 0.9 }}
            />
            <span
              className={cn(
                "truncate text-[0.98em] font-bold",
                i === speaking ? "text-white" : "text-white/60",
              )}
            >
              {m}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

function DiscordSlide() {
  return (
    <div className="relative flex h-full items-center justify-center bn:flex-col bn:justify-center bn:gap-5">
      {/* 왼쪽: 음성 채널 둘 — 폰에서는 위쪽에 한 줄로 */}
      <Art
        depth={1.3}
        className="absolute left-0 top-1/2 flex w-[23%] -translate-y-1/2 flex-col gap-[0.8em] [align-items:stretch] bn:static bn:w-full bn:translate-y-0 bn:flex-row [&>div>*]:bn:flex-1"
      >
        <span className="nx-bn-rise truncate text-[0.9em] font-bold text-white/40 bn:hidden">
          『토요일 스쿼드 내전』
        </span>
        <VoiceChannel
          name="1팀"
          color={TEAM_COLORS[0]}
          members={["낙하산", "파밍왕", "연막탄"]}
          speaking={1}
          wait={250}
        />
        <VoiceChannel
          name="2팀"
          color={TEAM_COLORS[1]}
          members={["치킨각", "새벽반"]}
          speaking={0}
          wait={380}
        />
      </Art>
      <div className="relative z-10 flex flex-col items-center text-center">
        <Tag>Discord 봇</Tag>
        <Title a="내 디스코드 서버에" b="봇 하나면 끝" />
        <Body>음성 채널을 만들고, 팀이 정해지면 각 팀 채널로 옮겨 줘요.</Body>
        <Cta>봇 추가하러 가기</Cta>
      </div>
      {/* 오른쪽: 봇이 한 일 — 폰에서는 뺀다(자리가 없다) */}
      <Art
        depth={0.7}
        className="absolute right-0 top-1/2 flex w-[24%] -translate-y-1/2 flex-col gap-[0.8em] [align-items:stretch] bn:hidden"
      >
        {[
          {
            title: "음성 채널 3개를 만들었어요",
            sub: "대기실 · 1팀 · 2팀",
            wait: 520,
          },
          { title: "팀 채널로 옮겼어요", sub: "1팀 3명 · 2팀 2명", wait: 680 },
        ].map((n) => (
          <div
            key={n.title}
            className="nx-bn-rise flex items-start gap-[0.7em] bg-[#1D1F2C] p-[0.9em] ring-1 ring-inset ring-white/10"
            style={delay(n.wait)}
          >
            <span
              className="flex h-[2.2em] w-[2.2em] flex-none items-center justify-center text-black"
              style={{ background: BRAND }}
            >
              <Bot className="h-[1.3em] w-[1.3em]" />
            </span>
            <span className="min-w-0">
              <span className="block truncate text-[1.05em] font-bold text-white/90">
                {n.title}
              </span>
              <span className="block truncate text-[0.95em] text-white/50">
                {n.sub}
              </span>
            </span>
          </div>
        ))}
      </Art>
    </div>
  );
}

export function HomeBannerCarousel({ className }: { className?: string }) {
  const gamePrefix = useGamePrefix();
  const slides = [
    {
      key: "score",
      label: "킬내기 · 벽킬내기",
      href: `${gamePrefix}/tournaments`,
      external: false,
      render: (active: boolean) => <ScoreSlide active={active} />,
    },
    {
      key: "tier",
      label: "티어표",
      href: `${gamePrefix}/ranking?tab=tier`,
      external: false,
      render: () => <TierSlide />,
    },
    {
      key: "broadcast",
      label: "방송",
      href: "/streaming",
      external: false,
      render: (active: boolean) => <BroadcastSlide active={active} />,
    },
    {
      key: "discord",
      label: "Discord 봇",
      href: "/settings?tab=accounts",
      external: false,
      render: () => <DiscordSlide />,
    },
  ];
  const total = slides.length;

  const [current, setCurrent] = useState(0);
  const [paused, setPaused] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const touchStartX = useRef(0);

  // 자동 넘김 — 마우스를 올리면 그 자리에서 멈추고, 떼면 남은 시간만큼만 더 기다린다.
  // (예전에는 올렸다 떼면 처음부터 다시 셌다)
  const remainingRef = useRef(SLIDE_MS);
  const timedSlideRef = useRef(-1);
  useEffect(() => {
    // 장이 바뀌었으면 남은 시간을 처음으로 되돌린다
    if (timedSlideRef.current !== current) {
      timedSlideRef.current = current;
      remainingRef.current = SLIDE_MS;
    }
    if (paused) return;
    const startedAt = performance.now();
    const timer = setTimeout(
      () => setCurrent((c) => (c + 1) % total),
      remainingRef.current,
    );
    return () => {
      clearTimeout(timer);
      // 멈춘 순간까지 흐른 만큼 남은 시간에서 뺀다
      remainingRef.current = Math.max(
        0,
        remainingRef.current - (performance.now() - startedAt),
      );
    };
  }, [current, paused, total]);

  const go = useCallback(
    (step: number) => setCurrent((c) => (c + step + total) % total),
    [total],
  );

  // 마우스 위치를 -1~1 로 넘긴다 — 그림이 반대쪽으로 살짝 밀리고 빛이 따라온다.
  // 값은 CSS 변수로만 넣어 다시 그리지 않는다
  const handleMove = (e: React.MouseEvent) => {
    const box = boxRef.current;
    if (!box) return;
    const r = box.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width;
    const y = (e.clientY - r.top) / r.height;
    box.style.setProperty("--mx", String(x * 2 - 1));
    box.style.setProperty("--my", String(y * 2 - 1));
    box.style.setProperty("--gx", `${x * 100}%`);
    box.style.setProperty("--gy", `${y * 100}%`);
  };
  const handleLeave = () => {
    setPaused(false);
    const box = boxRef.current;
    if (!box) return;
    box.style.setProperty("--mx", "0");
    box.style.setProperty("--my", "0");
    box.style.setProperty("--gx", "85%");
    box.style.setProperty("--gy", "100%");
  };

  return (
    <div
      ref={boxRef}
      className={cn(
        "m-keep-border relative w-full overflow-hidden border border-white/[0.07] bg-[#14151F] [container-type:inline-size]",
        className ?? "aspect-[3/2]",
      )}
      onMouseEnter={() => setPaused(true)}
      onMouseMove={handleMove}
      onMouseLeave={handleLeave}
      onTouchStart={(e) => {
        touchStartX.current = e.touches[0].clientX;
      }}
      onTouchEnd={(e) => {
        const diff = touchStartX.current - e.changedTouches[0].clientX;
        if (Math.abs(diff) >= 50) go(diff > 0 ? 1 : -1);
      }}
    >
      {/* 바탕 빛 — 마우스를 따라온다. 마우스가 없으면 오른쪽 아래에 머문다 */}
      <div
        aria-hidden
        className="absolute inset-0"
        style={{
          background:
            "radial-gradient(52cqw 34cqw at var(--gx,85%) var(--gy,100%), rgba(247,147,76,.2) 0%, rgba(239,75,91,.08) 42%, transparent 72%)",
        }}
      />

      {slides.map((s, i) => {
        const active = i === current;
        const cls = cn(
          "group/slide absolute inset-0 block px-[4.5cqw] pb-[46px] pt-[3cqw] transition-opacity duration-500 ease-out bn:px-4 bn:pb-10 bn:pt-4",
          active ? "opacity-100" : "pointer-events-none opacity-0",
        );
        // 켜질 때마다 새로 그려야 등장 움직임이 다시 돈다 — 켜진 장만 내용을 그린다
        const inner = active ? s.render(true) : null;
        return s.external ? (
          <a
            key={s.key}
            href={s.href}
            target="_blank"
            rel="noopener noreferrer"
            aria-hidden={!active}
            tabIndex={active ? 0 : -1}
            className={cls}
          >
            {inner}
          </a>
        ) : (
          <Link
            key={s.key}
            href={s.href}
            aria-hidden={!active}
            tabIndex={active ? 0 : -1}
            className={cls}
          >
            {inner}
          </Link>
        );
      })}

      {/* 아래 줄 — 장마다 한 칸, 지금 장은 머무는 동안 차오른다 */}
      <div className="absolute inset-x-[4.5cqw] bottom-3 z-10 flex items-center gap-2 bn:inset-x-4 bn:bottom-2.5">
        <div className="flex flex-1 gap-1.5">
          {slides.map((s, i) => (
            <button
              key={s.key}
              type="button"
              onClick={() => setCurrent(i)}
              aria-label={`${i + 1}번째 배너: ${s.label}`}
              aria-current={i === current ? "true" : undefined}
              className="group/dot flex h-5 flex-1 items-center"
            >
              <span className="relative block h-[3px] w-full overflow-hidden bg-white/15 group-hover/dot:bg-white/30">
                {i === current && (
                  <span
                    // 장이 바뀔 때만 새로 시작한다 — 멈춤은 움직임을 그 자리에 세워 둘 뿐이다
                    key={current}
                    className="absolute inset-y-0 left-0 w-full origin-left"
                    style={{
                      background: BRAND,
                      animation: `nx-banner-fill ${SLIDE_MS}ms linear forwards`,
                      animationPlayState: paused ? "paused" : "running",
                    }}
                  />
                )}
              </span>
            </button>
          ))}
        </div>
        <span className="flex-none text-[11px] font-bold tabular-nums text-white/45 bn:hidden">
          {current + 1} / {total}
        </span>
        <div className="flex flex-none gap-1 bn:hidden">
          <button
            type="button"
            onClick={() => go(-1)}
            aria-label="이전 배너"
            className="flex h-6 w-6 items-center justify-center bg-white/[0.07] text-white/60 hover:bg-white/15 hover:text-white"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => go(1)}
            aria-label="다음 배너"
            className="flex h-6 w-6 items-center justify-center bg-white/[0.07] text-white/60 hover:bg-white/15 hover:text-white"
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}
