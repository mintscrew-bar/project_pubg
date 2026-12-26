import type { PubgAbility } from "@nexus/types";

/**
 * 6각형 능력치 — 평균 킬·평균 딜·생존·운영·소통·팀 기여.
 *
 * 길이(`ratio`)는 서버가 그 사람의 가장 높은 항목에 맞춰 잡아 준 값이라, 사람끼리
 * 크기를 비교하는 그림이 아니라 "어디가 강한지"를 보는 그림이다. 실력의 크기는 편성 등급이 말한다.
 * 숫자(`value`)는 운영자(관리자·부운영자)에게만 온다. 운영·소통은 운영자가 넣기 전에는 「평가 없음」.
 */
export function PubgAbilityHexagon({
  abilities,
}: {
  abilities: PubgAbility[];
}) {
  const size = 240;
  const center = size / 2;
  const radius = 70;
  const point = (index: number, ratio: number) => {
    const angle = (Math.PI * 2 * index) / abilities.length - Math.PI / 2;
    return [
      center + Math.cos(angle) * radius * ratio,
      center + Math.sin(angle) * radius * ratio,
    ] as const;
  };
  const ring = (ratio: number) =>
    abilities.map((_, index) => point(index, ratio).join(",")).join(" ");
  // 값이 없는 꼭짓점은 가운데 가까이 둔다(0 이면 선이 한 점에 뭉친다)
  const shape = abilities
    .map((item, index) =>
      point(index, Math.max(0.06, item.ratio ?? 0)).join(","),
    )
    .join(" ");
  return (
    <svg
      viewBox={`0 0 ${size} ${size}`}
      className="mx-auto block w-full max-w-[260px]"
      role="img"
      aria-label={`능력치: ${abilities.map((item) => item.label).join(", ")}`}
    >
      {[1 / 3, 2 / 3, 1].map((ratio) => (
        <polygon
          key={ratio}
          points={ring(ratio)}
          fill="none"
          className="stroke-text-tertiary/25"
          strokeWidth={1}
        />
      ))}
      {abilities.map((item, index) => {
        const [x, y] = point(index, 1);
        return (
          <line
            key={item.key}
            x1={center}
            y1={center}
            x2={x}
            y2={y}
            className="stroke-text-tertiary/25"
            strokeWidth={1}
          />
        );
      })}
      <polygon
        points={shape}
        className="fill-accent-primary/30 stroke-accent-primary"
        strokeWidth={2}
        strokeLinejoin="round"
      />
      {abilities.map((item, index) => {
        const [x, y] = point(index, 1.3);
        const empty = item.ratio === null;
        return (
          <text
            key={item.key}
            x={x}
            y={y}
            textAnchor="middle"
            dominantBaseline="middle"
            className={`text-[11px] font-bold ${empty ? "fill-text-muted" : "fill-text-secondary"}`}
          >
            {item.label}
            {empty ? (
              <tspan x={x} dy={12} className="text-[9px] font-medium">
                평가 없음
              </tspan>
            ) : (
              typeof item.value === "number" && (
                <tspan className="fill-accent-primary" dx={3}>
                  {item.value}
                </tspan>
              )
            )}
          </text>
        );
      })}
    </svg>
  );
}
