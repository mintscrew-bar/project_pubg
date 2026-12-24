"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { statsApi } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { getTierIcon } from "@/lib/tier-icon";
import { userProfilePath } from "@/lib/profile-routes";
import { useDebounce } from "@/hooks/useDebounce";
import { Avatar } from "@/components/ui/Avatar";
import { TIER_KO } from "./parts";

/** 검색창 아래 목록 한 줄 — 롤 계정(소환사 전적으로) 또는 넥서스 회원(프로필로) */
type Option =
  | {
      kind: "riot";
      key: string;
      gameName: string;
      tagLine: string;
      tier: string;
      rank: string;
    }
  | {
      kind: "user";
      key: string;
      id: string;
      username: string;
      avatar: string | null;
      riot: { gameName: string; tagLine: string } | null;
    };

const summonerHref = (gameName: string, tagLine: string) =>
  `/lol/matches/summoner/${encodeURIComponent(gameName.trim())}/${encodeURIComponent(tagLine.trim())}`;

/** 「이름#태그」를 나눈다 — 둘 다 있어야 소환사 주소를 만들 수 있다 */
function splitRiotId(q: string) {
  const [name = "", tag = ""] = q.split("#");
  return { name: name.trim(), tag: tag.trim() };
}

/**
 * 앱 전적 탭 검색창(2026-12-10).
 * 예전엔 「이름#태그」만 됐고, 태그 없이 치면 주소만 바뀌고 화면은 그대로였다.
 * 이제 치는 동안 검색창 아래에 목록이 펼쳐진다.
 * - 롤 계정: 넥서스에 등록된 롤 계정(이름 일부, 「이름#태」면 태그 앞부분까지) → 소환사 전적
 * - 넥서스 회원: 닉네임 일부 → 그 사람 프로필(「#」를 치면 롤 계정만 찾는다)
 * 위·아래 화살표로 고르고 Enter. 고른 게 없을 때 Enter 는 「이름#태그」면 그 소환사로,
 * 아니면 첫 줄로 간다. Esc·바깥 누르기로 닫는다.
 */
