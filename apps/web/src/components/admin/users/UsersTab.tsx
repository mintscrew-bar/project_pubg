"use client";

import { enabledGames, PUBG_TIERS, pubgTierLabel } from "@nexus/types";
import { useCallback, useEffect, useMemo, useState } from "react";
import { adminApi } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import {
  Card,
  CardContent,
  Badge,
  Button,
  LoadingSpinner,
} from "@/components/ui";
import {
  Search,
  MessageSquare,
  Ban,
  CheckCircle,
  AlertTriangle,
  ChevronDown,
  Bot,
} from "lucide-react";
import { BAN_REASONS, Pagination, Modal, type AddToast } from "../shared";

import {
  type UserRole,
  type UserKindFilter,
  type UserRoleFilter,
  type UserStatusFilter,
  type UserPresenceFilter,
  type AdminUser,
  ROLE_LABELS,
  ROLE_VARIANTS,
  USER_KIND_FILTERS,
  USER_ROLE_FILTERS,
  USER_STATUS_FILTERS,
  USER_PRESENCE_FILTERS,
  PRESENCE_LABELS,
  PRESENCE_VARIANTS,
} from "./user-types";
import {
  UserDetailContent,
  RiotAccountsCell,
  type DetailTab,
} from "./UserDetail";
import {
  PubgEvalTools,
  PubgTierAdjust,
  PubgTierCell,
  pubgTierDiffers,
} from "./PubgTierAdjust";
import { useQueryFieldSetter } from "@/hooks/useQuerySetter";
import { useQuery } from "@tanstack/react-query";

// 롤 닉 칸은 롤을 켠 사이트에서만 그린다.
const LOL_ENABLED = enabledGames().some((game) => game.title === "LOL");
// 배그 등급 칸·추리기·「등급」 탭은 배그를 켠 사이트에서만 그린다.
const PUBG_ENABLED = enabledGames().some((game) => game.title === "PUBG");
/** 표의 칸 수 — 빈 목록 안내 줄이 표 전체를 덮게 */
const COLUMN_COUNT = 6 + (LOL_ENABLED ? 1 : 0) + (PUBG_ENABLED ? 1 : 0);

