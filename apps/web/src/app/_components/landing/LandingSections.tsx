// DROP.ing 랜딩 본문 — 넥서스 새 랜딩(2026-12-16) 구조를 배그 내전용으로 옮겼다.
// 글은 전부 서버에서 그려 검색봇에도 그대로 나간다.
//
// 넥서스 랜딩의 실제 화면 캡처 구역(경매판·대진표·경기 결과·로비 카드)과
// 데스크톱 앱 구역은 뺐다. 캡처는 롤 화면이고, 앱은 롤 클라이언트 전용 기능이다.
// 배그 캡처는 실제 배그 내전을 한 번 돌린 뒤 찍어서 넣는다(2026-12-21 결정).
import Image from "next/image";
import Link from "next/link";
import { DEFAULT_GAME, GAMES, pubgGameModes } from "@nexus/types";
import { AdSlotCard } from "@/components/ads/AdSlot";
import { GameEntryLink } from "@/components/games/GameEntryLink";
import { LiveStreamersSection } from "@/components/home/LiveStreamersSection";
import { DEFAULT_GAME_PREFIX } from "@/lib/game-links";
import { cn } from "@/lib/utils";
import { HeroDeck } from "./HeroDeck";
import styles from "./landing.module.css";

/**
 * 팀 편성 방식 네 가지 — 방을 만들 때 고른다.
 * 킬내기·배틀로얄 모두 네 가지를 다 쓸 수 있다(`@nexus/types` pubg.ts 의 teamModes).
 */
const TEAM_MODES = [
  { name: "경매", text: "팀장이 포인트로 입찰하고 최고가 스쿼드가 영입" },
  {
    name: "스네이크 드래프트",
    text: "사다리로 순서를 정하고 팀장이 한 명씩 지명",
  },
  {
    name: "자동 밸런스",
    text: "공식 랭크, 내전 평균 순위와 킬로 스쿼드를 고르게",
  },
  { name: "자유 팀 선택", text: "참가자가 로비에서 직접 스쿼드 고르기" },
];

/** 모드마다 한 줄 설명 — 정원 범위는 코드의 정의에서 읽어 틀어지지 않게 한다 */
const MODE_COPY: Record<string, { title: string; text: string }> = {
  KILL_MATCH: {
    title: "킬내기",
    text: "스쿼드끼리 제한시간 동안 킬을 겨뤄요. 킬 +1, 사망 −3, 치킨 +8점이 판마다 쌓여요.",
  },
  BATTLE_ROYALE: {
    title: "배틀로얄 내전",
    text: "여러 스쿼드가 한 매치에 들어가 라운드를 반복해요. 순위 점수와 킬 점수로 누적 순위가 정해져요.",
  },
};

/**
 * 메달로 바꿀 수 있는 프로필 배너 — 메달 상점의 실제 상품(BN_EMBER_KNIGHT, BN_INK_SWORDSMAN).
 * 넥서스 랜딩은 로비 카드 캡처를 넣었지만 롤 로비 화면이라 쓰지 않는다.
 * `cosmetics/cards/scene-*.png` 는 애니메이션 스프라이트 묶음이라 통째로 걸면 안 된다.
 */
const DECO_ART = [
  {
    src: "/cosmetics/banners/ember_knight/banner.webp",
    width: 1536,
    height: 640,
    alt: "불꽃 기사 프로필 배너. 어두운 배경에 불꽃을 두른 기사가 서 있다.",
  },
  {
    src: "/cosmetics/banners/ink_swordsman/poster.webp",
    width: 1280,
    height: 736,
    alt: "먹물 검객 프로필 배너. 먹으로 그린 검객이 칼을 들고 있다.",
  },
];

