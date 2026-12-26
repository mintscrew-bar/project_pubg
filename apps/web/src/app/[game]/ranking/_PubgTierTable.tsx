"use client";

import { useState } from "react";
import Image from "next/image";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Radio, Search } from "lucide-react";
import {
  PUBG_NEWBIE_TIER,
  PUBG_TIER_BANDS,
  PUBG_TIERS,
  canSeePubgScore,
  pubgTierLabel,
  type PubgPlayerCard,
  type PubgTierBand,
} from "@nexus/types";
import { pubgApi } from "@/lib/api-client";
import { useAuthStore } from "@/stores/auth-store";
import { Skeleton } from "@/components/ui";
import { PubgTierTag } from "@/components/pubg/PubgTierTag";
import { PubgTierDetail } from "./_PubgTierDetail";

/** 한 쪽에 놓는 인원 — 카드 다섯 장씩 네 줄 */
const PAGE_SIZE = 20;
const AVATAR_PLACEHOLDER = "/images/placeholders/non-avatar-256.png";

/** 카드에 적는 이름 — 배그 닉네임이 먼저, 없으면 사이트 닉네임 */
const nameOf = (person: PubgPlayerCard) => person.playerName ?? person.username;

/** 숫자 칸 — 기록이 없으면 줄표 */
const num = (value: number | null | undefined, digits = 0) =>
  value === null || value === undefined ? "–" : value.toFixed(digits);

/**
 * 한 사람 카드 — 대기실 참가자 카드와 같은 모양(왼쪽 위 등급 태그, 가운데 사진·이름)에
 * 아래쪽 내전 기록 세 칸. 「임시」 등급은 흐리게 둔다.
 */
function PersonCard({
  person,
  staff,
  selected,
  onPick,
}: {
  person: PubgPlayerCard;
  staff: boolean;
  /** 옆 칸에 열려 있는 사람인지 */
  selected: boolean;
  onPick: (userId: string) => void;
}) {
  const faded = person.provisional;
  const cells = [
    // 운영자에게는 판 대신 편성 점수
    staff
      ? { label: "점수", value: num(person.score), own: true }
      : {
          label: "판",
          value: person.games > 0 ? String(person.games) : "–",
          own: false,
        },
    { label: "KDA", value: num(person.kda, 2), own: false },
    { label: "평딜", value: num(person.averageDamage), own: false },
  ];
  return (
    <button
      type="button"
      onClick={() => onPick(person.userId)}
      aria-pressed={selected}
      title={`${nameOf(person)} 세부 스탯`}
      className={`m-keep-border group relative flex min-w-0 flex-col items-center overflow-hidden rounded-xl p-1.5 ring-inset transition-colors hover:bg-bg-elevated ${
        selected
          ? "bg-accent-primary/15 ring-2 ring-accent-primary"
          : faded
            ? "bg-bg-tertiary/55 ring-1 ring-white/[0.06]"
            : "bg-bg-tertiary ring-1 ring-white/[0.09]"
      }`}
    >
      <PubgTierTag
        tier={person.tier}
        band={person.band}
        className="absolute left-1.5 top-1.5"
      />
      {person.streamer && (
        <span
          className="absolute right-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded-md bg-accent-primary/20 text-accent-primary"
          aria-label="스트리머"
          title="스트리머"
        >
          <Radio className="h-3 w-3" />
        </span>
      )}
      <span className="relative mt-6 block h-12 w-12 overflow-hidden rounded-full bg-bg-elevated ring-1 ring-white/15 sm:h-14 sm:w-14">
        <Image
          src={person.avatar || AVATAR_PLACEHOLDER}
          alt=""
          fill
          unoptimized
          sizes="112px"
          className={`object-cover ${faded ? "opacity-60 grayscale" : ""}`}
        />
      </span>
      <span
        className={`mt-2 w-full truncate px-1 text-center text-sm font-black leading-tight tracking-[-0.02em] ${
          faded ? "text-white/70" : "text-white"
        }`}
      >
        {nameOf(person)}
      </span>
      <span className="mt-1 flex h-4 items-center text-[10.5px] font-bold text-white/40">
        {person.provisional && "임시"}
      </span>
      <span className="mt-2 grid w-full grid-cols-3 rounded-lg bg-black/25 py-1.5">
        {cells.map((cell) => (
          <span key={cell.label} className="flex min-w-0 flex-col items-center">
            <span
              className={`text-[13px] font-bold tabular-nums leading-tight ${
                cell.own
                  ? "text-accent-primary"
                  : faded
                    ? "text-white/60"
                    : "text-white"
              }`}
            >
              {cell.value}
            </span>
            <span className="whitespace-nowrap text-[10px] text-white/40">
              {cell.label}
            </span>
          </span>
        ))}
      </span>
    </button>
  );
}