export function UsersTab({
  addToast,
  currentUserId,
  isAdmin,
}: {
  addToast: (msg: string, type: "success" | "error") => void;
  currentUserId?: string;
  isAdmin: boolean;
}) {
  const [page, setPage] = useState(1);
  const [kind, setKind] = useState<UserKindFilter>("users");
  const [roleFilter, setRoleFilter] = useState<UserRoleFilter>("all");
  const [statusFilter, setStatusFilter] = useState<UserStatusFilter>("all");
  const [presenceFilter, setPresenceFilter] =
    useState<UserPresenceFilter>("all");
  const [search, setSearch] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [rawSelectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkAction, setBulkAction] = useState<"ban" | "restrict" | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [banModal, setBanModal] = useState<AdminUser | null>(null);
  const [banReasonSelect, setBanReasonSelect] = useState("");
  const [banReasonCustom, setBanReasonCustom] = useState("");
  const [restrictModal, setRestrictModal] = useState<AdminUser | null>(null);
  const [detailUser, setDetailUser] = useState<AdminUser | null>(null);
  // 상세를 어느 탭부터 열지 — 「배그 등급」 칸을 누르면 「등급」부터
  const [detailTab, setDetailTab] = useState<DetailTab>("basic");
  const openDetail = (u: AdminUser, tab: DetailTab = "basic") => {
    setDetailTab(tab);
    setDetailUser(u);
  };
  // 배그 등급으로 추리기 — "" 전체, "1"~"10", "none" 등급 산정 전
  const [tierFilter, setTierFilter] = useState("");
  // 관리자 계정 삭제 — 로그인을 못 해 스스로 탈퇴할 수 없는 사용자의 요청을 대신 처리
  const [deleteTarget, setDeleteTarget] = useState<AdminUser | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState("");
  const [deleteReason, setDeleteReason] = useState("");
  const [deleting, setDeleting] = useState(false);
  const closeDelete = () => {
    setDeleteTarget(null);
    setDeleteConfirm("");
    setDeleteReason("");
  };
  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await adminApi.deleteUser(
        deleteTarget.id,
        deleteConfirm,
        deleteReason.trim(),
      );
      setUsers((prev) => prev.filter((x) => x.id !== deleteTarget.id));
      addToast(`${deleteTarget.username} 계정을 삭제했습니다`, "success");
      closeDelete();
    } catch (error: any) {
      addToast(
        error?.response?.data?.message ?? "계정을 삭제하지 못했습니다",
        "error",
      );
    } finally {
      setDeleting(false);
    }
  };
  const [restrictUntil, setRestrictUntil] = useState("");
  // 개인 메시지/공지 발송 모달
  const [messageOpen, setMessageOpen] = useState(false);
  const [msgMode, setMsgMode] = useState<"dm" | "notification">("dm");
  const [msgTitle, setMsgTitle] = useState("");
  const [msgContent, setMsgContent] = useState("");
  const [msgLink, setMsgLink] = useState("");
  const [msgBusy, setMsgBusy] = useState(false);

  const limit = 20;
  // 서버 조회는 React Query 로 — 효과 안에서 setLoading·setUsers 를 부르지 않는다
  // (react-hooks/set-state-in-effect). 권한·제재 처리 직후엔 캐시를 바로 고친다(setUsers).
  type UsersPage = { users: AdminUser[]; total: number };
  const usersKey = [
    "admin-users",
    page,
    search,
    kind,
    roleFilter,
    statusFilter,
    presenceFilter,
    tierFilter,
  ];
  const usersQuery = useQuery({
    queryKey: usersKey,
    queryFn: () =>
      adminApi.getUsers({
        page,
        limit,
        search: search || undefined,
        kind,
        role: roleFilter === "all" ? undefined : roleFilter,
        statusFilter: statusFilter === "all" ? undefined : statusFilter,
        presence: presenceFilter === "all" ? undefined : presenceFilter,
        pubgTier: tierFilter || undefined,
      }) as Promise<UsersPage>,
  });
  // 배그 등급 평가 — 대표 계정마다 지금 등급·상·중·하와 기록으로 낸 평가가 온다.
  // 유저 목록과 따로 읽어 유저 id 로 잇는다(목록 한 쪽에 20명, 평가는 전체).
  const evalQuery = useQuery({
    queryKey: ["admin-pubg-evaluations"],
    queryFn: () => adminApi.getPubgEvaluations(),
    enabled: PUBG_ENABLED,
  });
  const evalByUser = useMemo(
    () => new Map((evalQuery.data ?? []).map((row) => [row.userId, row])),
    [evalQuery.data],
  );
  const evalRows = evalQuery.data ?? [];
  const tierCount = (tier: string) =>
    evalRows.filter((row) =>
      tier === "none" ? !row.nexusTier : row.nexusTier === tier,
    ).length;
  // 사람이 없는 등급은 단추를 빼서 줄을 짧게 둔다
  const tierFilters = [
    ...PUBG_TIERS.filter((tier) => tierCount(tier) > 0),
    ...(tierCount("none") > 0 ? ["none"] : []),
  ];
  const differCount = evalRows.filter(pubgTierDiffers).length;
  const users = useMemo(() => usersQuery.data?.users ?? [], [usersQuery.data]);
  const total = usersQuery.data?.total ?? 0;
  const totalPages = Math.ceil(total / limit);
  const loading = usersQuery.isLoading;
  const setUsers = useQueryFieldSetter<UsersPage, "users">(usersKey, "users");
  useEffect(() => {
    if (usersQuery.isError) addToast("유저 목록 로드 실패", "error");
  }, [usersQuery.isError, addToast]);

  // 고른 사람 중 지금 목록에 보이는 사람만 — 페이지·필터가 바뀌면 안 보이는 사람은 빠진다.
  // 예전엔 효과에서 걸러 다시 넣었는데(set-state-in-effect), 그릴 때 거르면 같다.
  const selectedIds = useMemo(() => {
    const visibleIds = new Set(users.map((u) => u.id));
    return new Set(
      Array.from(rawSelectedIds).filter((id) => visibleIds.has(id)),
    );
  }, [rawSelectedIds, users]);

  const canModerateUser = useCallback(
    (u: AdminUser) => u.id !== currentUserId && (isAdmin || u.role === "USER"),
    [currentUserId, isAdmin],
  );

  const selectableUsers = users.filter(canModerateUser);
  const selectedUsers = users.filter(
    (u) => selectedIds.has(u.id) && canModerateUser(u),
  );
  const allVisibleSelected =
    selectableUsers.length > 0 &&
    selectableUsers.every((u) => selectedIds.has(u.id));

  const toggleSelectAll = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        selectableUsers.forEach((u) => next.delete(u.id));
      } else {
        selectableUsers.forEach((u) => next.add(u.id));
      }
      return next;
    });
  };

  const toggleSelectUser = (userId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(userId)) next.delete(userId);
      else next.add(userId);
      return next;
    });
  };

  const clearSelection = () => setSelectedIds(new Set());

  const handleRoleChange = async (u: AdminUser, role: UserRole) => {
    if (role === u.role) return;
    setUpdatingId(u.id);
    try {
      await adminApi.updateUserRole(u.id, role);
      setUsers((prev) => prev.map((x) => (x.id === u.id ? { ...x, role } : x)));
      addToast(`${u.username} 권한 변경 완료`, "success");
    } catch {
      addToast("권한 변경 실패", "error");
    } finally {
      setUpdatingId(null);
    }
  };

  const resetBanForm = () => {
    setBanModal(null);
    setBanReasonSelect("");
    setBanReasonCustom("");
  };

  const banReasonFinal =
    banReasonSelect === "OTHER" ? banReasonCustom : banReasonSelect;

  const handleBan = async () => {
    if (!banModal) return;
    setUpdatingId(banModal.id);
    try {
      await adminApi.banUser(banModal.id, banReasonFinal, undefined);
      setUsers((prev) =>
        prev.map((x) =>
          x.id === banModal.id
            ? {
                ...x,
                isBanned: true,
                banReason: banReasonFinal,
                banUntil: null,
              }
            : x,
        ),
      );
      addToast(`${banModal.username} 영구 밴 완료`, "success");
      resetBanForm();
    } catch {
      addToast("밴 처리 실패", "error");
    } finally {
      setUpdatingId(null);
    }
  };

  const handleUnban = async (u: AdminUser) => {
    setUpdatingId(u.id);
    try {
      await adminApi.unbanUser(u.id);
      setUsers((prev) =>
        prev.map((x) =>
          x.id === u.id
            ? { ...x, isBanned: false, banReason: null, banUntil: null }
            : x,
        ),
      );
      addToast(`${u.username} 밴 해제 완료`, "success");
    } catch {
      addToast("밴 해제 실패", "error");
    } finally {
      setUpdatingId(null);
    }
  };

  const handleRestrict = async () => {
    if (!restrictModal || !restrictUntil) return;
    setUpdatingId(restrictModal.id);
    try {
      await adminApi.restrictUser(restrictModal.id, restrictUntil);
      setUsers((prev) =>
        prev.map((x) =>
          x.id === restrictModal.id
            ? { ...x, isRestricted: true, restrictedUntil: restrictUntil }
            : x,
        ),
      );
      addToast(`${restrictModal.username} 제재 완료`, "success");
      setRestrictModal(null);
      setRestrictUntil("");
    } catch {
      addToast("제재 처리 실패", "error");
    } finally {
      setUpdatingId(null);
    }
  };

  const handleUnrestrict = async (u: AdminUser) => {
    setUpdatingId(u.id);
    try {
      await adminApi.unrestrictUser(u.id);
      setUsers((prev) =>
        prev.map((x) =>
          x.id === u.id
            ? { ...x, isRestricted: false, restrictedUntil: null }
            : x,
        ),
      );
      addToast(`${u.username} 제재 해제 완료`, "success");
    } catch {
      addToast("제재 해제 실패", "error");
    } finally {
      setUpdatingId(null);
    }
  };

  const finishBulk = (message: string, failed: number) => {
    addToast(
      failed > 0 ? `${message} · 실패 ${failed}건` : message,
      failed > 0 ? "error" : "success",
    );
    clearSelection();
  };

  const runBulkBan = async () => {
    const reason = banReasonFinal.trim();
    if (!isAdmin || !reason) return;
    const targets = selectedUsers.filter((u) => !u.isBanned);
    if (targets.length === 0) return;

    setBulkBusy(true);
    try {
      const results = await Promise.allSettled(
        targets.map((u) => adminApi.banUser(u.id, reason, undefined)),
      );
      const successIds = new Set(
        targets
          .filter((_, index) => results[index].status === "fulfilled")
          .map((u) => u.id),
      );
      setUsers((prev) =>
        prev.map((u) =>
          successIds.has(u.id)
            ? { ...u, isBanned: true, banReason: reason, banUntil: null }
            : u,
        ),
      );
      finishBulk(
        `${successIds.size}명 밴 처리 완료`,
        targets.length - successIds.size,
      );
      setBulkAction(null);
      setBanReasonSelect("");
      setBanReasonCustom("");
    } finally {
      setBulkBusy(false);
    }
  };

  const runBulkUnban = async () => {
    if (!isAdmin) return;
    const targets = selectedUsers.filter((u) => u.isBanned);
    if (targets.length === 0) return;

    setBulkBusy(true);
    try {
      const results = await Promise.allSettled(
        targets.map((u) => adminApi.unbanUser(u.id)),
      );
      const successIds = new Set(
        targets
          .filter((_, index) => results[index].status === "fulfilled")
          .map((u) => u.id),
      );
      setUsers((prev) =>
        prev.map((u) =>
          successIds.has(u.id)
            ? { ...u, isBanned: false, banReason: null, banUntil: null }
            : u,
        ),
      );
      finishBulk(
        `${successIds.size}명 밴 해제 완료`,
        targets.length - successIds.size,
      );
    } finally {
      setBulkBusy(false);
    }
  };

  const runBulkRestrict = async () => {
    if (!restrictUntil) return;
    const targets = selectedUsers.filter((u) => !u.isRestricted);
    if (targets.length === 0) return;

    setBulkBusy(true);
    try {
      const results = await Promise.allSettled(
        targets.map((u) => adminApi.restrictUser(u.id, restrictUntil)),
      );
      const successIds = new Set(
        targets
          .filter((_, index) => results[index].status === "fulfilled")
          .map((u) => u.id),
      );
      setUsers((prev) =>
        prev.map((u) =>
          successIds.has(u.id)
            ? { ...u, isRestricted: true, restrictedUntil: restrictUntil }
            : u,
        ),
      );
      finishBulk(
        `${successIds.size}명 제재 완료`,
        targets.length - successIds.size,
      );
      setBulkAction(null);
      setRestrictUntil("");
    } finally {
      setBulkBusy(false);
    }
  };

  const openMessageModal = () => {
    setMsgMode("dm");
    setMsgTitle("");
    setMsgContent("");
    setMsgLink("");
    setMessageOpen(true);
  };

  const runSendMessage = async () => {
    const targets = selectedUsers;
    if (targets.length === 0 || !msgContent.trim()) return;
    if (msgMode === "notification" && !msgTitle.trim()) return;

    setMsgBusy(true);
    try {
      const { sent } = await adminApi.sendUserMessage({
        userIds: targets.map((u) => u.id),
        mode: msgMode,
        title: msgMode === "notification" ? msgTitle.trim() : undefined,
        content: msgContent.trim(),
        link:
          msgMode === "notification" ? msgLink.trim() || undefined : undefined,
      });
      addToast(
        msgMode === "dm"
          ? `${sent}명에게 쪽지를 보냈습니다.`
          : `${sent}명에게 개인 공지를 보냈습니다.`,
        "success",
      );
      setMessageOpen(false);
    } catch {
      addToast("메시지 발송에 실패했습니다.", "error");
    } finally {
      setMsgBusy(false);
    }
  };

  const runBulkUnrestrict = async () => {
    const targets = selectedUsers.filter((u) => u.isRestricted);
    if (targets.length === 0) return;

    setBulkBusy(true);
    try {
      const results = await Promise.allSettled(
        targets.map((u) => adminApi.unrestrictUser(u.id)),
      );
      const successIds = new Set(
        targets
          .filter((_, index) => results[index].status === "fulfilled")
          .map((u) => u.id),
      );
      setUsers((prev) =>
        prev.map((u) =>
          successIds.has(u.id)
            ? { ...u, isRestricted: false, restrictedUntil: null }
            : u,
        ),
      );
      finishBulk(
        `${successIds.size}명 제재 해제 완료`,
        targets.length - successIds.size,
      );
    } finally {
      setBulkBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h2 className="text-lg font-semibold text-text-primary">유저 관리</h2>
          <p className="mt-1 text-xs text-text-muted">
            테스트용 봇과 실제 가입 유저를 분리해서 확인합니다.
          </p>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setSearch(searchInput);
            setPage(1);
          }}
          className="flex gap-2"
        >
          <input
            type="text"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder={
              PUBG_ENABLED
                ? "이름/이메일/배그 닉 검색..."
                : "이름/이메일 검색..."
            }
            className="px-3 py-1.5 rounded-lg bg-bg-tertiary border border-bg-tertiary text-text-primary text-sm w-56 focus:outline-none focus:border-accent-primary"
          />
          <Button type="submit" size="sm" variant="outline">
            <Search className="h-4 w-4" />
          </Button>
        </form>
      </div>
      <div className="flex flex-col gap-2 xl:flex-row xl:items-center xl:justify-between">
        <div className="flex flex-wrap gap-2">
          <div className="inline-flex w-fit rounded-lg border border-bg-tertiary bg-bg-secondary p-1">
            {USER_KIND_FILTERS.map((filter) => (
              <button
                key={filter.value}
                type="button"
                onClick={() => {
                  setKind(filter.value);
                  setPage(1);
                }}
                className={cn(
                  "rounded-md px-3 py-1.5 text-xs font-semibold transition-colors",
                  kind === filter.value
                    ? "bg-accent-primary text-accent-on"
                    : "text-text-secondary hover:bg-bg-tertiary hover:text-text-primary",
                )}
              >
                {filter.label}
              </button>
            ))}
          </div>
          <div className="inline-flex w-fit rounded-lg border border-bg-tertiary bg-bg-secondary p-1">
            {USER_ROLE_FILTERS.map((filter) => (
              <button
                key={filter.value}
                type="button"
                onClick={() => {
                  setRoleFilter(filter.value);
                  setPage(1);
                }}
                className={cn(
                  "rounded-md px-3 py-1.5 text-xs font-semibold transition-colors",
                  roleFilter === filter.value
                    ? "bg-bg-tertiary text-text-primary"
                    : "text-text-secondary hover:bg-bg-tertiary hover:text-text-primary",
                )}
              >
                {filter.label}
              </button>
            ))}
          </div>
          <div className="inline-flex w-fit flex-wrap rounded-lg border border-bg-tertiary bg-bg-secondary p-1">
            {USER_STATUS_FILTERS.map((filter) => (
              <button
                key={filter.value}
                type="button"
                onClick={() => {
                  setStatusFilter(filter.value);
                  setPage(1);
                }}
                className={cn(
                  "rounded-md px-3 py-1.5 text-xs font-semibold transition-colors",
                  statusFilter === filter.value
                    ? "bg-bg-tertiary text-text-primary"
                    : "text-text-secondary hover:bg-bg-tertiary hover:text-text-primary",
                )}
              >
                {filter.label}
              </button>
            ))}
          </div>
          <div className="inline-flex w-fit rounded-lg border border-bg-tertiary bg-bg-secondary p-1">
            {USER_PRESENCE_FILTERS.map((filter) => (
              <button
                key={filter.value}
                type="button"
                onClick={() => {
                  setPresenceFilter(filter.value);
                  setPage(1);
                }}
                className={cn(
                  "rounded-md px-3 py-1.5 text-xs font-semibold transition-colors",
                  presenceFilter === filter.value
                    ? "bg-bg-tertiary text-text-primary"
                    : "text-text-secondary hover:bg-bg-tertiary hover:text-text-primary",
                )}
              >
                {filter.label}
              </button>
            ))}
          </div>
        </div>
        <p className="text-xs text-text-muted">
          {USER_KIND_FILTERS.find((filter) => filter.value === kind)?.label}
          {" · "}
          {
            USER_ROLE_FILTERS.find((filter) => filter.value === roleFilter)
              ?.label
          }
          {" · "}
          {
            USER_STATUS_FILTERS.find((filter) => filter.value === statusFilter)
              ?.label
          }
          {" · "}
          {
            USER_PRESENCE_FILTERS.find(
              (filter) => filter.value === presenceFilter,
            )?.label
          }{" "}
          {total.toLocaleString()}명
        </p>
      </div>

      {/* 배그 등급으로 추리기 + 평가 도구 */}
      {PUBG_ENABLED && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1">
            <span className="mr-1 whitespace-nowrap text-xs font-semibold text-text-secondary">
              배그 등급
            </span>
            {["", ...tierFilters].map((tier) => (
              <button
                key={tier || "all"}
                type="button"
                onClick={() => {
                  setTierFilter(tier);
                  setPage(1);
                }}
                aria-pressed={tierFilter === tier}
                className={cn(
                  "whitespace-nowrap px-2.5 py-1.5 text-xs font-bold transition-colors",
                  tierFilter === tier
                    ? "bg-accent-primary text-accent-on"
                    : "bg-bg-secondary text-text-secondary hover:text-text-primary",
                )}
              >
                {tier === ""
                  ? "전체"
                  : tier === "none"
                    ? "등급 산정 전"
                    : pubgTierLabel(tier)}
                {tier !== "" && (
                  <span className="ml-1 font-normal opacity-70">
                    {tierCount(tier)}
                  </span>
                )}
              </button>
            ))}
            {differCount > 0 && (
              <span className="ml-2 whitespace-nowrap text-xs text-accent-primary">
                평가와 지금 등급이 다른 계정 {differCount}개
              </span>
            )}
          </div>
          <PubgEvalTools
            addToast={addToast}
            isAdmin={isAdmin}
            busy={evalQuery.isFetching}
            onRefresh={() => evalQuery.refetch()}
          />
        </div>
      )}

      {selectedUsers.length > 0 && (
        <Card className="p-0">
          <CardContent className="flex flex-col gap-3 p-3 lg:flex-row lg:items-center lg:justify-between">
            <div>
              <p className="text-sm font-semibold text-text-primary">
                {selectedUsers.length}명 선택됨
              </p>
              <p className="text-xs text-text-muted">
                현재 페이지에서 권한상 조작 가능한 유저만 선택됩니다.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {isAdmin && (
                <>
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={() => setBulkAction("ban")}
                    disabled={
                      bulkBusy || selectedUsers.every((u) => u.isBanned)
                    }
                  >
                    <Ban className="mr-1 h-3.5 w-3.5" />
                    선택 밴
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={runBulkUnban}
                    disabled={
                      bulkBusy || selectedUsers.every((u) => !u.isBanned)
                    }
                  >
                    밴 해제
                  </Button>
                </>
              )}
              <Button
                size="sm"
                variant="outline"
                onClick={() => setBulkAction("restrict")}
                disabled={
                  bulkBusy || selectedUsers.every((u) => u.isRestricted)
                }
              >
                <AlertTriangle className="mr-1 h-3.5 w-3.5" />
                선택 제재
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={runBulkUnrestrict}
                disabled={
                  bulkBusy || selectedUsers.every((u) => !u.isRestricted)
                }
              >
                제재 해제
              </Button>
              {isAdmin && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={openMessageModal}
                  disabled={bulkBusy}
                >
                  <MessageSquare className="mr-1 h-3.5 w-3.5" />
                  메시지 보내기
                </Button>
              )}
              <Button
                size="sm"
                variant="ghost"
                onClick={clearSelection}
                disabled={bulkBusy}
              >
                선택 해제
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardContent className="p-0">
          {loading ? (
            <div className="flex justify-center py-12">
              <LoadingSpinner />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[680px] text-sm">
                <thead>
                  <tr className="border-b border-bg-tertiary text-text-muted">
                    <th className="w-10 px-4 py-3 text-left font-medium">
                      <input
                        type="checkbox"
                        checked={allVisibleSelected}
                        onChange={toggleSelectAll}
                        disabled={selectableUsers.length === 0}
                        aria-label="현재 페이지 조작 가능 유저 전체 선택"
                        className="h-4 w-4 rounded border-bg-tertiary bg-bg-secondary"
                      />
                    </th>
                    <th className="text-left px-4 py-3 font-medium">유저</th>
                    {LOL_ENABLED && (
                      <th className="text-left px-4 py-3 font-medium">롤 닉</th>
                    )}
                    {PUBG_ENABLED && (
                      <th className="text-left px-4 py-3 font-medium">
                        배그 등급
                      </th>
                    )}
                    <th className="text-left px-4 py-3 font-medium">상태</th>
                    <th className="text-left px-4 py-3 font-medium">신고</th>
                    <th className="text-left px-4 py-3 font-medium">권한</th>
                    <th className="text-left px-4 py-3 font-medium">액션</th>
                  </tr>
                </thead>
                <tbody>
                  {users.length === 0 ? (
                    <tr>
                      <td
                        colSpan={COLUMN_COUNT}
                        className="px-4 py-12 text-center text-sm text-text-muted"
                      >
                        조건에 맞는 {kind === "bots" ? "테스트 봇" : "유저"}가
                        없습니다.
                      </td>
                    </tr>
                  ) : (
                    users.map((u) => {
                      const rowCanModerate = canModerateUser(u);

                      return (
                        <tr
                          key={u.id}
                          className="border-b border-bg-tertiary/50 hover:bg-bg-tertiary/30"
                        >
                          <td className="px-4 py-3">
                            <input
                              type="checkbox"
                              checked={selectedIds.has(u.id)}
                              onChange={() => toggleSelectUser(u.id)}
                              disabled={!rowCanModerate}
                              aria-label={`${u.username} 선택`}
                              className="h-4 w-4 rounded border-bg-tertiary bg-bg-secondary"
                            />
                          </td>
                          <td className="px-4 py-3">
                            <div>
                              <div className="flex flex-wrap items-center gap-1.5">
                                {/* 이름을 누르면 상세 — 폰에선 표 끝의 「상세」 버튼까지 밀어야 했다 */}
                                <button
                                  type="button"
                                  onClick={() => openDetail(u)}
                                  className="font-medium text-text-primary underline-offset-2 hover:text-accent-primary hover:underline"
                                >
                                  {u.username}
                                </button>
                                {u.isBot && (
                                  <Badge
                                    variant="secondary"
                                    className="inline-flex items-center gap-1 text-[10px]"
                                  >
                                    <Bot className="h-3 w-3" />봇
                                  </Badge>
                                )}
                                {(u.streamerProfiles ?? []).some(
                                  (p) => p.isActive,
                                ) && (
                                  <Badge variant="gold" className="text-[10px]">
                                    streamer
                                  </Badge>
                                )}
                                {u.id === currentUserId && (
                                  <span className="text-[10px] text-accent-primary">
                                    (나)
                                  </span>
                                )}
                              </div>
                              <p className="text-xs text-text-muted">
                                {u.email ?? "-"}
                              </p>
                            </div>
                          </td>
                          {LOL_ENABLED && (
                            <td className="px-4 py-3">
                              <RiotAccountsCell accounts={u.riotAccounts} />
                            </td>
                          )}
                          {PUBG_ENABLED && (
                            <td className="px-4 py-3">
                              <PubgTierCell
                                row={evalByUser.get(u.id)}
                                onOpen={() => openDetail(u, "tier")}
                              />
                            </td>
                          )}
                          <td className="px-4 py-3">
                            <div className="flex flex-col gap-1.5">
                              <div className="flex flex-wrap gap-1">
                                {u.isBanned ? (
                                  <Badge
                                    variant="danger"
                                    className="text-[10px]"
                                  >
                                    밴
                                  </Badge>
                                ) : u.isRestricted ? (
                                  <Badge
                                    variant="secondary"
                                    className="text-[10px]"
                                  >
                                    제재
                                  </Badge>
                                ) : (
                                  <Badge
                                    variant="default"
                                    className="text-[10px]"
                                  >
                                    정상
                                  </Badge>
                                )}
                                <Badge
                                  variant={PRESENCE_VARIANTS[u.status]}
                                  className="text-[10px]"
                                >
                                  {PRESENCE_LABELS[u.status]}
                                </Badge>
                              </div>
                              {u.status !== "ONLINE" && u.lastSeenAt && (
                                <span className="text-[10px] text-text-muted">
                                  최근{" "}
                                  {new Date(u.lastSeenAt).toLocaleDateString(
                                    "ko-KR",
                                  )}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-4 py-3 text-text-muted text-xs">
                            {u._count.reportsReceived > 0 ? (
                              <span className="text-red-400 font-medium">
                                {u._count.reportsReceived}건
                              </span>
                            ) : (
                              "없음"
                            )}
                          </td>
                          <td className="px-4 py-3">
                            {/* 권한 변경은 ADMIN만 가능. 매니저에게는 배지로만 표시 */}
                            {!isAdmin || u.id === currentUserId ? (
                              <Badge variant={ROLE_VARIANTS[u.role]}>
                                {ROLE_LABELS[u.role]}
                              </Badge>
                            ) : updatingId === u.id ? (
                              <LoadingSpinner />
                            ) : (
                              <select
                                value={u.role}
                                onChange={(e) =>
                                  handleRoleChange(
                                    u,
                                    e.target.value as UserRole,
                                  )
                                }
                                className="px-2 py-1 rounded bg-bg-tertiary text-text-primary text-xs focus:outline-none cursor-pointer"
                              >
                                <option value="USER">일반</option>
                                <option value="MODERATOR">매니저</option>
                                <option value="ADMIN">관리자</option>
                              </select>
                            )}
                          </td>
                          <td className="px-4 py-3">
                            {rowCanModerate && (
                              <div className="flex gap-1">
                                {/* 밴/밴해제는 ADMIN 전용. 매니저는 제재만 가능 */}
                                {isAdmin &&
                                  (u.isBanned ? (
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      onClick={() => handleUnban(u)}
                                      disabled={updatingId === u.id}
                                    >
                                      <CheckCircle className="h-3.5 w-3.5 mr-1" />
                                      밴해제
                                    </Button>
                                  ) : (
                                    <Button
                                      size="sm"
                                      variant="danger"
                                      onClick={() => setBanModal(u)}
                                    >
                                      <Ban className="h-3.5 w-3.5 mr-1" />밴
                                    </Button>
                                  ))}
                                {u.isRestricted ? (
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() => handleUnrestrict(u)}
                                    disabled={updatingId === u.id}
                                  >
                                    해제
                                  </Button>
                                ) : (
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() => setRestrictModal(u)}
                                  >
                                    <AlertTriangle className="h-3.5 w-3.5 mr-1" />
                                    제재
                                  </Button>
                                )}
                                {/* 계정 삭제 — 관리자만, 다른 관리자는 안 됨(서버도 막는다). 로그인 못 하는 사용자의 탈퇴 요청용 */}
                                {isAdmin && u.role !== "ADMIN" && (
                                  <Button
                                    size="sm"
                                    variant="danger"
                                    onClick={() => setDeleteTarget(u)}
                                  >
                                    삭제
                                  </Button>
                                )}
                              </div>
                            )}
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => openDetail(u)}
                              className="mt-1"
                            >
                              상세
                            </Button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          )}
          <Pagination page={page} totalPages={totalPages} onChange={setPage} />
        </CardContent>
      </Card>

      {bulkAction === "ban" && (
        <Modal
          title={`선택 유저 ${selectedUsers.length}명 밴`}
          onClose={() => setBulkAction(null)}
        >
          <div className="space-y-3">
            <div>
              <label className="block text-xs text-text-muted mb-1">
                사유 *
              </label>
              <div className="flex flex-wrap gap-1.5">
                {BAN_REASONS.map((r) => (
                  <button
                    key={r.value}
                    onClick={() => setBanReasonSelect(r.value)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                      banReasonSelect === r.value
                        ? "bg-red-500/20 text-red-400 border border-red-500/50"
                        : "bg-bg-tertiary text-text-muted hover:text-text-primary"
                    }`}
                  >
                    {r.label}
                  </button>
                ))}
              </div>
              {banReasonSelect === "OTHER" && (
                <input
                  value={banReasonCustom}
                  onChange={(e) => setBanReasonCustom(e.target.value)}
                  placeholder="사유 입력"
                  className="mt-2 w-full px-3 py-2 rounded-lg bg-bg-tertiary text-text-primary text-sm focus:outline-none"
                />
              )}
            </div>
            <div className="rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-300">
              이미 밴된 유저는 건너뛰고, 선택된 조작 가능 유저만 영구 밴합니다.
            </div>
            <Button
              variant="danger"
              onClick={runBulkBan}
              disabled={!banReasonFinal.trim() || bulkBusy}
              className="w-full"
            >
              {bulkBusy ? <LoadingSpinner /> : "선택 유저 밴"}
            </Button>
          </div>
        </Modal>
      )}

      {bulkAction === "restrict" && (
        <Modal
          title={`선택 유저 ${selectedUsers.length}명 제재`}
          onClose={() => setBulkAction(null)}
        >
          <div className="space-y-3">
            <div>
              <label className="block text-xs text-text-muted mb-1">
                제재 종료일 *
              </label>
              <input
                type="datetime-local"
                value={restrictUntil}
                onChange={(e) => setRestrictUntil(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-bg-tertiary text-text-primary text-sm focus:outline-none"
              />
            </div>
            <div className="rounded-lg border border-yellow-500/30 bg-yellow-500/10 p-3 text-xs text-yellow-300">
              이미 제재 중인 유저는 건너뛰고, 선택된 조작 가능 유저만
              제재합니다.
            </div>
            <Button
              variant="primary"
              onClick={runBulkRestrict}
              disabled={!restrictUntil || bulkBusy}
              className="w-full"
            >
              {bulkBusy ? <LoadingSpinner /> : "선택 유저 제재"}
            </Button>
          </div>
        </Modal>
      )}

      {messageOpen && (
        <Modal
          title={`선택 유저 ${selectedUsers.length}명에게 발송`}
          onClose={() => !msgBusy && setMessageOpen(false)}
        >
          <div className="space-y-3">
            {/* 발송 모드: 쪽지(DM) vs 개인 공지(알림) */}
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setMsgMode("dm")}
                className={`flex-1 rounded-lg border px-3 py-2 text-sm font-medium transition-colors ${
                  msgMode === "dm"
                    ? "border-accent-primary bg-accent-primary/15 text-text-primary"
                    : "border-bg-elevated bg-bg-tertiary text-text-muted hover:text-text-primary"
                }`}
              >
                쪽지(DM)
              </button>
              <button
                type="button"
                onClick={() => setMsgMode("notification")}
                className={`flex-1 rounded-lg border px-3 py-2 text-sm font-medium transition-colors ${
                  msgMode === "notification"
                    ? "border-accent-primary bg-accent-primary/15 text-text-primary"
                    : "border-bg-elevated bg-bg-tertiary text-text-muted hover:text-text-primary"
                }`}
              >
                개인 공지(모달+알림)
              </button>
            </div>
            {msgMode === "notification" && (
              <p className="text-xs text-text-muted">
                받는 사람 화면에 모달로 뜨고, 🔔 알림에도 남습니다. 모달에서
                확인하거나 알림을 읽으면 다시 뜨지 않습니다.
              </p>
            )}

            {msgMode === "notification" && (
              <div>
                <label className="block text-xs text-text-muted mb-1">
                  제목 *
                </label>
                <input
                  value={msgTitle}
                  onChange={(e) => setMsgTitle(e.target.value)}
                  maxLength={100}
                  placeholder="공지 제목"
                  className="w-full px-3 py-2 rounded-lg bg-bg-tertiary text-text-primary text-sm focus:outline-none focus:ring-1 focus:ring-accent-primary"
                />
              </div>
            )}

            <div>
              <label className="block text-xs text-text-muted mb-1">
                내용 *
              </label>
              <textarea
                value={msgContent}
                onChange={(e) => setMsgContent(e.target.value)}
                maxLength={2000}
                rows={5}
                placeholder={msgMode === "dm" ? "쪽지 내용" : "공지 내용"}
                className="w-full px-3 py-2 rounded-lg bg-bg-tertiary text-text-primary text-sm resize-none focus:outline-none focus:ring-1 focus:ring-accent-primary"
              />
            </div>

            {msgMode === "notification" && (
              <div>
                <label className="block text-xs text-text-muted mb-1">
                  링크 (선택)
                </label>
                <input
                  value={msgLink}
                  onChange={(e) => setMsgLink(e.target.value)}
                  maxLength={300}
                  placeholder="/community/123 또는 https://..."
                  className="w-full px-3 py-2 rounded-lg bg-bg-tertiary text-text-primary text-sm focus:outline-none focus:ring-1 focus:ring-accent-primary"
                />
              </div>
            )}

            <div className="rounded-lg border border-bg-elevated bg-bg-tertiary p-3 text-xs text-text-muted">
              {msgMode === "dm"
                ? "운영자 계정에서 선택 유저에게 1:1 쪽지로 전송됩니다. DM 받은편지함에 실시간으로 도착합니다."
                : "선택 유저에게 SYSTEM 알림(🔔)으로 전송됩니다. 알림 벨에 실시간으로 표시됩니다."}
            </div>

            <Button
              variant="primary"
              onClick={runSendMessage}
              disabled={
                msgBusy ||
                !msgContent.trim() ||
                (msgMode === "notification" && !msgTitle.trim())
              }
              className="w-full"
            >
              {msgBusy ? (
                <LoadingSpinner />
              ) : (
                <>
                  <MessageSquare className="mr-2 h-4 w-4" />
                  {selectedUsers.length}명에게 발송
                </>
              )}
            </Button>
          </div>
        </Modal>
      )}

      {detailUser && (
        <Modal
          title={`${detailUser.username} 상세`}
          onClose={() => setDetailUser(null)}
          size={PUBG_ENABLED ? "xl" : "lg"}
        >
          <UserDetailContent
            // 다른 사람·다른 탭으로 다시 열면 처음 탭을 새로 잡는다
            key={`${detailUser.id}:${detailTab}`}
            user={detailUser}
            initialTab={detailTab}
            tierPanel={
              !PUBG_ENABLED ? undefined : evalByUser.get(detailUser.id) ? (
                <PubgTierAdjust
                  // 저장 뒤 새로 읽은 값으로 고르기 칸을 다시 맞춘다
                  key={evalQuery.dataUpdatedAt}
                  row={evalByUser.get(detailUser.id)!}
                  addToast={addToast}
                  onChanged={() => void evalQuery.refetch()}
                />
              ) : (
                <p className="py-10 text-center text-sm text-text-muted">
                  {evalQuery.isLoading
                    ? "등급을 불러오는 중…"
                    : "대표 배그 계정이 없어 등급을 정할 수 없습니다."}
                </p>
              )
            }
          />
        </Modal>
      )}

      {deleteTarget && (
        <Modal
          title={`${deleteTarget.username} 계정 삭제`}
          onClose={closeDelete}
        >
          <div className="space-y-3" data-admin-delete-user>
            <p className="break-keep text-sm text-text-secondary">
              회원 탈퇴와 같은 처리예요. 계정과 연결된 데이터가 함께 지워지거나
              끊기고, 되돌리려면 백업에서 복구해야 해요.
            </p>
            <div>
              <label className="mb-1 block text-xs text-text-muted">
                사유 *
              </label>
              <input
                type="text"
                value={deleteReason}
                maxLength={500}
                onChange={(e) => setDeleteReason(e.target.value)}
                placeholder="예: 디스코드 로그인이 안 돼 본인이 삭제 요청"
                className="w-full rounded-lg bg-bg-tertiary px-3 py-2 text-sm text-text-primary focus:outline-none focus:ring-1 focus:ring-accent-primary"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-text-muted">
                확인 — 닉네임{" "}
                <b className="text-text-primary">{deleteTarget.username}</b> 을
                그대로 입력하세요
              </label>
              <input
                type="text"
                value={deleteConfirm}
                onChange={(e) => setDeleteConfirm(e.target.value)}
                aria-label="확인 닉네임"
                className="w-full rounded-lg bg-bg-tertiary px-3 py-2 text-sm text-text-primary focus:outline-none focus:ring-1 focus:ring-red-500"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={closeDelete}>
                취소
              </Button>
              <Button
                variant="danger"
                onClick={handleDelete}
                disabled={
                  deleting ||
                  !deleteReason.trim() ||
                  deleteConfirm.trim() !== deleteTarget.username
                }
              >
                {deleting ? "삭제하는 중…" : "계정 삭제"}
              </Button>
            </div>
          </div>
        </Modal>
      )}

      {/* 밴 모달 */}
      {banModal && (
        <Modal title={`${banModal.username} 밴`} onClose={resetBanForm}>
          <div className="space-y-3">
            <div>
              <label className="block text-xs text-text-muted mb-1">
                사유 *
              </label>
              <div className="flex flex-wrap gap-1.5">
                {BAN_REASONS.map((r) => (
                  <button
                    key={r.value}
                    onClick={() => setBanReasonSelect(r.value)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                      banReasonSelect === r.value
                        ? "bg-red-500/20 text-red-400 border border-red-500/50"
                        : "bg-bg-tertiary text-text-muted hover:text-text-primary"
                    }`}
                  >
                    {r.label}
                  </button>
                ))}
              </div>
              {banReasonSelect === "OTHER" && (
                <input
                  type="text"
                  value={banReasonCustom}
                  onChange={(e) => setBanReasonCustom(e.target.value)}
                  placeholder="사유를 직접 입력하세요"
                  className="w-full mt-2 px-3 py-2 rounded-lg bg-bg-tertiary text-text-primary text-sm focus:outline-none focus:ring-1 focus:ring-accent-primary"
                />
              )}
            </div>
            <p className="text-xs text-red-400">영구 밴이 적용됩니다.</p>
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={resetBanForm}>
                취소
              </Button>
              <Button
                variant="danger"
                onClick={handleBan}
                disabled={!banReasonFinal.trim()}
              >
                영구 밴 적용
              </Button>
            </div>
          </div>
        </Modal>
      )}

      {/* 제재 모달 */}
      {restrictModal && (
        <Modal
          title={`${restrictModal.username} 제재`}
          onClose={() => {
            setRestrictModal(null);
            setRestrictUntil("");
          }}
        >
          <div className="space-y-3">
            <div>
              <label className="block text-xs text-text-muted mb-1">
                제재 만료일 *
              </label>
              <input
                type="datetime-local"
                value={restrictUntil}
                onChange={(e) => setRestrictUntil(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-bg-tertiary text-text-primary text-sm focus:outline-none focus:ring-1 focus:ring-accent-primary"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button
                variant="outline"
                onClick={() => {
                  setRestrictModal(null);
                  setRestrictUntil("");
                }}
              >
                취소
              </Button>
              <Button
                variant="danger"
                onClick={handleRestrict}
                disabled={!restrictUntil}
              >
                제재 적용
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