export function LandingSections() {
  const gameSlug = GAMES[DEFAULT_GAME].slug;
  const modes = pubgGameModes();
  const minSize = Math.min(...modes.flatMap((mode) => mode.roomSizes));
  const maxSize = Math.max(...modes.flatMap((mode) => mode.roomSizes));

  return (
    <div className={styles.page}>
      {/* ── 첫 화면: 경매로 스쿼드 짜기 ── */}
      <section className={cn(styles.wrap, styles.hero)}>
        <div className={styles.heroGrid}>
          <div className={styles.pitch}>
            <h1>
              경매 한 판으로
              <br />
              끝나는
              <br />
              배그 스쿼드 짜기
            </h1>
            <p>
              랭크를 하나씩 물어보고 엑셀로 밸런스를 맞추던 일 없이, 이젠 팀장이
              포인트로 선수를 입찰하면 스쿼드가 정해져요.
            </p>
            <div className={styles.cta}>
              {/* 로그인 전이면 로그인을 거쳐, 로그인했으면 바로 배그 홈으로 간다 */}
              <GameEntryLink slug={gameSlug} className={styles.btn}>
                내전 방 만들기
              </GameEntryLink>
              <Link
                href={`${DEFAULT_GAME_PREFIX}/tournaments`}
                className={styles.link}
              >
                열린 내전 둘러보기
              </Link>
            </div>
          </div>
          <HeroDeck />
        </div>
      </section>

      <div className={styles.night}>
        {/* 방송 중인 스트리머가 있을 때만 나타난다 (없으면 섹션째 렌더 안 함) */}
        <LiveStreamersSection className="mx-auto max-w-[1280px] px-6 pt-12" />

        {/* ── 경기 모드 · 팀 편성 방식 ── */}
        <section className={cn(styles.wrap, styles.real)}>
          <div className={styles.realHead}>
            <h2>
              킬내기부터
              <br />
              {maxSize}명 배틀로얄까지
            </h2>
            <p>
              스팀이든 카카오든 방마다 플랫폼을 정하고, 판이 끝날 때마다 점수가
              누적 순위표에 쌓여요. 결과를 단톡방에 손으로 옮겨 적을 필요
              없어요.
            </p>
          </div>

          <ul className={styles.modes}>
            {modes.map((mode) => {
              const copy = MODE_COPY[mode.mode] ?? {
                title: mode.label,
                text: mode.description,
              };
              const sizes = mode.roomSizes;
              return (
                <li key={mode.mode}>
                  <span className={cn(styles.num, styles.modeSize)}>
                    {sizes[0]}–{sizes[sizes.length - 1]}
                    <small>명</small>
                  </span>
                  <h3>{copy.title}</h3>
                  <p>{copy.text}</p>
                  <p className={styles.modeMeta}>
                    4인 스쿼드 {sizes[0] / 4}–{sizes[sizes.length - 1] / 4}팀
                  </p>
                </li>
              );
            })}
          </ul>

          <div className={styles.ways}>
            <p className={styles.aside}>
              <b>경매가 부담스럽다면</b> 스네이크 드래프트나 자동 밸런스도
              있어요. 방을 만들 때 고르면 돼요.
            </p>
            <ul className={styles.cols}>
              {TEAM_MODES.map((mode) => (
                <li key={mode.name}>
                  <h3>{mode.name}</h3>
                  <p>{mode.text}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>
      </div>

      {/* ── 꾸미기: 메달로 바꾸는 카드 장식 ── */}
      <section className={cn(styles.wrap, styles.deco)}>
        <div className={styles.decoCopy}>
          <h2>
            내전을 뛰면 쌓이는 메달,
            <br />
            메달로 바꾸는 내 카드
          </h2>
          <p>
            내전을 끝까지 하면 메달이 쌓여요. 모은 메달로 로비 카드와 프로필을
            꾸밀 수 있어요.
          </p>
        </div>
        <figure className={styles.lobby}>
          <ul className={styles.decoRow}>
            {DECO_ART.map((art) => (
              <li key={art.src}>
                <Image
                  src={art.src}
                  alt={art.alt}
                  width={art.width}
                  height={art.height}
                  sizes="(max-width: 700px) 100vw, 620px"
                />
              </li>
            ))}
          </ul>
          <figcaption>
            메달 상점의 프로필 배너 두 가지(각 2,500메달). 실제로는 움직이는
            배너예요.
          </figcaption>
        </figure>
      </section>

      {/* ── 마지막: 방 만들기 ── */}
      <section className={cn(styles.wrap, styles.last)}>
        <h2>
          오늘 밤 스쿼드,
          <br />
          방부터 만들어 보세요
        </h2>
        <div className={styles.lastCta}>
          <GameEntryLink slug={gameSlug} className={styles.btn}>
            내전 방 만들기
          </GameEntryLink>
          <span>
            {minSize}명부터 {maxSize}명까지 열 수 있어요.
          </span>
        </div>
      </section>

      <section className={cn(styles.wrap, styles.adStrip)}>
        <div className="mx-auto max-w-4xl">
          <AdSlotCard slotKey="landing" minHeight={100} />
        </div>
      </section>
    </div>
  );
}