export function RecordsSearch() {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const boxRef = useRef<HTMLDivElement>(null);

  const q = useDebounce(query.trim(), 250);
  const { name, tag } = splitRiotId(q);
  const hasHash = q.includes("#");
  // 서버도 이름 두 글자 미만이면 빈 목록이라 요청 자체를 하지 않는다
  const searchable = name.length >= 2;

  const riotQuery = useQuery({
    queryKey: ["desktop", "records-search", "riot", q],
    queryFn: () => statsApi.searchRiotAccounts(q, 6),
    enabled: searchable,
    staleTime: 30_000,
  });
  const userQuery = useQuery({
    queryKey: ["desktop", "records-search", "user", name],
    queryFn: () => statsApi.searchUsers(name, 5),
    // 「#」를 쳤으면 롤 계정을 찾는 중이다 — 닉네임 목록은 뺀다
    enabled: searchable && !hasHash,
    staleTime: 30_000,
  });

  const options: Option[] = [
    ...(searchable ? (riotQuery.data ?? []) : []).map((a): Option => ({
      kind: "riot",
      key: `r:${a.gameName}#${a.tagLine}`,
      ...a,
    })),
    ...(searchable && !hasHash ? ((userQuery.data ?? []) as any[]) : []).map(
      (u): Option => ({
        kind: "user",
        key: `u:${u.id}`,
        id: u.id,
        username: u.username,
        avatar: u.avatar ?? null,
        riot: u.primaryRiotAccount
          ? {
              gameName: u.primaryRiotAccount.gameName,
              tagLine: u.primaryRiotAccount.tagLine,
            }
          : null,
      }),
    ),
  ];
  const riotOptions = options.filter((o) => o.kind === "riot");
  const userOptions = options.filter((o) => o.kind === "user");
  const loading =
    searchable &&
    (riotQuery.isFetching || (!hasHash && userQuery.isFetching)) &&
    options.length === 0;
  // 지금 친 글자가 아직 검색어에 반영되지 않았으면(디바운스 중) 결과는 옛 것이다
  const settled = q === query.trim();

  // 바깥을 누르면 닫는다
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, []);

  const go = (o: Option) => {
    setOpen(false);
    router.push(
      o.kind === "riot"
        ? summonerHref(o.gameName, o.tagLine)
        : userProfilePath(o.id, "LOL"),
    );
  };

  const submit = () => {
    const typed = splitRiotId(query.trim());
    // 화살표로 고른 줄이 있으면 그것
    if (active >= 0 && options[active]) return go(options[active]);
    // 「이름#태그」를 다 쳤으면 넥서스에 없는 계정이어도 소환사 전적으로(라이엇에서 찾는다)
    if (typed.name && typed.tag) {
      // 등록된 계정과 글자가 같으면(대소문자만 다르면) 등록된 표기로
      const exact = riotOptions.find(
        (o) =>
          o.kind === "riot" &&
          o.gameName.toLowerCase() === typed.name.toLowerCase() &&
          o.tagLine.toLowerCase() === typed.tag.toLowerCase(),
      );
      if (exact) return go(exact);
      setOpen(false);
      router.push(summonerHref(typed.name, typed.tag));
      return;
    }
    // 태그 없이 쳤으면 목록 첫 줄로(결과가 지금 글자 기준일 때만)
    if (settled && options[0]) return go(options[0]);
    setOpen(true);
  };

  const showList = open && query.trim().length > 0;
  const fullRiotId = (() => {
    const t = splitRiotId(query.trim());
    return t.name && t.tag ? `${t.name}#${t.tag}` : null;
  })();

  return (
    <div ref={boxRef} className="relative ml-auto w-[520px]">
      <label className="flex h-10 items-center gap-2 rounded-lg bg-bg-secondary px-3.5 text-text-muted focus-within:ring-1 focus-within:ring-accent-primary">
        <Search className="h-4 w-4 shrink-0" aria-hidden />
        <input
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(-1);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" && options.length > 0) {
              e.preventDefault();
              setOpen(true);
              setActive((i) => (i + 1) % options.length);
            } else if (e.key === "ArrowUp" && options.length > 0) {
              e.preventDefault();
              setActive((i) => (i <= 0 ? options.length - 1 : i - 1));
            } else if (e.key === "Enter") {
              e.preventDefault();
              submit();
            } else if (e.key === "Escape") {
              setOpen(false);
              setActive(-1);
            }
          }}
          role="combobox"
          aria-expanded={showList}
          aria-controls="records-search-list"
          aria-autocomplete="list"
          aria-label="소환사·DROP.ing 닉네임 검색"
          placeholder="소환사 이름#태그 또는 DROP.ing 닉네임"
          className="min-w-0 flex-1 bg-transparent text-sm text-text-primary outline-none placeholder:text-text-muted"
        />
      </label>

      {showList && (
        <div
          id="records-search-list"
          role="listbox"
          className="absolute inset-x-0 top-11 z-30 max-h-[420px] overflow-y-auto rounded-lg bg-bg-elevated p-1.5 shadow-2xl"
        >
          {riotOptions.length > 0 && (
            <Group label="DROP.ing에 등록된 롤 계정">
              {riotOptions.map((o) => {
                if (o.kind !== "riot") return null;
                const idx = options.indexOf(o);
                const icon = getTierIcon(o.tier);
                return (
                  <Row
                    key={o.key}
                    selected={idx === active}
                    onHover={() => setActive(idx)}
                    onPick={() => go(o)}
                  >
                    <span className="grid h-8 w-8 shrink-0 place-items-center">
                      {icon ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={icon} alt="" className="h-7 w-7" />
                      ) : null}
                    </span>
                    <span className="min-w-0 flex-1 truncate font-bold text-text-primary">
                      {o.gameName}
                      <span className="font-medium text-text-muted">
                        {" "}
                        #{o.tagLine}
                      </span>
                    </span>
                    <span className="shrink-0 text-xs font-bold text-accent-gold">
                      {TIER_KO[o.tier] ?? "언랭"} {o.rank}
                    </span>
                  </Row>
                );
              })}
            </Group>
          )}

          {userOptions.length > 0 && (
            <Group label="DROP.ing 회원">
              {userOptions.map((o) => {
                if (o.kind !== "user") return null;
                const idx = options.indexOf(o);
                return (
                  <Row
                    key={o.key}
                    selected={idx === active}
                    onHover={() => setActive(idx)}
                    onPick={() => go(o)}
                  >
                    <Avatar
                      src={o.avatar}
                      alt=""
                      size="sm"
                      className="shrink-0"
                    />
                    <span className="min-w-0 flex-1 truncate font-bold text-text-primary">
                      {o.username}
                    </span>
                    {o.riot && (
                      <span className="min-w-0 max-w-[45%] shrink truncate text-xs text-text-muted">
                        {o.riot.gameName}#{o.riot.tagLine}
                      </span>
                    )}
                  </Row>
                );
              })}
            </Group>
          )}

          {options.length === 0 && (
            <p className="px-3 py-2.5 text-[13px] text-text-muted">
              {loading || !settled
                ? "찾는 중…"
                : splitRiotId(query.trim()).name.length < 2
                  ? "두 글자 이상 입력하세요"
                  : "DROP.ing에서 찾은 결과가 없어요"}
            </p>
          )}

          {/* 「이름#태그」를 다 쳤으면 넥서스에 없는 계정도 라이엇에서 찾을 수 있다 */}
          {fullRiotId && (
            <button
              type="button"
              onClick={() => {
                const t = splitRiotId(query.trim());
                setOpen(false);
                router.push(summonerHref(t.name, t.tag));
              }}
              className="mt-1 flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-[13px] text-text-secondary hover:bg-bg-secondary"
            >
              <Search className="h-3.5 w-3.5 shrink-0" aria-hidden />
              <span className="min-w-0 truncate">
                <b className="text-text-primary">{fullRiotId}</b> 소환사 전적
                보기
              </span>
              <span className="ml-auto shrink-0 text-xs text-text-muted">
                Enter
              </span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function Group({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="py-1">
      <p className="px-3 pb-1 pt-0.5 text-[11px] font-bold text-text-muted">
        {label}
      </p>
      {children}
    </div>
  );
}

function Row({
  selected,
  onHover,
  onPick,
  children,
}: {
  selected: boolean;
  onHover: () => void;
  onPick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      onMouseEnter={onHover}
      // 입력창이 먼저 포커스를 잃어 목록이 닫히지 않게 mousedown 에서 고른다
      onMouseDown={(e) => {
        e.preventDefault();
        onPick();
      }}
      className={cn(
        "flex h-11 w-full items-center gap-2.5 rounded-md px-3 text-left text-sm",
        selected ? "bg-bg-secondary" : "hover:bg-bg-secondary",
      )}
    >
      {children}
    </button>
  );
}
