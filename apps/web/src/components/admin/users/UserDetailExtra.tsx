"use client";

import { enabledGames } from "@nexus/types";
import type { ReactNode } from "react";
import { Badge } from "@/components/ui";
import { MEDAL_LABEL } from "@/components/cosmetics/catalog";
import { ACTION_LABEL } from "../system/AuditLogsTab";
import type { AdminUserDetail } from "./user-types";
import { PubgTierSelect } from "../PubgTierAdmin";

/**
 * 관리자 유저 상세의 추가 정보(2026-12-11) — 상세 창을 열 때 GET /admin/users/:id/detail 로 불러온다.
 * 기본 탭에 붙는 「가입·접속」「연동」과, 활동·공개 범위·제재 탭.
 * 비밀번호·토큰·IP·기기 열쇠는 서버가 아예 보내지 않는다.
 */

const when = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString("ko-KR") : "-";

/** 칸 하나 — 이름과 값 */
export function Field({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="rounded-lg bg-bg-tertiary/60 p-3">
      <p className="text-xs text-text-muted">{label}</p>
      <div className="mt-1 break-keep text-text-primary">{children}</div>
    </div>
  );
}

/** 구역 — 제목과 내용 */
export function Section({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <div className="rounded-lg bg-bg-tertiary/30 p-3">
      <p className="mb-2 text-xs font-semibold text-text-muted">{title}</p>
      {children}
    </div>
  );
}

/** 기본 탭 — 가입 경로·이메일 인증·로그인 */
export function SignupLoginFields({ detail }: { detail: AdminUserDetail }) {
  const { signup, login } = detail;
  const source = [signup.source, signup.medium].filter(Boolean).join(" · ");
  return (
    <>
      <Field label="가입 경로">
        {source || "-"}
        {signup.referrer && (
          <span className="mt-0.5 block break-all text-xs text-text-muted">
            {signup.referrer}
          </span>
        )}
      </Field>
      <Field label="이메일 인증">
        {signup.emailVerified ? "인증됨" : "안 됨"}
      </Field>
      <Field label="마지막 로그인">
        {when(login.lastLoginAt)}
        {login.lastLoginClient && (
          <span className="mt-0.5 block text-xs text-text-muted">
            {login.lastLoginClient}
          </span>
        )}
      </Field>
      <Field label="로그인된 기기">{login.activeSessions}곳</Field>
    </>
  );
}

