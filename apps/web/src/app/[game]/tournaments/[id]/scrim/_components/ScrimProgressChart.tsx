"use client";

import { useEffect, useMemo, useState, type PointerEvent } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui";
import type { ScrimLeaderboardRow } from "@nexus/types";

/**
 * 라운드별 누적 점수 추이.
 *
 * 누적 리더보드 표는 "지금 몇 점인가"를 답하지만 "어떻게 여기까지 왔는가"는
 * 못 보여준다. 3라운드에서 뒤집혔는지, 한 판을 말아먹고 못 따라잡은 건지가
 * 대회에서 가장 재미있는 지점인데 표에는 숫자만 남는다.
 *
 * 표가 정본이고 이 그림은 흐름을 읽는 용도다 — 정확한 값은 바로 아래 표와
 * 툴팁에 있다.
 */

/**
 * 팀 색.
 *
 * dataviz 스킬의 검증된 카테고리 팔레트(다크 단계)이고, 이 화면의 표면
 * (`bg-bg-secondary`)에 대고 실제로 돌려서 통과시킨 값이다 —
 * 배그 테마 #141414 기준 명도대·채도·CVD 분리·대비 전부 PASS.
 * (`/pubg/*` 는 `.game-pubg` 가 라이트·다크 무관하게 토큰을 덮어 표면이
 * 하나다. 롤 다크 #1a1a1a 도 사실상 같은 자리라 한 벌로 충분하다.)
 * 표면색을 바꾸면 이 검증부터 다시 돌려야 한다.
 *
 * **순서를 섞거나 색을 더 만들지 않는다.** 인접 쌍 기준으로 검증한
 * 배열이라 순서가 곧 안전성이다.
 */
export const SERIES_COLORS = [
  "#3987e5",
  "#d95926",
  "#199e70",
  "#c98500",
  "#d55181",
  "#008300",
  "#9085e9",
  "#e66767",
] as const;

/** 색을 줄 수 있는 팀 수. 넘으면 나머지는 배경 선으로 접는다. */
const MAX_COLORED = SERIES_COLORS.length;

/** 표면색 — 겹치는 마커에 두르는 링. 카드 배경과 같아야 파여 보인다. */
const SURFACE = "rgb(var(--color-bg-secondary))";

type Round = { id: string; roundNumber: number; status: string };

type Series = {
  key: string;
  name: string;
  /** 0라운드(0점)부터 시작하는 누적 점수 */
  cumulative: number[];
  color: string | null;
};

/**
 * 넓은 화면 기준 그림 크기(viewBox 단위). 넓은 화면에서는 이 그림을 늘려 쓴다.
 * 폰은 늘리면 글자가 5px 로 줄고, 최소 폭을 주면 오른쪽이 잘려 끝점(최종 점수)이
 * 안 보였다. 그래서 폰은 실제 폭 그대로 그리고 오른쪽 라벨 자리를 줄인다.
 */
const WIDE = {
  width: 720,
  height: 320,
  pad: { top: 16, right: 170, bottom: 30, left: 40 },
  labelChars: 11,
};
/** 이 폭보다 좁으면 폰 배치로 그린다. */
const COMPACT_BELOW = 640;
/** 끝점 라벨끼리 최소 이만큼 떨어뜨린다(viewBox 단위). 값이 비슷하면 겹쳐 읽을 수 없었다. */
const LABEL_GAP = 15;

/**
 * 끝점 라벨에 들어갈 팀 이름 길이.
 *
 * 팀 이름이 `{유저명} 팀` 이라 길이를 예측할 수 없다. 그대로 두면 긴 이름이
 * 그림 밖으로 흘러 잘린다 — 잘린 글자는 없는 것보다 나쁘다. 정확한 이름은
 * 범례와 아래 표에 그대로 있으므로 여기서는 줄여도 잃는 게 없다.
 */

