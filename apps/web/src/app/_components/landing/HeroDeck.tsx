"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import styles from "./landing.module.css";

/**
 * 랜딩 첫 화면의 선수 카드 세 장 + 입찰 표시 (넥서스 랜딩을 배그용으로 옮김).
 *
 * 경매가 돌아가는 모습을 보여 주는 **예시**다 — 실제 방 데이터가 아니다.
 * 1초마다 남은 시간이 줄고 가끔 입찰가가 오르다가, 0초가 되면 가운데 카드에
 * 「낙찰」 도장이 찍히고 다음 카드가 가운데로 온다.
 *
 * 롤 카드는 티어·라인 아이콘을 얹었지만 배그에는 포지션이 없다. 대신 실제 배그
 * 방에서 쓰는 값만 적는다 — 플랫폼(스팀/카카오), 공식 랭크, 편성 점수(0~100,
 * 공식 랭크·내전 평균 순위·평균 킬로 낸다. `@nexus/types` 의 pubg-balance).
 * 배그 랭크 아이콘은 자체 호스팅한 게 없어 글자 배지로 둔다.
 *
 * 카드 그림은 메달 상점의 실제 꾸미기 그림을 쓴다.
 */

type Slot = "l" | "c" | "r";

const PLAYERS: Array<{
  name: string;
  platform: string;
  rank: string;
  /** 카드 가운데 아래 한 줄 — 내전 기록 */
  record: string;
  /** 편성 점수 0~100 */
  score: number;
  art: string;
  /** 그림에서 인물이 있는 쪽 */
  artPosition?: string;
}> = [
  {
    name: "우주먼지",
    platform: "스팀",
    rank: "다이아몬드",
    record: "내전 평균 2.4킬",
    score: 76,
    art: "/cosmetics/banners/ember_knight/card.webp",
  },
  {
    name: "민트초코",
    platform: "스팀",
    rank: "마스터",
    record: "내전 평균 3.1킬",
    score: 88,
    art: "/cosmetics/ink-dragon/card.webp",
  },
  {
    name: "새벽감자",
    platform: "카카오",
    rank: "플래티넘",
    record: "내전 평균 1.8킬",
    score: 63,
    art: "/cosmetics/banners/ink_swordsman/poster.webp",
    artPosition: "62% 50%",
  },
];

/** 배그 방은 4인 스쿼드 단위다 */
const TEAMS = [
  "초코우유 스쿼드",
  "라임소다 스쿼드",
  "딸기라떼 스쿼드",
  "흑임자 스쿼드",
];

/** 낙찰되면 카드가 한 칸씩 돈다: 왼쪽 → 가운데 → 오른쪽 → 왼쪽 */
const NEXT_SLOT: Record<Slot, Slot> = { l: "c", c: "r", r: "l" };

interface DeckState {
  /** PLAYERS 와 같은 순서로, 각 카드가 지금 놓인 자리 */
  slots: Slot[];
  bid: number;
  sec: number;
  /** 지금 최고 입찰 팀(TEAMS 의 번호) */
  who: number;
  sold: boolean;
  round: number;
}

const INITIAL: DeckState = {
  slots: ["l", "c", "r"],
  bid: 1300,
  sec: 9,
  who: 1,
  sold: false,
  round: 0,
};

/** 1초 뒤의 상태. 난수를 쓰지 않아 서버 렌더와 어긋나지 않는다. */
function tick(s: DeckState): DeckState {
  if (s.sold) {
    // 낙찰된 카드는 옆으로 빠지고 다음 카드가 가운데로
    const round = s.round + 1;
    return {
      slots: s.slots.map((slot) => NEXT_SLOT[slot]),
      bid: 400 + ((round * 150) % 450),
      sec: 9,
      who: round % TEAMS.length,
      sold: false,
      round,
    };
  }
  if (s.sec <= 1) return { ...s, sec: 0, sold: true };

  const sec = s.sec - 1;
  // 짝수 초에만 입찰이 들어온다(마지막 2초는 조용히)
  if (sec % 2 === 0 && sec > 2) {
    return {
      ...s,
      sec,
      bid: s.bid + 50 + (sec % 3) * 50,
      who: (s.who + 1 + (sec % 2)) % TEAMS.length,
    };
  }
  return { ...s, sec };
}

export function HeroDeck() {
  const [state, setState] = useState(INITIAL);
  const deckRef = useRef<HTMLDivElement>(null);

  // 움직임 줄이기를 켠 사람에게는 멈춘 화면으로 둔다
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const id = window.setInterval(() => setState(tick), 1000);
    return () => window.clearInterval(id);
  }, []);

  // 마우스를 따라 카드 더미가 살짝 돈다. 리렌더 없이 CSS 변수만 바꾼다.
  const tilt = (e: React.PointerEvent<HTMLDivElement>) => {
    const deck = deckRef.current;
    if (!deck) return;
    const r = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width - 0.5;
    const y = (e.clientY - r.top) / r.height - 0.5;
    deck.style.setProperty("--ry", `${(-6 + x * 22).toFixed(2)}deg`);
    deck.style.setProperty("--rx", `${(4 - y * 14).toFixed(2)}deg`);
  };
  const resetTilt = () => {
    deckRef.current?.style.removeProperty("--ry");
    deckRef.current?.style.removeProperty("--rx");
  };

  const centerIndex = state.slots.indexOf("c");

  return (
    <div
      className={styles.table}
      onPointerMove={tilt}
      onPointerLeave={resetTilt}
      role="img"
      aria-label="배그 선수 경매 예시. 선수 카드 세 장과 지금 매물, 최고 입찰가, 남은 시간이 보인다."
    >
      <div className={styles.deck} ref={deckRef} aria-hidden="true">
        {PLAYERS.map((p, i) => (
          <article
            key={p.name}
            className={styles.pc}
            data-slot={state.slots[i]}
            data-sold={state.sold && i === centerIndex}
          >
            <Image
              className={styles.art}
              src={p.art}
              alt=""
              fill
              sizes="290px"
              priority={i === 1}
              style={{ objectPosition: p.artPosition }}
            />
            <div className={styles.pcTop}>
              <span className={styles.chip}>{p.platform}</span>
              {p.rank}
            </div>
            <div className={styles.pcBody}>
              <h3>{p.name}</h3>
              <div className={styles.lanes}>{p.record}</div>
            </div>
            <div className={styles.pcFoot}>
              <span>편성 점수</span>
              <b className={styles.num}>{p.score}</b>
            </div>
            <div className={styles.stamp}>낙찰</div>
          </article>
        ))}
      </div>

      <div className={styles.hud} aria-hidden="true">
        <div>
          <small>지금 매물</small>
          <b>{PLAYERS[centerIndex].name}</b>
        </div>
        <div>
          <small>
            {TEAMS[state.who]} {state.sold ? "낙찰" : "입찰"}
          </small>
          <div className={`${styles.big} ${styles.num} ${styles.gold}`}>
            {state.bid.toLocaleString("ko-KR")}
            <span>G</span>
          </div>
        </div>
        <div>
          <small>남은 시간</small>
          <div className={`${styles.big} ${styles.num}`}>
            {String(state.sec).padStart(2, "0")}
            <span>초</span>
          </div>
        </div>
      </div>
    </div>
  );
}