/** 기본 탭 — 데스크톱 앱 기기·배그 계정 */
export function LinkedSections({ detail }: { detail: AdminUserDetail }) {
  return (
    <>
      <Section title="데스크톱 앱 기기">
        {detail.desktopDevices.length === 0 ? (
          <p className="text-xs text-text-muted">연결한 기기 없음</p>
        ) : (
          <div className="space-y-1.5">
            {detail.desktopDevices.map((d) => (
              <div
                key={d.id}
                className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 rounded-lg bg-bg-tertiary/50 px-3 py-2 text-xs"
              >
                <span className="font-medium text-text-primary">
                  {d.name}
                  {d.appVersion && (
                    <span className="ml-1.5 text-text-muted">
                      v{d.appVersion}
                    </span>
                  )}
                  {d.revokedAt && (
                    <Badge variant="danger" className="ml-2 text-[10px]">
                      해제됨
                    </Badge>
                  )}
                </span>
                <span className="whitespace-nowrap text-text-muted">
                  최근 {when(d.lastSeenAt)}
                </span>
              </div>
            ))}
          </div>
        )}
      </Section>
      <Section title="배그 계정">
        {detail.pubgAccounts.length === 0 ? (
          <p className="text-xs text-text-muted">연동된 계정 없음</p>
        ) : (
          <div className="space-y-1.5">
            {detail.pubgAccounts.map((a) => (
              <div
                key={a.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-bg-tertiary/50 px-3 py-2 text-xs"
              >
                <span className="font-medium text-text-primary">
                  {a.playerName}
                  {a.isPrimary && (
                    <span className="ml-2 text-accent-primary">주 계정</span>
                  )}
                </span>
                <span className="flex items-center gap-2 text-text-muted">
                  {[
                    a.pubgTier ? `공식 ${a.pubgTier}` : null,
                    a.verificationStatus,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                  {/* 자동 산정이 틀렸을 때 운영자가 등급을 직접 고친다 */}
                  <PubgTierSelect accountId={a.id} tier={a.nexusTier} />
                </span>
              </div>
            ))}
          </div>
        )}
      </Section>
    </>
  );
}

const CLAN_ROLE_LABEL: Record<string, string> = {
  OWNER: "클랜장",
  OFFICER: "운영진",
  MEMBER: "클랜원",
};

/** 활동 탭 — 숫자 여덟과 클랜 */
export function ActivityTab({ detail }: { detail: AdminUserDetail }) {
  const a = detail.activity;
  const tiles: [string, string][] = [
    ["게임", `${a.matches.toLocaleString()}판`],
    ["연 방", `${a.hostedRooms.toLocaleString()}개`],
    ["게시글", `${a.posts.toLocaleString()}개`],
    ["댓글", `${a.comments.toLocaleString()}개`],
    ["친구", `${a.friends.toLocaleString()}명`],
    ["받은 칭찬", `${a.commendationsReceived.toLocaleString()}번`],
    [MEDAL_LABEL, a.medalBalance.toLocaleString()],
    ["가진 꾸미기", `${a.cosmetics.toLocaleString()}개`],
  ];
  return (
    <div className="space-y-3 text-sm">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {tiles.map(([label, value]) => (
          <Field key={label} label={label}>
            <span className="font-semibold tabular-nums">{value}</span>
          </Field>
        ))}
      </div>
      <Section title="클랜">
        {a.clans.length === 0 ? (
          <p className="text-xs text-text-muted">가입한 클랜 없음</p>
        ) : (
          <div className="space-y-1.5">
            {a.clans.map((c) => (
              <div
                key={c.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-bg-tertiary/50 px-3 py-2 text-xs"
              >
                <span className="font-medium text-text-primary">
                  {c.name}
                  <span className="ml-2 text-text-muted">
                    {CLAN_ROLE_LABEL[c.role] ?? c.role}
                  </span>
                </span>
                <span className="text-text-muted">가입 {when(c.joinedAt)}</span>
              </div>
            ))}
          </div>
        )}
      </Section>
      <p className="text-xs text-text-muted">
        마지막 활동 {when(detail.lastSeenAt)}
      </p>
    </div>
  );
}

// 롤 계정·챔피언 통계 공개 여부는 롤을 켠 사이트에서만 보여 준다.
const LOL_ENABLED = enabledGames().some((game) => game.title === "LOL");

const PRIVACY_ROWS: [
  keyof AdminUserDetail["privacy"],
  string,
  [string, string],
][] = [
  ["showRiotAccounts", "롤 계정", ["공개", "숨김"]],
  ["showMatchHistory", "전적", ["공개", "숨김"]],
  ["showChampionStats", "챔피언 통계", ["공개", "숨김"]],
  ["showOnlineStatus", "접속 상태", ["공개", "숨김"]],
  ["allowFriendRequests", "친구 요청", ["받음", "막음"]],
];

/** 공개 범위 탭 — 본인이 설정에서 고른 공개 범위 */
export function PrivacyTab({ detail }: { detail: AdminUserDetail }) {
  const p = detail.privacy;
  return (
    <div className="space-y-3 text-sm">
      <div className="space-y-1.5">
        {PRIVACY_ROWS.filter(
          ([key]) =>
            LOL_ENABLED ||
            (key !== "showRiotAccounts" && key !== "showChampionStats"),
        ).map(([key, label, [on, off]]) => {
          const open = p[key] as boolean;
          return (
            <div
              key={key}
              className="flex items-center justify-between rounded-lg bg-bg-tertiary/50 px-3 py-2.5"
            >
              <span className="text-text-primary">{label}</span>
              <Badge variant={open ? "default" : "danger"}>
                {open ? on : off}
              </Badge>
            </div>
          );
        })}
      </div>
      <p className="text-xs text-text-muted">
        {p.customized
          ? `마지막으로 설정을 바꾼 때 ${when(p.updatedAt)}`
          : "설정을 바꾼 적이 없어요(기본값: 전부 공개)"}
      </p>
    </div>
  );
}

const APPEAL_LABEL: Record<
  string,
  { label: string; variant: "default" | "secondary" | "danger" | "primary" }
> = {
  PENDING: { label: "검토 중", variant: "secondary" },
  APPROVED: { label: "승인", variant: "primary" },
  REJECTED: { label: "거절", variant: "danger" },
};

/** 제재 탭 — 지금 상태 · 이의 신청 · 이 유저에게 한 관리자 조치 */
export function SanctionsTab({ detail }: { detail: AdminUserDetail }) {
  const s = detail.sanctions;
  return (
    <div className="space-y-3 text-sm">
      <div className="grid gap-2 sm:grid-cols-2">
        <Field label="정지">
          {s.isBanned ? (
            <>
              <Badge variant="danger">정지 중</Badge>
              <span className="mt-1 block text-xs text-text-secondary">
                {when(s.bannedAt)} ~ {s.banUntil ? when(s.banUntil) : "영구"}
              </span>
              {s.banReason && (
                <span className="mt-0.5 block text-xs text-text-secondary">
                  사유: {s.banReason}
                </span>
              )}
            </>
          ) : (
            "없음"
          )}
        </Field>
        <Field label="이용 제한">
          {s.isRestricted ? (
            <>
              <Badge variant="secondary">제한 중</Badge>
              <span className="mt-1 block text-xs text-text-secondary">
                ~{" "}
                {s.restrictedUntil ? when(s.restrictedUntil) : "해제할 때까지"}
              </span>
            </>
          ) : (
            "없음"
          )}
        </Field>
      </div>

      <Section title={`이의 신청 ${s.appeals.length}건`}>
        {s.appeals.length === 0 ? (
          <p className="text-xs text-text-muted">없음</p>
        ) : (
          <div className="space-y-1.5">
            {s.appeals.map((ap) => {
              const st = APPEAL_LABEL[ap.status] ?? {
                label: ap.status,
                variant: "default" as const,
              };
              return (
                <div
                  key={ap.id}
                  className="rounded-lg bg-bg-tertiary/50 px-3 py-2 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <Badge variant={st.variant} className="text-[10px]">
                      {st.label}
                    </Badge>
                    <span className="whitespace-nowrap text-text-muted">
                      {when(ap.createdAt)}
                    </span>
                  </div>
                  <p className="mt-1 whitespace-pre-wrap break-keep text-text-primary">
                    {ap.reason}
                  </p>
                  {ap.adminNote && (
                    <p className="mt-1 break-keep text-text-muted">
                      답변: {ap.adminNote}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </Section>

      <Section title="관리자 조치 기록 (최근 20건)">
        {s.actions === null ? (
          <p className="text-xs text-text-muted">관리자만 볼 수 있어요</p>
        ) : s.actions.length === 0 ? (
          <p className="text-xs text-text-muted">없음</p>
        ) : (
          <div className="space-y-1.5">
            {s.actions.map((log) => (
              <div
                key={log.id}
                className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 rounded-lg bg-bg-tertiary/50 px-3 py-2 text-xs"
              >
                <span className="font-medium text-text-primary">
                  {ACTION_LABEL[log.action] ?? log.action}
                  <span className="ml-2 font-normal text-text-muted">
                    {log.admin?.username ?? "알 수 없음"}
                  </span>
                </span>
                <span className="whitespace-nowrap text-text-muted">
                  {when(log.createdAt)}
                </span>
              </div>
            ))}
          </div>
        )}
      </Section>
    </div>
  );
}