/**
 * 팀 이름은 거의 다 `{유저명} 팀` 이라 끝의 " 팀"은 정보가 없다. 떼고 남은
 * 자리를 유저명에 쓴다 — "testb…" 처럼 잘려 누구인지 모르던 문제.
 */
const shortName = (name: string, maxChars: number) => {
  const base = name.replace(/\s*팀$/, "") || name;
  return base.length > maxChars ? `${base.slice(0, maxChars - 1)}…` : base;
};

/**
 * 끝점 라벨 세로 위치를 겹치지 않게 민다.
 * 값 순서대로 위에서부터 쌓고, 바로 위 라벨과 LABEL_GAP 보다 가까우면 아래로 내린다.
 * 바닥을 넘으면 전체를 위로 끌어올린다.
 */
function spreadLabels(
  items: { key: string; y: number }[],
  top: number,
  bottom: number,
): Map<string, number> {
  const sorted = [...items].sort((a, b) => a.y - b.y);
  const placed = sorted.map((item) => item.y);
  for (let i = 1; i < placed.length; i++) {
    placed[i] = Math.max(placed[i], placed[i - 1] + LABEL_GAP);
  }
  const overflow = placed.length ? placed[placed.length - 1] - bottom : 0;
  if (overflow > 0) {
    for (let i = 0; i < placed.length; i++) {
      placed[i] = Math.max(top, placed[i] - overflow);
    }
  }
  return new Map(sorted.map((item, i) => [item.key, placed[i]]));
}

/** 축 눈금을 깔끔한 수로 올린다. 1·2·5 계열만 쓴다. */
function niceCeil(value: number): number {
  if (value <= 0) return 1;
  const exp = Math.floor(Math.log10(value));
  const base = Math.pow(10, exp);
  for (const step of [1, 2, 2.5, 5, 10]) {
    if (value <= base * step) return base * step;
  }
  return base * 10;
}