function PersonGrid({
  people,
  staff,
  selectedId,
  onPick,
}: {
  people: PubgPlayerCard[];
  staff: boolean;
  selectedId: string | null;
  onPick: (userId: string) => void;
}) {
  // PC 는 오른쪽에 세부 스탯 칸이 있어 네 장씩 놓는다
  return (
    <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 sm:gap-2 md:grid-cols-4">
      {people.map((person) => (
        <PersonCard
          key={person.userId}
          person={person}
          staff={staff}
          selected={selectedId === person.userId}
          onPick={onPick}
        />
      ))}
    </div>
  );
}

/**
 * 티어표 (2026-12-26) — 편성 등급별로 사람을 모아 보여 준다.
 *
 * - 등급 탭(1티어~배린이) → 그 안에서 상·중·하 탭 → 카드. 20명이 넘으면 쪽으로 나눈다
 * - 처음에는 스트리머만. 스트리머 내전이 사이트 취지라 표가 작게 유지된다
 * - 편성 점수는 운영자(관리자·부운영자)에게만 보인다. 일반 화면은 줄 순서로도 점수가
 *   드러나지 않게 이름순으로 놓는다
 */
export function PubgTierTable() {
  const role = useAuthStore((state) => state.user?.role);
  const staff = canSeePubgScore(role);
  const [streamerOnly, setStreamerOnly] = useState(true);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const [chosenBand, setChosenBand] = useState<PubgTierBand | null>(null);
  const [page, setPage] = useState(1);
  // 세부 스탯을 열어 둔 사람 — 같은 카드를 다시 누르면 닫는다
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const pick = (userId: string) =>
    setSelectedId((current) => (current === userId ? null : userId));

  const { data, isLoading, isError } = useQuery({
    queryKey: ["pubgTierTable", staff],
    queryFn: () => pubgApi.getTierTable(staff),
    staleTime: 2 * 60 * 1000,
  });

  const everyone = data ?? [];
  const selected = everyone.find((p) => p.userId === selectedId) ?? null;
  const keyword = query.trim().toLowerCase();
  const pool = everyone.filter((p) => !streamerOnly || p.streamer);
  const order = (a: PubgPlayerCard, b: PubgPlayerCard) =>
    staff
      ? (b.score ?? -1) - (a.score ?? -1)
      : nameOf(a).localeCompare(nameOf(b), "ko", { numeric: true });
  const countOf = (tier: string) => pool.filter((p) => p.tier === tier).length;
  const unratedCount = pool.filter((p) => !p.tier).length;
  // 고른 탭이 없으면 사람이 있는 가장 높은 등급을 연다
  const tab =
    picked ?? PUBG_TIERS.find((tier) => countOf(tier) > 0) ?? PUBG_TIERS[0];
  const members =
    tab === "none"
      ? pool.filter((p) => !p.tier).sort(order)
      : pool.filter((p) => p.tier === tab).sort(order);
  // 배린이와 산정 전은 상·중·하로 나누지 않는다
  const banded = tab !== "none" && tab !== PUBG_NEWBIE_TIER;
  // 고른 구간이 없으면 사람이 있는 가장 높은 구간을 연다
  const band =
    chosenBand ??
    PUBG_TIER_BANDS.find((b) => members.some((p) => p.band === b)) ??
    PUBG_TIER_BANDS[0];
  const listed = banded ? members.filter((p) => p.band === band) : members;
  const pageCount = Math.max(1, Math.ceil(listed.length / PAGE_SIZE));
  const current = Math.min(page, pageCount);
  const paged = listed.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);
  // 찾기는 스트리머 여부와 상관없이 전체에서
  const found = keyword
    ? everyone
        .filter(
          (p) =>
            nameOf(p).toLowerCase().includes(keyword) ||
            p.username.toLowerCase().includes(keyword),
        )
        .sort(
          (a, b) =>
            Number(a.tier ?? 99) - Number(b.tier ?? 99) ||
            nameOf(a).localeCompare(nameOf(b), "ko", { numeric: true }),
        )
    : [];

  return (
    <div className="mx-auto max-w-4xl py-6 sm:px-4 lg:max-w-6xl">
      <div className="mb-4 flex flex-col gap-3 px-4 sm:flex-row sm:items-end sm:justify-between sm:px-0">
        <div>
          <h1 className="text-2xl font-bold text-text-primary">티어표</h1>
          <p className="mt-1 text-sm text-text-secondary">
            내전 기록으로 낸 편성 등급이에요.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="relative min-w-0 flex-1 sm:w-56 sm:flex-none">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-tertiary" />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              maxLength={30}
              placeholder="닉네임 찾기"
              aria-label="티어표에서 닉네임 찾기"
              className="w-full rounded-lg bg-bg-secondary py-2 pl-9 pr-3 text-sm text-text-primary placeholder:text-text-tertiary focus:outline-none focus:ring-1 focus:ring-accent-primary"
            />
          </div>
          <div className="flex flex-none rounded-lg bg-bg-secondary p-1 text-sm">
            {[
              { label: "스트리머", value: true },
              { label: "전체", value: false },
            ].map((option) => (
              <button
                key={option.label}
                type="button"
                aria-pressed={streamerOnly === option.value}
                onClick={() => {
                  setStreamerOnly(option.value);
                  setPage(1);
                }}
                className={`whitespace-nowrap rounded-md px-3 py-1.5 font-medium transition-colors ${
                  streamerOnly === option.value
                    ? "bg-accent-primary text-accent-on"
                    : "text-text-secondary hover:text-text-primary"
                }`}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_320px] lg:items-start lg:gap-4">
        {/* 왼쪽 — 표와 그 아래 안내 */}
        <div className="min-w-0">
          <div className="rounded-xl border border-bg-tertiary bg-bg-secondary">
            {isLoading ? (
              <div className="grid grid-cols-2 gap-2 p-4 sm:grid-cols-3 lg:grid-cols-5">
                {Array.from({ length: 10 }, (_, i) => (
                  <Skeleton key={i} className="h-40 rounded-xl" />
                ))}
              </div>
            ) : isError ? (
              <p className="px-4 py-12 text-center text-sm text-text-tertiary">
                티어표를 불러오지 못했어요. 잠시 뒤에 다시 열어 주세요.
              </p>
            ) : keyword ? (
              <div className="p-3 sm:p-4">
                <p className="mb-3 text-sm text-text-secondary">
                  「{query.trim()}」 {found.length}명
                </p>
                {found.length === 0 ? (
                  <p className="py-10 text-center text-sm text-text-tertiary">
                    그런 닉네임이 없어요. 배그 계정을 등록한 사람만 나와요.
                  </p>
                ) : (
                  <PersonGrid
                    people={found.slice(0, 40)}
                    staff={staff}
                    selectedId={selectedId}
                    onPick={pick}
                  />
                )}
              </div>
            ) : (
              <>
                {/* 등급 탭 — 폰에서는 다섯 개씩 두 줄 */}
                <div
                  role="tablist"
                  aria-label="편성 등급"
                  className="grid grid-cols-5 gap-1 border-b border-bg-tertiary p-2 sm:grid-cols-10"
                >
                  {PUBG_TIERS.map((tier) => {
                    const count = countOf(tier);
                    const active = tab === tier;
                    return (
                      <button
                        key={tier}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => {
                          setPicked(tier);
                          setChosenBand(null);
                          setPage(1);
                        }}
                        className={`flex flex-col items-center rounded-lg py-2 transition-colors ${
                          active
                            ? "bg-accent-primary text-accent-on"
                            : count === 0
                              ? "text-text-muted hover:bg-bg-tertiary"
                              : "text-text-primary hover:bg-bg-tertiary"
                        }`}
                      >
                        <span className="whitespace-nowrap text-sm font-bold">
                          {pubgTierLabel(tier)}
                        </span>
                        <span className="text-[11px] opacity-75">
                          {count}명
                        </span>
                      </button>
                    );
                  })}
                </div>

                <div className="p-3 sm:p-4">
                  <div className="mb-3 flex items-center gap-2">
                    <h2 className="text-lg font-bold text-text-primary">
                      {tab === "none" ? "등급 산정 전" : pubgTierLabel(tab)}
                    </h2>
                    <span className="text-sm text-text-secondary">
                      {members.length}명
                    </span>
                  </div>
                  {/* 상·중·하 탭 — 고른 구간 사람만 보인다 */}
                  {banded && members.length > 0 && (
                    <div
                      role="tablist"
                      aria-label="등급 안 구간"
                      className="mb-3 inline-flex max-w-full gap-1 rounded-lg bg-bg-primary/60 p-1"
                    >
                      {PUBG_TIER_BANDS.map((item) => {
                        const count = members.filter(
                          (p) => p.band === item,
                        ).length;
                        const active = band === item;
                        return (
                          <button
                            key={item}
                            type="button"
                            role="tab"
                            aria-selected={active}
                            onClick={() => {
                              setChosenBand(item);
                              setPage(1);
                            }}
                            className={`flex items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-sm font-bold transition-colors sm:px-4 ${
                              active
                                ? "bg-bg-tertiary text-text-primary"
                                : count === 0
                                  ? "text-text-muted hover:text-text-secondary"
                                  : "text-text-tertiary hover:text-text-primary"
                            }`}
                          >
                            {item}
                            <span className="text-xs font-normal opacity-75">
                              {count}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                  {members.length === 0 ? (
                    <p className="py-10 text-center text-sm text-text-tertiary">
                      {streamerOnly
                        ? "아직 이 등급인 스트리머가 없어요."
                        : "아직 이 등급인 사람이 없어요."}
                    </p>
                  ) : listed.length === 0 ? (
                    <p className="py-10 text-center text-sm text-text-tertiary">
                      {pubgTierLabel(tab)} {band}에는 아직 없어요.
                    </p>
                  ) : (
                    <PersonGrid
                      people={paged}
                      staff={staff}
                      selectedId={selectedId}
                      onPick={pick}
                    />
                  )}
                  {pageCount > 1 && (
                    <nav
                      aria-label="쪽 이동"
                      className="mt-4 flex flex-wrap items-center justify-center gap-1"
                    >
                      <button
                        type="button"
                        disabled={current === 1}
                        onClick={() => setPage(current - 1)}
                        aria-label="이전 쪽"
                        className="flex h-9 w-9 items-center justify-center rounded-lg text-text-secondary hover:bg-bg-tertiary disabled:opacity-30"
                      >
                        <ChevronLeft className="h-4 w-4" />
                      </button>
                      {Array.from({ length: pageCount }, (_, i) => i + 1).map(
                        (number) => (
                          <button
                            key={number}
                            type="button"
                            aria-current={
                              number === current ? "page" : undefined
                            }
                            onClick={() => setPage(number)}
                            className={`h-9 min-w-9 rounded-lg px-2 text-sm font-bold tabular-nums transition-colors ${
                              number === current
                                ? "bg-accent-primary text-accent-on"
                                : "text-text-secondary hover:bg-bg-tertiary"
                            }`}
                          >
                            {number}
                          </button>
                        ),
                      )}
                      <button
                        type="button"
                        disabled={current === pageCount}
                        onClick={() => setPage(current + 1)}
                        aria-label="다음 쪽"
                        className="flex h-9 w-9 items-center justify-center rounded-lg text-text-secondary hover:bg-bg-tertiary disabled:opacity-30"
                      >
                        <ChevronRight className="h-4 w-4" />
                      </button>
                      <span className="ml-2 whitespace-nowrap text-xs text-text-tertiary">
                        {(current - 1) * PAGE_SIZE + 1}–
                        {Math.min(current * PAGE_SIZE, listed.length)} /{" "}
                        {listed.length}명
                      </span>
                    </nav>
                  )}
                </div>
              </>
            )}
          </div>

          {!isLoading && !keyword && unratedCount > 0 && (
            <button
              type="button"
              onClick={() => {
                setPicked(tab === "none" ? null : "none");
                setChosenBand(null);
                setPage(1);
              }}
              className={`mx-4 mt-3 rounded-lg px-3 py-2 text-sm font-medium sm:mx-0 ${
                tab === "none"
                  ? "bg-accent-primary text-accent-on"
                  : "bg-bg-secondary text-text-secondary hover:text-text-primary"
              }`}
            >
              등급 산정 전 {unratedCount}명 보기
            </button>
          )}
          <p className="mt-3 px-4 text-xs leading-relaxed text-text-tertiary sm:px-0">
            「임시」는 30판이 안 돼서 보수적으로 잡은 등급이에요. 카드를 누르면
            세부 스탯이 나와요.
          </p>
        </div>
        {/* PC — 표 오른쪽 옆 칸. 스크롤해도 화면에 붙어 있다 */}
        <aside className="sticky top-20 hidden rounded-xl border border-bg-tertiary bg-bg-secondary lg:block">
          {selected ? (
            <PubgTierDetail
              person={selected}
              staff={staff}
              onClose={() => setSelectedId(null)}
            />
          ) : (
            <p className="break-keep px-4 py-16 text-center text-sm text-text-tertiary">
              카드를 누르면 세부 스탯이 여기에 나와요.
            </p>
          )}
        </aside>
      </div>

      {/* 폰·태블릿 — 아래에서 올라오는 창 */}
      {selected && (
        <div className="fixed inset-0 z-50 flex items-end lg:hidden">
          <button
            type="button"
            aria-label="닫기"
            onClick={() => setSelectedId(null)}
            className="absolute inset-0 bg-black/60"
          />
          <div className="m-no-bleed relative max-h-[85vh] w-full overflow-y-auto rounded-t-2xl bg-bg-secondary pb-[env(safe-area-inset-bottom)]">
            <PubgTierDetail
              person={selected}
              staff={staff}
              onClose={() => setSelectedId(null)}
            />
          </div>
        </div>
      )}
    </div>
  );
}
