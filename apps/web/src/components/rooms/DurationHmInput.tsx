"use client";

import { useState } from "react";

/** 진행시간 허용 범위(분) — 서버 DTO(10~360)와 같다 */
export const KILL_MATCH_DURATION_MIN = 10;
export const KILL_MATCH_DURATION_MAX = 360;

/** 진행시간이 저장할 수 있는 값인지 */
export function isValidKillMatchDuration(minutes: number) {
  return (
    Number.isInteger(minutes) &&
    minutes >= KILL_MATCH_DURATION_MIN &&
    minutes <= KILL_MATCH_DURATION_MAX
  );
}

/** 칸에 적힌 글자 → 0 이상의 정수. 빈 칸은 0, 숫자가 아니면 NaN */
function toCount(text: string) {
  if (text.trim() === "") return 0;
  const value = Number(text);
  return Number.isInteger(value) && value >= 0 ? value : NaN;
}

/**
 * 진행시간을 「시간」「분」 두 칸으로 적는다.
 *
 * 값은 밖에서 총 분(分)으로 들고 있다. 칸을 고치려면 한 번은 비워야 하므로
 * 칸 글자는 여기서 따로 들고, 바뀔 때마다 합친 분을 올려 보낸다
 * (잘못 적은 값은 NaN — 부르는 쪽이 `isValidKillMatchDuration` 으로 막는다).
 */
export function DurationHmInput({
  id,
  minutes,
  onChange,
  invalid = false,
}: {
  /** 「시간」 칸의 id — 라벨의 htmlFor 와 맞춘다 */
  id: string;
  /** 처음 채울 값(총 분) */
  minutes: number;
  onChange: (minutes: number) => void;
  invalid?: boolean;
}) {
  const start = Number.isFinite(minutes) ? Math.max(0, minutes) : 60;
  const [hours, setHours] = useState(String(Math.floor(start / 60)));
  const [mins, setMins] = useState(String(start % 60));

  const update = (nextHours: string, nextMins: string) => {
    setHours(nextHours);
    setMins(nextMins);
    onChange(toCount(nextHours) * 60 + toCount(nextMins));
  };

  return (
    <div className="flex items-center gap-2">
      <input
        id={id}
        type="number"
        inputMode="numeric"
        className="input w-20 text-center tabular-nums"
        min={0}
        max={6}
        value={hours}
        aria-label="시간"
        aria-invalid={invalid}
        onChange={(event) => update(event.target.value, mins)}
      />
      <span className="whitespace-nowrap text-sm text-text-secondary">
        시간
      </span>
      <input
        type="number"
        inputMode="numeric"
        className="input w-20 text-center tabular-nums"
        min={0}
        max={59}
        value={mins}
        aria-label="분"
        aria-invalid={invalid}
        onChange={(event) => update(hours, event.target.value)}
      />
      <span className="whitespace-nowrap text-sm text-text-secondary">분</span>
    </div>
  );
}