export function ScrimProgressChart({
  rounds,
  leaderboard,
}: {
  rounds: Round[];
  leaderboard: ScrimLeaderboardRow[];
}) {
  // 마우스가 가리키는 라운드. null 이면 안 가리키는 중.
  const [hover, setHover] = useState<number | null>(null);
  // 그림이 들어갈 실제 폭. 폰 배치를 고르는 데만 쓴다. 0 이면 아직 모름 → 넓은 배치.
  // 콜백 ref 로 받는다. 첫 판 전에는 그림이 없다가(null 반환) 나중에 생기므로
  // 한 번만 도는 useRef+effect 로는 새로 생긴 상자를 놓친다.
  const [boxEl, setBoxEl] = useState<HTMLDivElement | null>(null);
  const [boxWidth, setBoxWidth] = useState(0);
  useEffect(() => {
    const el = boxEl;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) =>
      setBoxWidth(Math.round(entry.contentRect.width)),
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [boxEl]);

  const { series, labels, minY, maxY, tickStep, hiddenCount } = useMemo(() => {
    // 결과가 들어간 라운드만 그린다. 예정만 잡힌 라운드까지 그리면 모든 선이
    // 오른쪽에서 평평해져 "다 같이 멈췄다"로 읽힌다.
    const done = rounds
      .map((round, index) => ({ round, index }))
      .filter(({ round }) => round.status === "COMPLETED");

    // 색은 팀 정체성을 따라간다 — 순위가 바뀌어도 같은 팀은 같은 색이다.
    // 팀 수가 팔레트를 넘으면 색을 만들어내지 않고 접는다(스킬 규칙).
    const stableOrder = [...leaderboard]
      .map((row) => row.teamId ?? row.teamName)
      .sort();
    const overflow = leaderboard.length > MAX_COLORED;

    const built: Series[] = leaderboard.map((row, rank) => {
      let acc = 0;
      const cumulative = [0];
      for (const { index } of done) {
        acc += row.roundPoints[index] ?? 0;
        cumulative.push(acc);
      }
      // 팀이 팔레트보다 많으면 상위 8팀만 색을 갖는다. 그 경우에만 순위를
      // 쓰는데, 25팀을 다 칠하면 어느 선이 누구인지 아무도 못 읽는다.
      const slot = overflow
        ? rank
        : stableOrder.indexOf(row.teamId ?? row.teamName);
      return {
        key: row.teamId ?? row.teamName,
        name: row.teamName,
        cumulative,
        color: slot < MAX_COLORED ? SERIES_COLORS[slot] : null,
      };
    });

    // 축 범위는 마지막 값이 아니라 모든 지점으로 잡는다. 킬내기는 사망이 감점이라
    // 누적 점수가 중간에 올랐다 내려가고 음수로도 간다 — 마지막 값만 보면 선이
    // 그림 밖으로 잘렸다. 눈금은 1·2·5 계열 간격으로 0을 지나게 맞춘다.
    const all = built.flatMap((s) => s.cumulative);
    const high = Math.max(1, ...all);
    const low = Math.min(0, ...all);
    const step = niceCeil((high - low) / 4);
    return {
      series: built,
      labels: ["시작", ...done.map(({ round }) => `${round.roundNumber}R`)],
      minY: Math.floor(low / step) * step,
      maxY: Math.ceil(high / step) * step,
      tickStep: step,
      hiddenCount: built.filter((s) => !s.color).length,
    };
  }, [rounds, leaderboard]);

  // 점 하나로는 추이가 아니다. 첫 판이 끝나기 전에는 표만 보여준다.
  if (labels.length < 3) return null;

  const compact = boxWidth > 0 && boxWidth < COMPACT_BELOW;
  // 폰: 실제 픽셀 폭으로 그려 글자 크기가 그대로 보이게 한다.
  const W = compact ? boxWidth : WIDE.width;
  const H = compact ? 260 : WIDE.height;
  const PAD = compact ? { top: 12, right: 92, bottom: 28, left: 32 } : WIDE.pad;
  const labelChars = compact ? 5 : WIDE.labelChars;

  const steps = labels.length - 1;

  const x = (i: number) => PAD.left + (i / steps) * (W - PAD.left - PAD.right);
  const y = (v: number) =>
    H - PAD.bottom - ((v - minY) / (maxY - minY)) * (H - PAD.top - PAD.bottom);

  // 포인터 위치에서 가장 가까운 라운드를 잡는다.
  const pick = (event: PointerEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    // 화면 좌표를 viewBox 좌표로 되돌린 뒤 가장 가까운 라운드를 잡는다.
    const vx = ((event.clientX - box.left) / box.width) * W;
    const ratio = (vx - PAD.left) / (W - PAD.left - PAD.right);
    setHover(Math.max(0, Math.min(steps, Math.round(ratio * steps))));
  };

  const ticks: number[] = [];
  for (let tick = minY; tick <= maxY + tickStep / 2; tick += tickStep) {
    // 부동소수 오차로 0.30000000000000004 같은 눈금이 찍히지 않게 정리
    ticks.push(Math.round(tick * 100) / 100);
  }
  // 끝점 라벨은 상위 4팀만. 전부 붙이면 오른쪽에서 글자가 엉킨다.
  const labelled = new Set(
    series
      .filter((s) => s.color)
      .slice(0, 4)
      .map((s) => s.key),
  );
  const labelY = spreadLabels(
    series
      .filter((s) => labelled.has(s.key))
      .map((s) => ({ key: s.key, y: y(s.cumulative[steps]) })),
    PAD.top + 4,
    H - PAD.bottom,
  );
  // 가리키는 라운드의 판독표. 그 라운드까지 누적 점수 높은 순, 그 판에서 얻은 점수도 함께.
  const readout =
    hover !== null
      ? series
          .filter((s) => s.color)
          .map((s) => ({
            ...s,
            value: s.cumulative[hover],
            gained:
              hover > 0 ? s.cumulative[hover] - s.cumulative[hover - 1] : null,
          }))
          .sort((a, b) => b.value - a.value)
      : [];
  // 판독표가 crosshair 를 가리지 않게 오른쪽 절반에서는 왼쪽으로 띄운다.
  const readoutLeftPct = hover !== null ? (x(hover) / W) * 100 : 0;

  return (
    <Card>
      <CardHeader>
        <CardTitle>라운드별 누적 점수</CardTitle>
      </CardHeader>
      <CardContent>
        <div ref={setBoxEl} className="relative">
          <svg
            viewBox={`0 0 ${W} ${H}`}
            className="h-auto w-full touch-pan-y"
            role="img"
            aria-label={`라운드별 누적 점수 추이. ${series.length}팀, ${steps}라운드. 정확한 값은 아래 누적 리더보드 표에 있습니다.`}
            onPointerLeave={() => setHover(null)}
            onPointerMove={pick}
            // 폰은 지나가기가 없으니 누르는 순간에도 판독한다. 세로 스크롤은 막지 않는다(touch-pan-y).
            onPointerDown={pick}
          >
            {/* 격자는 뒤로 물러나 있어야 한다 — 1px 실선, 표면 한 단계 위 */}
            {ticks.map((tick) => (
              <g key={tick}>
                <line
                  x1={PAD.left}
                  x2={W - PAD.right}
                  y1={y(tick)}
                  y2={y(tick)}
                  // 0점 선은 진하게 — 킬내기는 음수로 내려가서 "어디부터 마이너스인지"가 핵심이다.
                  stroke={
                    tick === 0 && minY < 0
                      ? "rgb(var(--color-text-muted))"
                      : "rgb(var(--color-bg-tertiary))"
                  }
                  strokeWidth={1}
                  strokeDasharray={tick === 0 && minY < 0 ? "4 3" : undefined}
                />
                <text
                  x={PAD.left - 8}
                  y={y(tick) + 4}
                  textAnchor="end"
                  className="fill-text-muted"
                  fontSize={12}
                >
                  {tick}
                </text>
              </g>
            ))}

            {labels.map((label, i) => (
              <text
                key={label + i}
                x={x(i)}
                y={H - 8}
                textAnchor="middle"
                className={
                  i === hover ? "fill-text-primary" : "fill-text-muted"
                }
                fontSize={12}
              >
                {label}
              </text>
            ))}

            {/* 가리키는 라운드를 세로선으로 집는다. 2px 선을 정조준할 필요가 없게 */}
            {hover !== null && (
              <line
                x1={x(hover)}
                x2={x(hover)}
                y1={PAD.top}
                y2={H - PAD.bottom}
                stroke="rgb(var(--color-text-muted))"
                strokeWidth={1}
              />
            )}

            {/* 색이 없는 팀부터 깔아 상위 팀 선이 위로 오게 한다 */}
            {[...series]
              .sort((a, b) => Number(!!a.color) - Number(!!b.color))
              .map((s) => (
                <polyline
                  key={s.key}
                  points={s.cumulative
                    .map((v, i) => `${x(i)},${y(v)}`)
                    .join(" ")}
                  fill="none"
                  stroke={s.color ?? "rgb(var(--color-bg-elevated))"}
                  strokeWidth={2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              ))}

            {series.map((s) => {
              const last = s.cumulative.length - 1;
              if (!s.color) return null;
              const ly = labelY.get(s.key);
              return (
                <g key={s.key}>
                  {/* 라운드마다 점을 찍어 "몇 판째 값인지"를 선 위에서 바로 읽게 한다.
                      시작점(0)은 모두 같은 자리라 생략. 링은 선이 겹쳐도 점을 살린다. */}
                  {s.cumulative.map((v, i) =>
                    i === 0 ? null : (
                      <circle
                        key={i}
                        cx={x(i)}
                        cy={y(v)}
                        r={i === hover || i === last ? 5 : 3.5}
                        fill={s.color as string}
                        stroke={SURFACE}
                        strokeWidth={2}
                      />
                    ),
                  )}
                  {ly !== undefined && (
                    <>
                      {/* 라벨을 밀어낸 경우 점과 이어주는 짧은 선 */}
                      {Math.abs(ly - y(s.cumulative[last])) > 2 && (
                        <line
                          x1={x(last) + 6}
                          y1={y(s.cumulative[last])}
                          x2={x(last) + 12}
                          y2={ly}
                          stroke={s.color as string}
                          strokeWidth={1}
                        />
                      )}
                      <text
                        x={x(last) + 14}
                        y={ly + 4}
                        className="fill-text-secondary"
                        fontSize={12}
                      >
                        {shortName(s.name, labelChars)}
                        <tspan className="fill-text-primary" fontWeight={700}>
                          {" "}
                          {s.cumulative[last]}
                        </tspan>
                      </text>
                    </>
                  )}
                </g>
              );
            })}
          </svg>
          {/* 가리키는 라운드 판독표 — 누적 점수 순, 그 판 득점 함께 */}
          {hover !== null && hover > 0 && (
            <div
              className="pointer-events-none absolute top-2 z-10 min-w-[180px] rounded-lg border border-bg-tertiary bg-bg-elevated/95 px-3 py-2 text-xs shadow-lg"
              style={
                readoutLeftPct > 55
                  ? { right: `${100 - readoutLeftPct + 2}%` }
                  : { left: `${readoutLeftPct + 2}%` }
              }
            >
              <p className="mb-1.5 font-bold text-text-primary">
                {labels[hover]} 종료 · 누적
              </p>
              <ul className="space-y-1">
                {readout.map((r) => (
                  <li key={r.key} className="flex items-center gap-2">
                    <span
                      aria-hidden
                      className="inline-block h-2 w-2 shrink-0 rounded-full"
                      style={{ background: r.color as string }}
                    />
                    <span className="min-w-0 flex-1 truncate text-text-secondary">
                      {r.name}
                    </span>
                    <span className="font-bold tabular-nums text-text-primary">
                      {r.value}
                    </span>
                    {r.gained !== null && (
                      <span className="w-9 text-right tabular-nums text-text-tertiary">
                        {r.gained > 0 ? `+${r.gained}` : r.gained}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        {/* 색만으로 팀을 가리지 않는다 — 범례가 정체성의 기본 통로다.
            가리키는 동안에는 범례가 그 라운드의 값 판독기를 겸한다. */}
        <p className="mt-3 text-xs text-text-tertiary">
          {hover !== null && hover > 0
            ? `${labels[hover]} 종료 시점 누적 점수 (오른쪽 숫자는 그 판 득점)`
            : "그래프 위를 지나가거나 눌러 보면 그 라운드까지의 누적 점수가 나옵니다."}
        </p>
        <ul className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1.5 text-xs">
          {series
            .filter((s) => s.color)
            .map((s) => (
              <li
                key={s.key}
                className="flex items-center gap-1.5 text-text-secondary"
              >
                <span
                  aria-hidden
                  className="inline-block h-0.5 w-4 rounded-full"
                  style={{ background: s.color as string }}
                />
                {s.name}
                {hover !== null && (
                  <span className="font-semibold text-text-primary">
                    {s.cumulative[hover]}
                  </span>
                )}
              </li>
            ))}
          {hiddenCount > 0 && (
            <li className="flex items-center gap-1.5 text-text-muted">
              <span
                aria-hidden
                className="inline-block h-0.5 w-4 rounded-full bg-bg-elevated"
              />
              그 외 {hiddenCount}팀
            </li>
          )}
        </ul>
      </CardContent>
    </Card>
  );
}
