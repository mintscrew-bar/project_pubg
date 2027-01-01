"use client";

import { UserAvatarDecoration } from "@/components/cosmetics/UserAvatarDecoration";
import { UserName } from "@/components/cosmetics/UserName";
import { useQuery } from "@tanstack/react-query";
import {
  friendActivity,
  friendRank,
  TONE_DOT,
  TONE_TEXT,
} from "./friend-activity";
import { useDesktopMode } from "@/hooks/useDesktopMode";
import { useDesktopBridge } from "@/hooks/useDesktopBridge";
import { lcuStatusLabel } from "@/components/desktop-shell/lcu-status-label";
import {
  useState,
  useEffect,
  useRef,
  useCallback,
  type DragEvent,
} from "react";
import { useRouter } from "next/navigation";
import {
  X,
  Search,
  UserPlus,
  Users,
  ChevronDown,
  ChevronRight,
  MessageCircle,
  User,
  Tag,
  FileText,
  FolderOpen,
  FolderPlus,
  Trash2,
  ExternalLink,
  Edit3,
  Plus,
  Check,
  Clock,
  UserCheck,
  Sword,
  ArrowDownAZ,
} from "lucide-react";
import { statsApi, friendApi, dmApi, clanApi } from "@/lib/api-client";
import { clanGameFromLocation } from "@/lib/clan-game";
import {
  useFriendStore,
  type Friendship,
  type FriendCategory,
} from "@/stores/friend-store";
import { usePresenceStore } from "@/stores/presence-store";
import { useLobbyStore } from "@/stores/lobby-store";
import { useAuthStore } from "@/stores/auth-store";
import { useToast } from "@/components/ui/Toast";
import { Avatar, StatusIndicator } from "@/components/ui";
import { useDmStore } from "@/stores/dm-store";
import { connectDmSocket, dmSocketHelpers } from "@/lib/socket-client";
import { Shield } from "lucide-react";
import { roomPath } from "@/lib/room-links";

// ─── Types ────────────────────────────────────────────────────────────────────
type ModalState =
  | { type: "nickname"; friendship: Friendship }
  | { type: "memo"; friendship: Friendship }
  | { type: "category"; friendship: Friendship }
  | { type: "addCategory" }
  | { type: "addFriend" }
  | {
      type: "joinRoom";
      roomId: string;
      roomName: string;
      isPrivate: boolean;
      // 로비 경로가 게임별로 갈린다. 프레즌스가 게임을 안 실어 보내면 기본 게임으로 떨어진다.
      gameTitle?: "LOL" | "PUBG";
    };

interface CtxState {
  x: number;
  y: number;
  friendship: Friendship;
  friendId: string;
}

// ─── Context Menu ─────────────────────────────────────────────────────────────
function ContextMenu({
  ctx,
  onClose,
  onProfile,
  onNickname,
  onMemo,
  onCategory,
  onRemove,
  onInvite,
  onJoin,
}: {
  ctx: CtxState;
  onClose: () => void;
  onProfile: () => void;
  onNickname: () => void;
  onMemo: () => void;
  onCategory: () => void;
  onRemove: () => void;
  onInvite: (() => void) | null;
  onJoin: (() => void) | null;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const down = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("mousedown", down);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("mousedown", down);
      document.removeEventListener("keydown", key);
    };
  }, [onClose]);

  // Clamp to viewport
  const [pos, setPos] = useState({ left: ctx.x, top: ctx.y });
  useEffect(() => {
    if (!ref.current) return;
    const { width, height } = ref.current.getBoundingClientRect();
    setPos({
      left: Math.min(ctx.x, window.innerWidth - width - 8),
      top: Math.min(ctx.y, window.innerHeight - height - 8),
    });
  }, [ctx.x, ctx.y]);

  // 메뉴 한 줄 — 컴포넌트가 아니라 그리기 함수(이 안에서 컴포넌트를 만들면 다시 그릴
  // 때마다 새 컴포넌트가 된다, react-hooks/static-components)
  const item = (
    Icon: React.ElementType,
    label: string,
    onClick: () => void,
    danger = false,
  ) => (
    <button
      className={`w-full flex items-center gap-2.5 px-3 py-2 text-sm transition-colors text-left hover:bg-bg-elevated ${
        danger ? "text-accent-danger" : "text-text-primary"
      }`}
      onClick={() => {
        onClick();
        onClose();
      }}
    >
      <Icon className="w-4 h-4 flex-shrink-0 text-text-tertiary" />
      {label}
    </button>
  );

  return (
    <div
      ref={ref}
      style={{ position: "fixed", left: pos.left, top: pos.top, zIndex: 9999 }}
      className="bg-bg-secondary border border-bg-tertiary rounded-lg shadow-2xl min-w-[180px] py-1 overflow-hidden"
    >
      {item(User, "프로필 보기", onProfile)}
      <div className="border-t border-bg-tertiary my-1" />
      {item(Tag, "별명 설정", onNickname)}
      {item(FileText, "메모", onMemo)}
      {item(FolderOpen, "카테고리 변경", onCategory)}
      {(onInvite || onJoin) && (
        <div className="border-t border-bg-tertiary my-1" />
      )}
      {onInvite && item(Sword, "게임 초대하기", onInvite)}
      {onJoin && item(ExternalLink, "게임 참가하기", onJoin)}
      <div className="border-t border-bg-tertiary my-1" />
      {item(Trash2, "친구 삭제", onRemove, true)}
    </div>
  );
}

// ─── Hover Tooltip ────────────────────────────────────────────────────────────
function HoverTooltip({
  friendship,
  friendId,
  username,
}: {
  friendship: Friendship;
  friendId: string;
  username: string; // display name (nickname or real)
}) {
  const getFriendStatus = usePresenceStore((s) => s.getFriendStatus);
  const getMeta = useFriendStore((s) => s.getMeta);
  const meta = getMeta(friendId);
  const status = getFriendStatus(friendId);

  return (
    <div
      className="absolute right-full mr-2 top-0 z-50 bg-bg-secondary border border-bg-tertiary rounded-xl shadow-2xl p-3 w-52 pointer-events-none"
      style={{ minWidth: 200 }}
    >
      <div className="flex items-center gap-3 mb-2">
        <UserAvatarDecoration userId={friendId} size={40}>
          <Avatar
            src={friendship.friend?.avatar || friendship.user.avatar}
            alt={username}
            fallback={username}
            size="md"
          />
        </UserAvatarDecoration>
        <div className="min-w-0">
          <p className="font-semibold text-text-primary text-sm truncate">
            <UserName userId={friendId}>{username}</UserName>
          </p>
          {meta.nickname && (
            <p className="text-xs text-text-tertiary truncate">
              ({friendship.friend?.username || friendship.user.username})
            </p>
          )}
        </div>
      </div>
      <StatusIndicator
        status={status?.status || "OFFLINE"}
        size="sm"
        showLabel
      />
      {meta.memo && (
        <p className="mt-2 text-xs text-text-secondary bg-bg-tertiary/60 rounded p-1.5 line-clamp-2">
          {meta.memo}
        </p>
      )}
    </div>
  );
}

// ─── Friend Item ─────────────────────────────────────────────────────────────
function FriendItem({
  friendship,
  currentUserId,
  onContextMenu,
  dragging,
  dragOver,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDrop,
  onOpenDm,
}: {
  friendship: Friendship;
  currentUserId: string;
  onContextMenu: (e: React.MouseEvent, f: Friendship) => void;
  dragging: boolean;
  dragOver: boolean;
  onDragStart: () => void;
  onDragEnd: () => void;
  onDragOver: (e: DragEvent) => void;
  onDrop: (e: DragEvent) => void;
  onOpenDm: (userId: string) => void;
}) {
  const router = useRouter();
  const desktop = useDesktopMode();
  const room = useLobbyStore((s) => s.room);
  const inviteFriendToRoom = useFriendStore((s) => s.inviteFriendToRoom);
  const { addToast } = useToast();
  const [joining, setJoining] = useState(false);
  const [inviting, setInviting] = useState(false);
  const getDisplayName = useFriendStore((s) => s.getDisplayName);
  const statuses = usePresenceStore((s) => s.friendStatuses);
  const unreadCounts = useDmStore((s) => s.unreadCounts);

  const friendUser =
    friendship.userId === currentUserId ? friendship.friend : friendship.user;
  const displayName = getDisplayName(friendUser.id, friendUser.username);
  const status = statuses.get(friendUser.id);
  const online = status?.status === "ONLINE" || status?.status === "AWAY";
  const inRoom = online && !!status?.currentRoomId;
  // 상태 줄 — 롤 활동(게임 중·밴픽 중) > 방 > 접속
  const activity = friendActivity(status);
  const canInvite =
    online &&
    room?.status === "WAITING" &&
    !inRoom &&
    (room.allowSpectators !== false ||
      room.participants.filter((p) => p.role !== "SPECTATOR").length <
        room.maxParticipants);
  const unread = unreadCounts[friendUser.id] ?? 0;
  const [hovered, setHovered] = useState(false);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  useEffect(() => () => clearTimeout(hoverTimer.current), []);

  const handleMouseEnter = () => {
    hoverTimer.current = setTimeout(() => setHovered(true), 400);
  };
  const handleMouseLeave = () => {
    clearTimeout(hoverTimer.current);
    setHovered(false);
  };

  return (
    <div
      draggable
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = "move";
        onDragStart();
      }}
      onDragEnd={onDragEnd}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      onContextMenu={(e) => {
        e.preventDefault();
        onContextMenu(e, friendship);
      }}
      onClick={() => onOpenDm(friendUser.id)}
      tabIndex={0}
      role="button"
      aria-label={`${displayName}님과 대화`}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpenDm(friendUser.id);
        }
      }}
      className={`relative flex items-center gap-2.5 px-3 py-2 rounded-lg cursor-pointer transition-colors group select-none
        ${dragging ? "opacity-40" : ""} ${desktop && !online ? "opacity-50" : ""}
        ${dragOver ? "bg-accent-primary/10 border border-dashed border-accent-primary/40" : "hover:bg-bg-elevated"}
      `}
    >
      {/* Avatar */}
      <div className="relative flex-shrink-0">
        {unread > 0 && (
          <span className="absolute -top-1 -right-1 z-10 min-w-[16px] h-4 px-1 flex items-center justify-center bg-accent-danger text-white text-[9px] font-bold rounded-full leading-none">
            {unread > 99 ? "99+" : unread}
          </span>
        )}
        <UserAvatarDecoration userId={friendUser.id} size={32}>
          <Avatar
            src={friendUser.avatar}
            alt={displayName}
            fallback={displayName}
            size="sm"
          />
        </UserAvatarDecoration>
        <span
          className={`absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full border-2 border-bg-secondary
            ${TONE_DOT[activity.tone]}
          `}
        />
      </div>

      {/* Name */}
      <div className="flex-1 min-w-0">
        <p className="text-sm font-medium text-text-primary truncate">
          <UserName userId={friendUser.id}>{displayName}</UserName>
        </p>
        <p className={`text-xs truncate ${TONE_TEXT[activity.tone]}`}>
          {activity.text}
        </p>
      </div>

      {/* Hover action button */}
      {desktop ? (
        <div className="flex shrink-0 gap-1 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100">
          {(inRoom || canInvite) && (
            <button
              type="button"
              disabled={inviting}
              className="rounded-md bg-accent-primary/15 px-2 py-1 text-[11px] font-semibold text-accent-primary disabled:opacity-50"
              onClick={async (e) => {
                e.stopPropagation();
                if (inRoom) {
                  setJoining(true);
                  return;
                }
                if (!room || inviting) return;
                setInviting(true);
                try {
                  await inviteFriendToRoom(room.id, friendUser.id);
                  addToast("게임 초대를 보냈습니다.", "success");
                } catch {
                  addToast("초대를 보내지 못했습니다.", "error");
                } finally {
                  setInviting(false);
                }
              }}
            >
              {inRoom ? "보기" : inviting ? "전송 중" : "초대"}
            </button>
          )}
          <button
            type="button"
            title="대화"
            aria-label={`${displayName}님에게 DM`}
            className="rounded-md bg-bg-tertiary p-1.5 text-text-secondary"
            onClick={(e) => {
              e.stopPropagation();
              onOpenDm(friendUser.id);
            }}
          >
            <MessageCircle className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : (
        <button
          className="opacity-0 group-hover:opacity-100 transition-opacity p-1.5 rounded hover:bg-bg-tertiary"
          onClick={(e) => {
            e.stopPropagation();
            router.push(`/users/${friendUser.id}`);
          }}
          title="프로필"
        >
          <ExternalLink className="w-4 h-4 text-text-tertiary" />
        </button>
      )}
      {joining && status?.currentRoomId && (
        <div onClick={(e) => e.stopPropagation()}>
          <JoinRoomModal
            roomId={status.currentRoomId}
            roomName={status.currentRoomName ?? "친구의 방"}
            isPrivate={status.currentRoomIsPrivate ?? false}
            gameTitle={status.currentRoomGameTitle ?? undefined}
            onClose={() => setJoining(false)}
          />
        </div>
      )}

      {/* Hover tooltip */}
      {hovered && (
        <HoverTooltip
          friendship={friendship}
          friendId={friendUser.id}
          username={displayName}
        />
      )}
    </div>
  );
}

// ─── Category Section ─────────────────────────────────────────────────────────
function CategorySection({
  label,
  categoryId,
  friends,
  currentUserId,
  onContextMenu,
  dragFriendId,
  dragOverCategoryId,
  setDragFriendId,
  setDragOverCategoryId,
  onDropToCategory,
  canRename,
  canDelete,
  onRename,
  onDelete,
  onOpenDm,
  sortByName = false,
}: {
  label: string;
  categoryId: string | null;
  friends: Friendship[];
  currentUserId: string;
  onContextMenu: (e: React.MouseEvent, f: Friendship) => void;
  dragFriendId: string | null;
  dragOverCategoryId: string | null;
  setDragFriendId: (id: string | null) => void;
  setDragOverCategoryId: (id: string | null) => void;
  onDropToCategory: (friendId: string, categoryId: string | null) => void;
  canRename: boolean;
  canDelete: boolean;
  onRename?: () => void;
  onDelete?: () => void;
  onOpenDm: (userId: string) => void;
  sortByName?: boolean;
}) {
  const {
    toggleCategoryCollapse,
    toggleUncategorizedCollapse,
    uncategorizedCollapsed,
    categories,
  } = useFriendStore();
  const statuses = usePresenceStore((s) => s.friendStatuses);
  const cat = categories.find((c) => c.id === categoryId);
  // 커스텀 카테고리는 categories 배열에서 접기 상태 조회, 미분류("전체")는 별도 상태 사용
  const isCollapsed = categoryId
    ? (cat?.isCollapsed ?? false)
    : uncategorizedCollapsed;

  const sectionDragOver =
    dragOverCategoryId === (categoryId ?? "uncategorized");

  // 온라인 친구 수 계산
  const onlineCount = friends.filter((f) => {
    const friendUser = f.userId === currentUserId ? f.friend : f.user;
    const status = statuses.get(friendUser.id);
    return status?.status === "ONLINE" || status?.status === "AWAY";
  }).length;
  const sortedFriends = [...friends].sort((a, b) => {
    const left = a.userId === currentUserId ? a.friend : a.user;
    const right = b.userId === currentUserId ? b.friend : b.user;
    // 게임 중 → 밴픽 중 → 방 → 온라인 → 자리비움 → 오프라인
    const rank = (id: string) => friendRank(statuses.get(id));
    return (
      (!sortByName && rank(left.id) - rank(right.id)) ||
      left.username.localeCompare(right.username, "ko")
    );
  });

  return (
    <div
      className={`mb-1 transition-colors ${sectionDragOver ? "bg-accent-primary/5 rounded-lg" : ""}`}
    >
      {/* Header */}
      <div
        className="flex items-center gap-1 px-2 py-1 group"
        onDragOver={(e) => {
          e.preventDefault();
          setDragOverCategoryId(categoryId ?? "uncategorized");
        }}
        onDrop={(e) => {
          e.preventDefault();
          if (dragFriendId) onDropToCategory(dragFriendId, categoryId);
          setDragOverCategoryId(null);
        }}
        onDragLeave={() => setDragOverCategoryId(null)}
      >
        <button
          className="flex items-center gap-1 flex-1 min-w-0"
          onClick={() =>
            categoryId
              ? toggleCategoryCollapse(categoryId)
              : toggleUncategorizedCollapse()
          }
        >
          {isCollapsed ? (
            <ChevronRight className="w-3.5 h-3.5 text-text-tertiary flex-shrink-0" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5 text-text-tertiary flex-shrink-0" />
          )}
          <span className="text-xs font-semibold text-text-tertiary uppercase tracking-wider truncate">
            {label}{" "}
            <span className="normal-case tracking-normal">
              (
              <span className={onlineCount > 0 ? "text-accent-success" : ""}>
                {onlineCount}
              </span>
              /{friends.length})
            </span>
          </span>
        </button>
        {canRename && (
          <button
            className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-bg-elevated transition-opacity"
            onClick={onRename}
            title="이름 변경"
          >
            <Edit3 className="w-3.5 h-3.5 text-text-tertiary" />
          </button>
        )}
        {canDelete && (
          <button
            className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-bg-elevated transition-opacity"
            onClick={onDelete}
            title="카테고리 삭제"
          >
            <Trash2 className="w-3.5 h-3.5 text-text-tertiary" />
          </button>
        )}
      </div>

      {/* Friends */}
      {!isCollapsed && (
        <div className="space-y-0.5 px-1">
          {sortedFriends.map((f) => {
            const friendUser = f.userId === currentUserId ? f.friend : f.user;
            return (
              <FriendItem
                key={f.id}
                friendship={f}
                currentUserId={currentUserId}
                onContextMenu={onContextMenu}
                dragging={dragFriendId === friendUser.id}
                dragOver={false}
                onDragStart={() => setDragFriendId(friendUser.id)}
                onDragEnd={() => {
                  setDragFriendId(null);
                  setDragOverCategoryId(null);
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOverCategoryId(categoryId ?? "uncategorized");
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  if (dragFriendId) onDropToCategory(dragFriendId, categoryId);
                  setDragFriendId(null);
                  setDragOverCategoryId(null);
                }}
                onOpenDm={onOpenDm}
              />
            );
          })}
          {friends.length === 0 && (
            <p className="text-xs text-text-tertiary px-2 py-1 italic">
              비어있음 — 친구를 드래그하여 추가
            </p>
          )}
        </div>
      )}
    </div>
  );
}

// ─── Inline Modals ────────────────────────────────────────────────────────────
function InlineModal({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className="fixed inset-0 z-[9998] flex items-center justify-center">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="relative z-10 bg-bg-secondary border border-bg-tertiary rounded-xl shadow-2xl w-80 p-4">
        <div className="flex items-center justify-between mb-3">
          <h3 className="font-semibold text-text-primary text-sm">{title}</h3>
          <button
            onClick={onClose}
            className="p-1 rounded hover:bg-bg-elevated"
          >
            <X className="w-4 h-4 text-text-tertiary" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

function NicknameModal({
  friendship,
  friendId,
  onClose,
}: {
  friendship: Friendship;
  friendId: string;
  onClose: () => void;
}) {
  const { setNickname, getMeta, getDisplayName } = useFriendStore();
  const friendUser = friendship.friend ?? friendship.user;
  const currentNickname = getMeta(friendId).nickname ?? "";
  const [value, setValue] = useState(currentNickname);

  const handleSave = () => {
    setNickname(friendId, value.trim());
    onClose();
  };

  return (
    <InlineModal title={`별명 설정 — ${friendUser.username}`} onClose={onClose}>
      <p className="text-xs text-text-tertiary mb-2">
        나에게만 표시되는 별명입니다.
      </p>
      <input
        autoFocus
        className="w-full input text-sm mb-3"
        placeholder={friendUser.username}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") handleSave();
        }}
        maxLength={20}
      />
      <div className="flex gap-2 justify-end">
        <button
          className="px-3 py-1.5 text-sm bg-bg-tertiary hover:bg-bg-elevated rounded-lg"
          onClick={onClose}
        >
          취소
        </button>
        <button
          className="px-3 py-1.5 text-sm bg-accent-primary text-accent-on rounded-lg hover:bg-accent-hover"
          onClick={handleSave}
        >
          저장
        </button>
      </div>
    </InlineModal>
  );
}

function MemoModal({
  friendship,
  friendId,
  onClose,
}: {
  friendship: Friendship;
  friendId: string;
  onClose: () => void;
}) {
  const { setMemo, getMeta } = useFriendStore();
  const friendUser = friendship.friend ?? friendship.user;
  const current = getMeta(friendId).memo ?? "";
  const [value, setValue] = useState(current);

  const handleSave = () => {
    setMemo(friendId, value.trim());
    onClose();
  };

  return (
    <InlineModal title={`메모 — ${friendUser.username}`} onClose={onClose}>
      <p className="text-xs text-text-tertiary mb-2">
        나만 볼 수 있는 메모입니다.
      </p>
      <textarea
        autoFocus
        className="w-full input text-sm mb-3 resize-none h-24"
        placeholder="메모를 입력하세요..."
        value={value}
        onChange={(e) => setValue(e.target.value)}
        maxLength={200}
      />
      <p className="text-xs text-text-tertiary text-right mb-2">
        {value.length}/200
      </p>
      <div className="flex gap-2 justify-end">
        <button
          className="px-3 py-1.5 text-sm bg-bg-tertiary hover:bg-bg-elevated rounded-lg"
          onClick={onClose}
        >
          취소
        </button>
        <button
          className="px-3 py-1.5 text-sm bg-accent-primary text-accent-on rounded-lg hover:bg-accent-hover"
          onClick={handleSave}
        >
          저장
        </button>
      </div>
    </InlineModal>
  );
}

function CategoryPickerModal({
  friendship,
  friendId,
  onClose,
}: {
  friendship: Friendship;
  friendId: string;
  onClose: () => void;
}) {
  const { categories, setFriendCategory, getMeta, addCategory } =
    useFriendStore();
  const current = getMeta(friendId).categoryId;
  const [newCatName, setNewCatName] = useState("");
  const [showNew, setShowNew] = useState(false);

  const friendUser = friendship.friend ?? friendship.user;

  const handlePick = (catId: string | null) => {
    setFriendCategory(friendId, catId);
    onClose();
  };

  const handleNewCat = () => {
    if (!newCatName.trim()) return;
    const id = addCategory(newCatName.trim());
    setFriendCategory(friendId, id);
    onClose();
  };

  return (
    <InlineModal
      title={`카테고리 변경 — ${friendUser.username}`}
      onClose={onClose}
    >
      <div className="space-y-1 mb-3">
        <button
          className={`w-full text-left px-3 py-2 rounded-lg text-sm transition-colors flex items-center justify-between ${!current ? "bg-accent-primary/10 text-accent-primary" : "hover:bg-bg-elevated text-text-primary"}`}
          onClick={() => handlePick(null)}
        >
          미분류
          {!current && <Check className="w-4 h-4" />}
        </button>
        {categories.map((cat) => (
          <button
            key={cat.id}
            className={`w-full text-left px-3 py-2 rounded-lg text-sm transition-colors flex items-center justify-between ${current === cat.id ? "bg-accent-primary/10 text-accent-primary" : "hover:bg-bg-elevated text-text-primary"}`}
            onClick={() => handlePick(cat.id)}
          >
            {cat.name}
            {current === cat.id && <Check className="w-4 h-4" />}
          </button>
        ))}
      </div>
      {showNew ? (
        <div className="flex gap-2">
          <input
            autoFocus
            className="flex-1 input text-sm"
            placeholder="새 카테고리 이름"
            value={newCatName}
            onChange={(e) => setNewCatName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleNewCat();
            }}
            maxLength={20}
          />
          <button
            className="px-2 py-1.5 text-sm bg-accent-primary text-accent-on rounded-lg"
            onClick={handleNewCat}
          >
            <Check className="w-4 h-4" />
          </button>
        </div>
      ) : (
        <button
          className="w-full flex items-center gap-2 px-3 py-2 text-sm text-text-secondary hover:bg-bg-elevated rounded-lg transition-colors"
          onClick={() => setShowNew(true)}
        >
          <Plus className="w-4 h-4" />새 카테고리 만들기
        </button>
      )}
    </InlineModal>
  );
}

function AddFriendModal({ onClose }: { onClose: () => void }) {
  const { addToast } = useToast();
  const { fetchFriends } = useFriendStore();
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [sentIds, setSentIds] = useState<Set<string>>(new Set());
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );

  // 400ms debounce
  useEffect(() => {
    clearTimeout(debounceTimer.current);
    debounceTimer.current = setTimeout(() => setDebouncedQuery(query), 400);
    return () => clearTimeout(debounceTimer.current);
  }, [query]);

  const { data: results = [], isFetching: searching } = useQuery<
    { id: string; username: string; avatar: string | null }[]
  >({
    queryKey: ["friendSearch", debouncedQuery],
    queryFn: async () => {
      const data = await statsApi.searchUsers(debouncedQuery.trim(), 8);
      return Array.isArray(data) ? data : (data?.users ?? []);
    },
    staleTime: 60 * 1000,
    enabled: debouncedQuery.trim().length >= 2,
  });

  const handleSend = async (userId: string) => {
    try {
      await friendApi.sendRequest(userId);
      setSentIds((prev) => new Set(prev).add(userId));
      addToast("친구 요청을 보냈습니다!", "success");
      fetchFriends();
    } catch (e: any) {
      addToast(
        e?.response?.data?.message ?? "친구 요청에 실패했습니다.",
        "error",
      );
    }
  };

  return (
    <InlineModal title="친구 추가" onClose={onClose}>
      <div className="relative mb-3">
        <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-text-tertiary" />
        <input
          autoFocus
          className="w-full input text-sm pl-8"
          placeholder="유저명으로 검색..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <div className="space-y-1 min-h-[60px] max-h-52 overflow-y-auto">
        {searching && (
          <div className="flex items-center justify-center py-4">
            <div className="w-4 h-4 border-2 border-accent-primary/30 border-t-accent-primary rounded-full animate-spin" />
          </div>
        )}
        {!searching && query.trim().length >= 2 && results.length === 0 && (
          <p className="text-sm text-text-tertiary text-center py-3">
            검색 결과가 없습니다.
          </p>
        )}
        {!searching && query.trim().length < 2 && (
          <p className="text-xs text-text-tertiary text-center py-3">
            두 글자 이상 입력하세요.
          </p>
        )}
        {!searching &&
          results.map((u) => (
            <div
              key={u.id}
              className="flex items-center gap-2.5 px-2 py-1.5 rounded-lg hover:bg-bg-tertiary transition-colors"
            >
              <UserAvatarDecoration userId={u.id} size={32}>
                <Avatar
                  src={u.avatar}
                  alt={u.username}
                  fallback={u.username}
                  size="sm"
                />
              </UserAvatarDecoration>
              <span className="flex-1 text-sm text-text-primary truncate">
                <UserName userId={u.id}>{u.username}</UserName>
              </span>
              <button
                disabled={sentIds.has(u.id)}
                onClick={() => handleSend(u.id)}
                className={`flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium transition-colors flex-shrink-0 ${
                  sentIds.has(u.id)
                    ? "bg-bg-tertiary text-text-tertiary cursor-default"
                    : "bg-accent-primary text-accent-on hover:bg-accent-hover"
                }`}
              >
                {sentIds.has(u.id) ? (
                  <>
                    <Check className="w-3 h-3" /> 요청됨
                  </>
                ) : (
                  <>
                    <UserPlus className="w-3 h-3" /> 추가
                  </>
                )}
              </button>
            </div>
          ))}
      </div>
    </InlineModal>
  );
}

function AddCategoryModal({ onClose }: { onClose: () => void }) {
  const { addCategory } = useFriendStore();
  const [name, setName] = useState("");

  const handleAdd = () => {
    if (!name.trim()) return;
    addCategory(name.trim());
    onClose();
  };

  return (
    <InlineModal title="카테고리 추가" onClose={onClose}>
      <input
        autoFocus
        className="w-full input text-sm mb-3"
        placeholder="카테고리 이름"
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") handleAdd();
        }}
        maxLength={20}
      />
      <div className="flex gap-2 justify-end">
        <button
          className="px-3 py-1.5 text-sm bg-bg-tertiary hover:bg-bg-elevated rounded-lg"
          onClick={onClose}
        >
          취소
        </button>
        <button
          className="px-3 py-1.5 text-sm bg-accent-primary text-accent-on rounded-lg hover:bg-accent-hover"
          onClick={handleAdd}
        >
          추가
        </button>
      </div>
    </InlineModal>
  );
}

function RenameCategoryModal({
  categoryId,
  currentName,
  onClose,
}: {
  categoryId: string;
  currentName: string;
  onClose: () => void;
}) {
  const { renameCategory } = useFriendStore();
  const [name, setName] = useState(currentName);

  const handleSave = () => {
    if (!name.trim()) return;
    renameCategory(categoryId, name.trim());
    onClose();
  };

  return (
    <InlineModal title="카테고리 이름 변경" onClose={onClose}>
      <input
        autoFocus
        className="w-full input text-sm mb-3"
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") handleSave();
        }}
        maxLength={20}
      />
      <div className="flex gap-2 justify-end">
        <button
          className="px-3 py-1.5 text-sm bg-bg-tertiary hover:bg-bg-elevated rounded-lg"
          onClick={onClose}
        >
          취소
        </button>
        <button
          className="px-3 py-1.5 text-sm bg-accent-primary text-accent-on rounded-lg hover:bg-accent-hover"
          onClick={handleSave}
        >
          저장
        </button>
      </div>
    </InlineModal>
  );
}

function ConfirmModal({
  title,
  message,
  confirmLabel = "삭제",
  onConfirm,
  onClose,
}: {
  title: string;
  message: string;
  confirmLabel?: string;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <InlineModal title={title} onClose={onClose}>
      <p className="text-sm text-text-secondary mb-4">{message}</p>
      <div className="flex gap-2 justify-end">
        <button
          className="px-3 py-1.5 text-sm bg-bg-tertiary hover:bg-bg-elevated rounded-lg text-text-primary transition-colors"
          onClick={onClose}
        >
          취소
        </button>
        <button
          className="px-3 py-1.5 text-sm bg-accent-danger text-white rounded-lg hover:bg-accent-danger/80 transition-colors"
          onClick={() => {
            onConfirm();
            onClose();
          }}
        >
          {confirmLabel}
        </button>
      </div>
    </InlineModal>
  );
}

/** 친구(또는 클랜원)가 있는 방 보기·참가 — 앱 클랜 홈 멤버 칸도 쓴다 */
export function JoinRoomModal({
  roomId,
  roomName,
  isPrivate,
  gameTitle,
  onClose,
}: {
  roomId: string;
  roomName: string;
  isPrivate: boolean;
  gameTitle?: "LOL" | "PUBG";
  onClose: () => void;
}) {
  const router = useRouter();
  const { addToast } = useToast();
  const [password, setPassword] = useState("");

  const handleJoin = () => {
    if (isPrivate && !password.trim()) {
      addToast("비밀번호를 입력해주세요.", "error");
      return;
    }
    const url = `${roomPath({ id: roomId, gameTitle })}${isPrivate && password ? `?password=${encodeURIComponent(password)}` : ""}`;
    router.push(url);
    onClose();
  };

  return (
    <InlineModal title={`게임 참가 — ${roomName}`} onClose={onClose}>
      {isPrivate && (
        <>
          <p className="text-xs text-text-tertiary mb-2">
            비공개 방입니다. 비밀번호를 입력하세요.
          </p>
          <input
            autoFocus
            type="password"
            className="w-full input text-sm mb-3"
            placeholder="비밀번호"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleJoin();
            }}
          />
        </>
      )}
      <div className="flex gap-2 justify-end">
        <button
          className="px-3 py-1.5 text-sm bg-bg-tertiary hover:bg-bg-elevated rounded-lg"
          onClick={onClose}
        >
          취소
        </button>
        <button
          className="px-3 py-1.5 text-sm bg-accent-primary text-accent-on rounded-lg hover:bg-accent-hover"
          onClick={handleJoin}
        >
          참가
        </button>
      </div>
    </InlineModal>
  );
}

// ─── Conversation List (최근 대화) ──────────────────────────────────────────────
function ConversationList({
  conversations,
  onFetchConversations,
  onOpenChat,
  getDisplayName,
}: {
  conversations: import("@/stores/dm-store").ConversationSummary[];
  onFetchConversations: () => void;
  onOpenChat: (userId: string) => void;
  getDisplayName: (friendId: string, username: string) => string;
}) {
  // 처음 열 때 한 번만 대화 목록을 불러온다. 부모가 그릴 때마다 새 함수를 넘겨서
  // 의존성만으로는 매번 다시 부르게 되므로 "불렀는지" 를 ref 로 기억한다
  // (예전엔 상태로 기억해 효과 안에서 setState — react-hooks/set-state-in-effect).
  const fetchedRef = useRef(false);

  useEffect(() => {
    if (fetchedRef.current) return;
    fetchedRef.current = true;
    onFetchConversations();
  }, [onFetchConversations]);

  const formatTime = (iso: string) => {
    const d = new Date(iso);
    const now = new Date();
    const diff = now.getTime() - d.getTime();
    if (diff < 60000) return "방금";
    if (diff < 3600000) return `${Math.floor(diff / 60000)}분 전`;
    if (diff < 86400000)
      return d.toLocaleTimeString("ko-KR", {
        hour: "2-digit",
        minute: "2-digit",
      });
    return d.toLocaleDateString("ko-KR", { month: "short", day: "numeric" });
  };

  if (conversations.length === 0) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center py-8 text-center">
        <MessageCircle className="w-8 h-8 text-text-tertiary mb-2" />
        <p className="text-sm text-text-secondary">대화가 없습니다.</p>
        <p className="text-xs text-text-tertiary mt-1">
          친구를 클릭하여 대화를 시작하세요.
        </p>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto">
      {conversations.map((conv) => (
        <button
          key={conv.user.id}
          onClick={() => onOpenChat(conv.user.id)}
          className="w-full flex items-center gap-2.5 px-3 py-2.5 hover:bg-bg-elevated/60 transition-colors text-left"
        >
          <UserAvatarDecoration userId={conv.user.id} size={32}>
            <Avatar
              src={conv.user.avatar}
              alt={conv.user.username}
              fallback={conv.user.username}
              size="sm"
            />
          </UserAvatarDecoration>
          <div className="flex-1 min-w-0">
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium text-text-primary truncate">
                <UserName userId={conv.user.id}>
                  {getDisplayName(conv.user.id, conv.user.username)}
                </UserName>
              </span>
              <span className="text-[10px] text-text-tertiary flex-shrink-0 ml-1">
                {formatTime(conv.lastAt)}
              </span>
            </div>
            <div className="flex items-center justify-between mt-0.5">
              <p className="text-xs text-text-secondary truncate pr-2">
                {conv.lastMessage}
              </p>
              {conv.unread > 0 && (
                <span className="bg-accent-danger text-white text-[10px] px-1.5 py-0.5 rounded-full leading-none flex-shrink-0">
                  {conv.unread}
                </span>
              )}
            </div>
          </div>
        </button>
      ))}
    </div>
  );
}

// ─── Pending List ─────────────────────────────────────────────────────────────
function PendingList({ currentUserId }: { currentUserId: string }) {
  const {
    pendingRequests,
    acceptRequest,
    rejectRequest,
    clanInvites,
    clanJoinRequests,
    resolveClanInvite,
    resolveClanJoinRequest,
    roomInvites,
    takeRoomInvite,
    declineRoomInvite,
  } = useFriendStore();
  const { addToast } = useToast();
  const router = useRouter();

  const incoming = pendingRequests.filter((r) => r.friendId === currentUserId);
  const outgoing = pendingRequests.filter((r) => r.userId === currentUserId);
  // 처리 중인 항목 id. 연타로 같은 요청을 두 번 보내지 않게 한다.
  const [busyId, setBusyId] = useState<string | null>(null);

  // 클랜은 게임마다 따로라 어느 게임 클랜인지 앞에 붙인다.
  const clanLabel = (clan: {
    name: string;
    tag: string;
    gameTitle?: "LOL" | "PUBG";
  }) =>
    `${clan.gameTitle === "PUBG" ? "[배그] " : clan.gameTitle === "LOL" ? "[롤] " : ""}[${clan.tag}] ${clan.name}`;

  const handleClanInvite = async (id: string, accept: boolean) => {
    setBusyId(id);
    try {
      await resolveClanInvite(id, accept);
      addToast(
        accept ? "클랜에 가입했습니다!" : "클랜 초대를 거절했습니다.",
        accept ? "success" : "info",
      );
    } catch (e: any) {
      addToast(
        e?.response?.data?.message ?? "클랜 초대를 처리하지 못했습니다.",
        "error",
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleJoinRequest = async (
    clanId: string,
    id: string,
    accept: boolean,
  ) => {
    setBusyId(id);
    try {
      await resolveClanJoinRequest(clanId, id, accept);
      addToast(
        accept ? "가입을 승인했습니다." : "가입 요청을 거절했습니다.",
        accept ? "success" : "info",
      );
    } catch (e: any) {
      addToast(
        e?.response?.data?.message ?? "가입 요청을 처리하지 못했습니다.",
        "error",
      );
    } finally {
      setBusyId(null);
    }
  };

  // 내전 초대 참가 — 입장은 로비 화면이 한다(초대가 있으면 비밀번호 면제).
  const handleRoomInviteJoin = (roomId: string, gameTitle: "LOL" | "PUBG") => {
    takeRoomInvite(roomId);
    router.push(roomPath({ id: roomId, gameTitle }));
  };

  const handleRoomInviteDecline = async (roomId: string) => {
    setBusyId(roomId);
    try {
      await declineRoomInvite(roomId);
    } catch {
      addToast("초대를 거절하지 못했습니다.", "error");
    } finally {
      setBusyId(null);
    }
  };

  const handleAccept = async (id: string) => {
    try {
      await acceptRequest(id);
      addToast("친구 요청을 수락했습니다!", "success");
    } catch {
      addToast("수락 실패", "error");
    }
  };

  const handleReject = async (id: string) => {
    try {
      await rejectRequest(id);
      addToast("친구 요청을 거절했습니다.", "info");
    } catch {
      addToast("거절 실패", "error");
    }
  };

  const UserRow = ({
    user,
    avatar,
    action,
  }: {
    user: { id: string; username: string; avatar: string | null };
    avatar: string | null;
    action: React.ReactNode;
  }) => (
    <div className="flex items-center gap-2.5 px-3 py-2 rounded-lg hover:bg-bg-elevated transition-colors">
      <UserAvatarDecoration userId={user.id} size={32}>
        <Avatar
          src={avatar}
          alt={user.username}
          fallback={user.username}
          size="sm"
        />
      </UserAvatarDecoration>
      <span className="flex-1 text-sm font-medium text-text-primary truncate">
        <UserName userId={user.id}>{user.username}</UserName>
      </span>
      {action}
    </div>
  );

  if (
    incoming.length === 0 &&
    outgoing.length === 0 &&
    clanInvites.length === 0 &&
    clanJoinRequests.length === 0 &&
    roomInvites.length === 0
  ) {
    return (
      <div className="flex flex-col items-center justify-center flex-1 text-center p-6">
        <Clock className="w-8 h-8 text-text-tertiary mb-2" />
        <p className="text-sm text-text-secondary">
          대기 중인 친구 요청이나 초대가 없습니다.
        </p>
      </div>
    );
  }

  const acceptRejectButtons = (
    id: string,
    onResolve: (accept: boolean) => void,
    acceptLabel = "수락",
  ) => (
    <div className="flex gap-1">
      <button
        className="px-2 py-1 text-xs bg-accent-primary text-accent-on rounded-md hover:bg-accent-hover disabled:opacity-50"
        disabled={busyId === id}
        onClick={() => onResolve(true)}
      >
        {acceptLabel}
      </button>
      <button
        className="px-2 py-1 text-xs bg-bg-tertiary hover:bg-bg-elevated text-text-secondary rounded-md disabled:opacity-50"
        disabled={busyId === id}
        onClick={() => onResolve(false)}
      >
        거절
      </button>
    </div>
  );

  /** 초대·가입 요청 한 줄 — 누가 / 어느 클랜(또는 어느 방) */
  const ClanRow = ({
    user,
    clanText,
    action,
  }: {
    user: { id: string; username: string; avatar: string | null };
    clanText: string;
    action: React.ReactNode;
  }) => (
    <div className="flex items-center gap-2.5 px-3 py-2 rounded-lg hover:bg-bg-elevated transition-colors">
      <UserAvatarDecoration userId={user.id} size={32}>
        <Avatar
          src={user.avatar}
          alt={user.username}
          fallback={user.username}
          size="sm"
        />
      </UserAvatarDecoration>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-text-primary truncate">
          <UserName userId={user.id}>{user.username}</UserName>
        </p>
        <p className="text-[11px] text-text-tertiary truncate">{clanText}</p>
      </div>
      {action}
    </div>
  );

  return (
    <div className="flex-1 overflow-y-auto p-2 space-y-4">
      {/* 내전 초대가 가장 급하다 — 방이 시작하면 사라진다. 맨 위에 둔다. */}
      {roomInvites.length > 0 && (
        <div>
          <p className="text-xs font-semibold text-text-tertiary uppercase tracking-wider px-2 mb-1">
            받은 게임 초대 ({roomInvites.length})
          </p>
          {roomInvites.map((invite) => (
            <ClanRow
              key={invite.roomId}
              user={invite.inviter}
              clanText={`${invite.gameTitle === "PUBG" ? "[배그]" : "[롤]"} 『${invite.roomName}』 ${invite.playerCount}/${invite.maxParticipants}명`}
              action={acceptRejectButtons(
                invite.roomId,
                (accept) =>
                  accept
                    ? handleRoomInviteJoin(invite.roomId, invite.gameTitle)
                    : handleRoomInviteDecline(invite.roomId),
                "참가",
              )}
            />
          ))}
        </div>
      )}
      {incoming.length > 0 && (
        <div>
          <p className="text-xs font-semibold text-text-tertiary uppercase tracking-wider px-2 mb-1">
            받은 요청 ({incoming.length})
          </p>
          {incoming.map((r) => (
            <UserRow
              key={r.id}
              user={r.user}
              avatar={r.user.avatar}
              action={
                <div className="flex gap-1">
                  <button
                    className="px-2 py-1 text-xs bg-accent-primary text-accent-on rounded-md hover:bg-accent-hover"
                    onClick={() => handleAccept(r.id)}
                  >
                    수락
                  </button>
                  <button
                    className="px-2 py-1 text-xs bg-bg-tertiary hover:bg-bg-elevated text-text-secondary rounded-md"
                    onClick={() => handleReject(r.id)}
                  >
                    거절
                  </button>
                </div>
              }
            />
          ))}
        </div>
      )}
      {clanInvites.length > 0 && (
        <div>
          <p className="text-xs font-semibold text-text-tertiary uppercase tracking-wider px-2 mb-1">
            받은 클랜 초대 ({clanInvites.length})
          </p>
          {clanInvites.map((invite) => (
            <ClanRow
              key={invite.id}
              user={invite.inviter}
              clanText={`${clanLabel(invite.clan)} 에 초대했습니다`}
              action={acceptRejectButtons(invite.id, (accept) =>
                handleClanInvite(invite.id, accept),
              )}
            />
          ))}
        </div>
      )}
      {clanJoinRequests.length > 0 && (
        <div>
          <p className="text-xs font-semibold text-text-tertiary uppercase tracking-wider px-2 mb-1">
            클랜 가입 요청 ({clanJoinRequests.length})
          </p>
          {clanJoinRequests.map((request) => (
            <ClanRow
              key={request.id}
              user={request.inviter}
              clanText={`${clanLabel(request.clan)} 가입을 요청했습니다`}
              action={acceptRejectButtons(
                request.id,
                (accept) =>
                  handleJoinRequest(request.clan.id, request.id, accept),
                "승인",
              )}
            />
          ))}
        </div>
      )}
      {outgoing.length > 0 && (
        <div>
          <p className="text-xs font-semibold text-text-tertiary uppercase tracking-wider px-2 mb-1">
            보낸 요청 ({outgoing.length})
          </p>
          {outgoing.map((r) => (
            <UserRow
              key={r.id}
              user={r.friend}
              avatar={r.friend.avatar}
              action={
                <span className="text-xs text-text-tertiary">대기 중</span>
              }
            />
          ))}
        </div>
      )}
    </div>
  );
}

// ─── Main Panel ───────────────────────────────────────────────────────────────
export function FriendsPanel() {
  const router = useRouter();
  const { status: desktopStatus } = useDesktopBridge();
  const myStatus = usePresenceStore((s) => s.myStatus);
  const setStatus = usePresenceStore((s) => s.setStatus);
  const [showSearch, setShowSearch] = useState(false);
  const [sortByName, setSortByName] = useState(false);
  // 데스크톱 앱: 제목 표시줄 아래 오른쪽에 늘 붙어 있는 패널(덮개 없음), 탭은 아이콘
  const desktop = useDesktopMode();
  // 앱에서 이 화면만 접어 둔 친구창(방송 꾸미기 등)
  const routeHidden = useFriendStore((s) => s.routeHidden);
  const { addToast } = useToast();
  const { user, isAuthenticated } = useAuthStore();
  const {
    isOpen,
    closePanel,
    friends,
    pendingRequests,
    categories,
    isLoading,
    fetchFriends,
    removeFriend,
    deleteCategory,
    setFriendCategory,
    getMeta,
    getDisplayName,
  } = useFriendStore();
  const getFriendStatus = usePresenceStore((s) => s.getFriendStatus);
  const room = useLobbyStore((s) => s.room);
  const {
    totalUnread: _totalUnread,
    setTotalUnread,
    setUnreadCount,
    conversations,
    setConversations,
    appendMessage,
    updateConversationLastMessage,
    setTyping,
    openChat,
  } = useDmStore();
  const totalUnread = _totalUnread ?? 0;

  // 플로팅 DM/클랜 채팅 창 상태 (friend-store)
  const openFloatingDm = useFriendStore((s) => s.openFloatingDm);
  const toggleClanChat = useFriendStore((s) => s.toggleClanChat);
  // 내 클랜 정보 (클랜 채팅 버튼 표시 여부 결정)
  const [myClan, setMyClan] = useState<{
    id: string;
    name: string;
    tag: string;
  } | null>(null);

  const [tab, setTab] = useState<"friends" | "pending" | "messages">("friends");
  const [search, setSearch] = useState("");
  const [ctx, setCtx] = useState<CtxState | null>(null);
  const [modal, setModal] = useState<ModalState | null>(null);
  const [dragFriendId, setDragFriendId] = useState<string | null>(null);
  const [dragOverCategoryId, setDragOverCategoryId] = useState<string | null>(
    null,
  );
  const [renameCat, setRenameCat] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const [confirmState, setConfirmState] = useState<{
    title: string;
    message: string;
    onConfirm: () => void;
  } | null>(null);

  // 패널 열릴 때 친구 목록 + 내 클랜 정보 로드
  useEffect(() => {
    if (isOpen && isAuthenticated) {
      fetchFriends();
      // 클랜 채팅 버튼 표시를 위해 내 클랜 정보 조회
      clanApi
        .getMyClan(clanGameFromLocation())
        .then((clan: any) => {
          if (clan?.id)
            setMyClan({ id: clan.id, name: clan.name, tag: clan.tag });
          else setMyClan(null);
        })
        .catch(() => setMyClan(null));
    }
  }, [isOpen, isAuthenticated, fetchFriends]);

  // 친구창이 열려 있는 동안 1분마다 상태를 다시 — 방 입장·퇴장은 실시간으로 오지 않고, 「게임 중 12분」도 갱신
  const fetchFriendsStatuses = usePresenceStore((s) => s.fetchFriendsStatuses);
  useEffect(() => {
    if (!isOpen || !isAuthenticated) return;
    const timer = setInterval(
      () => void fetchFriendsStatuses({ maxAgeMs: 55_000 }),
      60_000,
    );
    return () => clearInterval(timer);
  }, [isOpen, isAuthenticated, fetchFriendsStatuses]);

  // DM 소켓 연결 + 전역 이벤트 핸들러
  useEffect(() => {
    if (!isAuthenticated || !user?.id) return;

    connectDmSocket();

    const handleNewDm = (msg: any) => {
      appendMessage(msg);
      updateConversationLastMessage(
        msg.senderId === user.id ? msg.receiverId : msg.senderId,
        msg,
      );
    };

    const handleUnreadCount = (data: { total: number }) => {
      setTotalUnread(data.total);
    };

    const handleTyping = (data: { userId: string }) => {
      setTyping(data.userId, true);
    };

    const handleStoppedTyping = (data: { userId: string }) => {
      setTyping(data.userId, false);
    };

    dmSocketHelpers.onNewMessage(handleNewDm);
    dmSocketHelpers.onUnreadCount(handleUnreadCount);
    dmSocketHelpers.onUserTyping(handleTyping);
    dmSocketHelpers.onUserStoppedTyping(handleStoppedTyping);

    return () => {
      dmSocketHelpers.offNewMessage(handleNewDm);
      dmSocketHelpers.offUnreadCount(handleUnreadCount);
      dmSocketHelpers.offUserTyping(handleTyping);
      dmSocketHelpers.offUserStoppedTyping(handleStoppedTyping);
    };
  }, [
    isAuthenticated,
    user?.id,
    appendMessage,
    updateConversationLastMessage,
    setTotalUnread,
    setTyping,
  ]);

  // 패널 닫기 (플로팅 DM 창은 독립적이므로 함께 닫지 않음)
  const handleClosePanel = () => {
    closePanel();
  };

  const currentUserId = user?.id ?? "";

  const getFriendUser = useCallback(
    (f: Friendship) => (f.userId === currentUserId ? f.friend : f.user),
    [currentUserId],
  );

  // Filter friends by search (user/friend 관계 데이터 없는 항목은 제외)
  // 렌더링 직전 최종 안전망: 동일한 상대방 유저 ID가 두 번 나타나지 않도록 중복 제거.
  // store와 백엔드에서도 중복 제거를 하지만, 혹시라도 누락된 경우를 대비.
  const filteredFriends = (() => {
    const seenFriendUserIds = new Set<string>();
    return friends.filter((f) => {
      const fu = getFriendUser(f);
      if (!fu) return false;
      // 같은 상대방 유저가 두 번 나타나면 첫 번째만 유지
      if (seenFriendUserIds.has(fu.id)) return false;
      seenFriendUserIds.add(fu.id);
      const display = getDisplayName(fu.id, fu.username);
      const q = search.toLowerCase();
      return (
        display.toLowerCase().includes(q) ||
        fu.username.toLowerCase().includes(q)
      );
    });
  })();

  // Group into categories
  const friendsByCategory = useCallback(() => {
    const byCat: Record<string, Friendship[]> = {};
    const uncategorized: Friendship[] = [];
    for (const f of filteredFriends) {
      const fu = getFriendUser(f);
      const meta = getMeta(fu.id);
      const catId = meta.categoryId;
      if (catId) {
        if (!byCat[catId]) byCat[catId] = [];
        byCat[catId].push(f);
      } else {
        uncategorized.push(f);
      }
    }
    return { byCat, uncategorized };
  }, [filteredFriends, getFriendUser, getMeta]);

  const { byCat, uncategorized } = friendsByCategory();

  const { clanInvites, clanJoinRequests, roomInvites, inviteFriendToRoom } =
    useFriendStore();
  // "대기" 탭 배지 — 받은 친구 요청 + 받은 클랜 초대 + 처리할 클랜 가입 요청
  // + 받은 내전 초대
  const incomingCount =
    pendingRequests.filter((r) => r.friendId === currentUserId).length +
    clanInvites.length +
    clanJoinRequests.length +
    roomInvites.length;

  const handleContextMenu = (e: React.MouseEvent, f: Friendship) => {
    e.preventDefault();
    const fu = getFriendUser(f);
    setCtx({ x: e.clientX, y: e.clientY, friendship: f, friendId: fu.id });
  };

  const handleRemove = (friendship: Friendship) => {
    const fu = getFriendUser(friendship);
    if (!fu) return;
    setConfirmState({
      title: "친구 삭제",
      message: `${fu.username}님을 친구 목록에서 삭제하시겠습니까?`,
      onConfirm: async () => {
        try {
          // API는 friendId(상대방 userId)를 받음
          await removeFriend(fu.id);
          addToast("친구를 삭제했습니다.", "info");
        } catch {
          addToast("친구 삭제에 실패했습니다.", "error");
        }
      },
    });
  };

  // 친구 화면에 초대 팝업을 띄운다. 놓치면 친구의 대기 탭에 30분간 남는다.
  // (예전에는 방 링크를 클립보드에 복사할 뿐이라 친구에게 아무것도 가지 않았다.)
  const handleInviteToRoom = async (friendId: string) => {
    if (!room) return;
    try {
      await inviteFriendToRoom(room.id, friendId);
      addToast("게임 초대를 보냈습니다.", "success");
    } catch (e: any) {
      addToast(
        e?.response?.data?.message ?? "초대를 보내지 못했습니다.",
        "error",
      );
    }
  };

  const handleDropToCategory = (
    friendId: string,
    categoryId: string | null,
  ) => {
    setFriendCategory(friendId, categoryId);
  };

  // 초대 가능 여부 — 서버(room-invite.service)와 같은 기준으로 본다.
  // 정원은 선수만 센다. 관전자·운영자 방장까지 세면 20명 방에 운영자 방장이
  // 있을 때 선수 19명에서 초대 버튼이 사라져 마지막 한 명을 못 불렀다.
  // 관전 허용 방은 선수 자리가 차도 관전자로 들어올 수 있으니 초대를 막지 않는다.
  const invitePlayerCount =
    room?.participants.filter((p) => p.role !== "SPECTATOR").length ?? 0;
  const canInvite =
    !!room &&
    room.status === "WAITING" &&
    (invitePlayerCount < room.maxParticipants ||
      room.allowSpectators !== false);

  // 친구/대화 클릭 시 플로팅 DM 창 열기
  const handleOpenDm = useCallback(
    (userId: string) => {
      // 친구 목록에서 유저 정보 조회
      const f = friends.find((fr) => {
        const fu = getFriendUser(fr);
        return fu.id === userId;
      });
      if (f) {
        const fu = getFriendUser(f);
        openFloatingDm({
          id: fu.id,
          username: getDisplayName(fu.id, fu.username),
          avatar: fu.avatar,
        });
      } else {
        // 대화 목록에서 유저 정보 조회 (친구가 아닌 경우 fallback)
        const conv = conversations.find((c) => c.user.id === userId);
        openFloatingDm({
          id: userId,
          username: conv?.user.username ?? userId,
          avatar: conv?.user.avatar ?? null,
        });
      }
      // dm-store의 openChat도 호출하여 소켓 읽음 처리 등 기존 로직 유지
      openChat(userId);
    },
    [
      friends,
      conversations,
      getFriendUser,
      getDisplayName,
      openFloatingDm,
      openChat,
    ],
  );

  if (!isAuthenticated) return null;

  return (
    <>
      {/* 바깥을 누르면 닫는 덮개 — 앱에서는 제목 표시줄(창 옮기기·친구 버튼)은 덮지 않는다 */}
      {isOpen && (!desktop || !routeHidden) && (
        <div
          className={
            desktop
              ? "fixed inset-x-0 bottom-0 top-10 z-40"
              : "fixed inset-0 z-40"
          }
          onClick={handleClosePanel}
        />
      )}

      {/* Slide-in Panel */}
      <div
        data-desktop-social={desktop ? "" : undefined}
        className={
          desktop
            ? `fixed bottom-0 right-0 top-10 z-50 w-72 flex-col bg-bg-secondary ${isOpen && !routeHidden ? "flex" : "hidden"}`
            : `fixed top-0 right-0 h-full w-full sm:w-72 bg-bg-secondary border-l border-bg-tertiary z-50 flex flex-col shadow-2xl transition-transform duration-300 ease-in-out ${
                isOpen ? "translate-x-0" : "translate-x-full"
              }`
        }
      >
        {/* Header — 항상 친구 목록 헤더 표시 (DM은 플로팅 창으로 분리) */}
        {desktop ? (
          <>
            <div className="flex items-center gap-3 border-b border-bg-tertiary/50 px-4 py-4">
              <UserAvatarDecoration userId={user?.id ?? ""} size={40}>
                <Avatar
                  src={user?.avatar}
                  alt={user?.username ?? ""}
                  fallback={user?.username ?? ""}
                  size="md"
                />
              </UserAvatarDecoration>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold">
                  <UserName userId={user?.id ?? ""}>{user?.username}</UserName>
                </p>
                <select
                  aria-label="내 접속 상태"
                  value={myStatus}
                  onChange={(e) =>
                    void setStatus(
                      e.target.value as "ONLINE" | "AWAY" | "OFFLINE",
                    )
                  }
                  // 상태마다 색 — 온라인 초록 · 자리 비움 노랑 · 오프라인 회색(예전엔 늘 초록이었다)
                  className={`mt-1 max-w-full rounded bg-bg-secondary text-xs focus:outline-none focus:ring-1 focus:ring-accent-primary ${
                    myStatus === "ONLINE"
                      ? "text-accent-success"
                      : myStatus === "AWAY"
                        ? "text-accent-gold"
                        : "text-text-tertiary"
                  }`}
                >
                  <option value="ONLINE">● 온라인</option>
                  <option value="AWAY">● 자리 비움</option>
                  <option value="OFFLINE">● 오프라인</option>
                </select>
                <p className="mt-1 truncate text-[11px] text-text-tertiary">
                  {lcuStatusLabel(desktopStatus).text}
                </p>
              </div>
            </div>
            <div className="flex items-center justify-between px-3 pb-1 pt-3">
              <button
                type="button"
                onClick={() => setTab("friends")}
                className="text-sm font-bold"
              >
                친구
              </button>
              <div className="flex items-center gap-1">
                <button
                  title="친구 추가"
                  aria-label="친구 추가"
                  onClick={() => setModal({ type: "addFriend" })}
                  className="rounded-lg p-1.5 text-text-secondary hover:bg-bg-tertiary"
                >
                  <UserPlus className="h-4 w-4" />
                </button>
                <button
                  title="폴더 추가"
                  aria-label="폴더 추가"
                  onClick={() => setModal({ type: "addCategory" })}
                  className="rounded-lg p-1.5 text-text-secondary hover:bg-bg-tertiary"
                >
                  <FolderPlus className="h-4 w-4" />
                </button>
                <button
                  title={
                    sortByName
                      ? "이름순 · 상태순으로 변경"
                      : "상태순 · 이름순으로 변경"
                  }
                  aria-label="이름순 정렬"
                  aria-pressed={sortByName}
                  onClick={() => setSortByName((v) => !v)}
                  className={`rounded-lg p-1.5 hover:bg-bg-tertiary ${sortByName ? "text-accent-primary" : "text-text-secondary"}`}
                >
                  <ArrowDownAZ className="h-4 w-4" />
                </button>
                <button
                  title="친구 검색"
                  aria-label="친구 검색"
                  aria-expanded={showSearch}
                  onClick={() => {
                    setShowSearch((v) => !v);
                    setTab("friends");
                    setSearch("");
                  }}
                  className="rounded-lg p-1.5 text-text-secondary hover:bg-bg-tertiary"
                >
                  <Search className="h-4 w-4" />
                </button>
              </div>
            </div>
          </>
        ) : (
          <div className="flex items-center justify-between px-4 py-3 border-b border-bg-tertiary">
            <div className="flex items-center gap-2">
              <Users className="w-4 h-4 text-accent-primary" />
              <span className="font-semibold text-text-primary text-sm">
                친구 목록
              </span>
            </div>
            <div className="flex items-center gap-1">
              {/* 헤더의 클랜 채팅 아이콘 버튼 제거 → 친구 목록 안에 고정 행으로 이동 */}
              <button
                title="친구 추가"
                onClick={() => setModal({ type: "addFriend" })}
                className="p-1.5 rounded-lg hover:bg-bg-elevated text-text-tertiary hover:text-accent-primary transition-colors"
              >
                <UserPlus className="w-4 h-4" />
              </button>
              <button
                title="카테고리 추가"
                onClick={() => setModal({ type: "addCategory" })}
                className="p-1.5 rounded-lg hover:bg-bg-elevated text-text-tertiary hover:text-text-primary transition-colors"
              >
                <FolderPlus className="w-4 h-4" />
              </button>
              <button
                onClick={handleClosePanel}
                className="p-1.5 rounded-lg hover:bg-bg-elevated text-text-tertiary hover:text-text-primary transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {/* 친구 목록 뷰 — 항상 표시 (DM은 플로팅 창으로 분리됨) */}
        <>
          {/* Search */}
          {tab === "friends" && (!desktop || showSearch) && (
            <div className="px-3 py-2 border-b border-bg-tertiary">
              <div className="relative">
                <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-text-tertiary" />
                <input
                  className="w-full bg-bg-tertiary/60 rounded-lg pl-8 pr-3 py-1.5 text-sm text-text-primary placeholder:text-text-tertiary focus:outline-none focus:ring-1 focus:ring-accent-primary/50"
                  placeholder="친구 검색..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
            </div>
          )}

          {/* Tabs */}
          {!desktop && (
            <div className="flex border-b border-bg-tertiary">
              <button
                className={`flex-1 py-2 text-xs font-medium transition-colors flex items-center justify-center gap-1.5 ${
                  tab === "friends"
                    ? "text-accent-primary border-b-2 border-accent-primary bg-accent-primary/5"
                    : "text-text-secondary hover:text-text-primary"
                }`}
                onClick={() => setTab("friends")}
                title="친구"
                aria-label="친구"
              >
                <UserCheck className={desktop ? "w-5 h-5" : "w-3.5 h-3.5"} />
                {!desktop && (
                  <>친구 {friends.length > 0 && `(${friends.length})`}</>
                )}
              </button>
              <button
                className={`flex-1 py-2 text-xs font-medium transition-colors flex items-center justify-center gap-1.5 ${
                  tab === "messages"
                    ? "text-accent-primary border-b-2 border-accent-primary bg-accent-primary/5"
                    : "text-text-secondary hover:text-text-primary"
                }`}
                onClick={() => setTab("messages")}
                title="메시지"
                aria-label="메시지"
              >
                <MessageCircle
                  className={desktop ? "w-5 h-5" : "w-3.5 h-3.5"}
                />
                {!desktop && "메시지"}
                {totalUnread > 0 && (
                  <span className="bg-accent-danger text-white text-[10px] px-1.5 py-0.5 rounded-full leading-none">
                    {totalUnread}
                  </span>
                )}
              </button>
              <button
                className={`flex-1 py-2 text-xs font-medium transition-colors flex items-center justify-center gap-1.5 ${
                  tab === "pending"
                    ? "text-accent-primary border-b-2 border-accent-primary bg-accent-primary/5"
                    : "text-text-secondary hover:text-text-primary"
                }`}
                onClick={() => setTab("pending")}
                title="친구 요청"
                aria-label="친구 요청"
              >
                <Clock className={desktop ? "w-5 h-5" : "w-3.5 h-3.5"} />
                {!desktop && "대기"}
                {incomingCount > 0 && (
                  <span className="bg-accent-danger text-white text-[10px] px-1.5 py-0.5 rounded-full leading-none">
                    {incomingCount}
                  </span>
                )}
              </button>
            </div>
          )}

          {/* Content */}
          {tab === "friends" && (
            <div className="flex-1 overflow-y-auto p-2">
              {isLoading ? (
                <div className="flex items-center justify-center py-8">
                  <div className="w-5 h-5 border-2 border-accent-primary/30 border-t-accent-primary rounded-full animate-spin" />
                </div>
              ) : (
                <>
                  {/* 클랜 채팅 고정 행 — 클랜에 가입된 경우만 표시, 클릭 시 플로팅 창 오픈 */}
                  {myClan && !desktop && (
                    <button
                      onClick={toggleClanChat}
                      className="w-full flex items-center gap-2.5 px-2 py-2 mb-1 rounded-lg hover:bg-bg-elevated group transition-colors text-left"
                    >
                      <div className="w-8 h-8 rounded-full bg-accent-primary/15 flex items-center justify-center flex-shrink-0">
                        <Shield className="w-4 h-4 text-accent-primary" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-text-primary truncate">
                          [{myClan.tag}] {myClan.name}
                        </p>
                        <p className="text-xs text-text-tertiary">클랜 채팅</p>
                      </div>
                      <MessageCircle className="w-4 h-4 text-text-tertiary group-hover:text-accent-primary transition-colors flex-shrink-0" />
                    </button>
                  )}

                  {desktop && incomingCount > 0 && (
                    <details
                      open
                      className="mb-2 rounded-lg bg-accent-primary/10"
                    >
                      <summary className="cursor-pointer px-3 py-2 text-xs font-semibold text-accent-primary">
                        요청·초대 {incomingCount}
                      </summary>
                      <PendingList currentUserId={currentUserId} />
                    </details>
                  )}
                  {friends.length === 0 && categories.length === 0 && (
                    <div className="flex flex-col items-center justify-center py-8 text-center">
                      <Users className="w-8 h-8 text-text-tertiary mb-2" />
                      <p className="text-sm text-text-secondary">
                        친구가 없습니다.
                      </p>
                    </div>
                  )}

                  {/* Custom categories */}
                  {categories.map((cat) => (
                    <CategorySection
                      key={cat.id}
                      label={cat.name}
                      categoryId={cat.id}
                      friends={byCat[cat.id] ?? []}
                      currentUserId={currentUserId}
                      onContextMenu={handleContextMenu}
                      dragFriendId={dragFriendId}
                      dragOverCategoryId={dragOverCategoryId}
                      setDragFriendId={setDragFriendId}
                      setDragOverCategoryId={setDragOverCategoryId}
                      onDropToCategory={handleDropToCategory}
                      canRename
                      canDelete
                      onRename={() =>
                        setRenameCat({ id: cat.id, name: cat.name })
                      }
                      onDelete={() => {
                        setConfirmState({
                          title: "카테고리 삭제",
                          message: `"${cat.name}" 카테고리를 삭제하시겠습니까? 포함된 친구들은 미분류로 이동됩니다.`,
                          onConfirm: () => deleteCategory(cat.id),
                        });
                      }}
                      onOpenDm={handleOpenDm}
                      sortByName={desktop && sortByName}
                    />
                  ))}

                  {/* Uncategorized */}
                  {(uncategorized.length > 0 || categories.length === 0) && (
                    <CategorySection
                      label={desktop ? "일반" : "전체"}
                      categoryId={null}
                      friends={uncategorized}
                      currentUserId={currentUserId}
                      onContextMenu={handleContextMenu}
                      dragFriendId={dragFriendId}
                      dragOverCategoryId={dragOverCategoryId}
                      setDragFriendId={setDragFriendId}
                      setDragOverCategoryId={setDragOverCategoryId}
                      onDropToCategory={handleDropToCategory}
                      canRename={false}
                      canDelete={false}
                      onOpenDm={handleOpenDm}
                      sortByName={desktop && sortByName}
                    />
                  )}
                </>
              )}
            </div>
          )}
          {tab === "messages" && (
            <ConversationList
              conversations={conversations}
              onFetchConversations={async () => {
                try {
                  const data = await dmApi.getConversations();
                  setConversations(data);
                } catch {
                  /* ignore */
                }
              }}
              onOpenChat={handleOpenDm}
              getDisplayName={getDisplayName}
            />
          )}
          {tab === "pending" && <PendingList currentUserId={currentUserId} />}
        </>
        {desktop && (
          <div className="flex shrink-0 gap-1.5 border-t border-bg-tertiary/50 p-2">
            <button
              type="button"
              onClick={() =>
                setTab((v) => (v === "messages" ? "friends" : "messages"))
              }
              aria-pressed={tab === "messages"}
              className={`flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold ${tab === "messages" ? "bg-accent-primary/15 text-accent-primary" : "bg-bg-tertiary text-text-secondary"}`}
            >
              <MessageCircle className="h-3.5 w-3.5" />
              대화
              {totalUnread > 0 && (
                <span className="rounded-full bg-accent-danger px-1.5 text-[10px] text-white">
                  {totalUnread}
                </span>
              )}
            </button>
            {myClan && (
              <button
                type="button"
                onClick={toggleClanChat}
                title={myClan.name}
                className="flex items-center gap-1.5 rounded-lg bg-bg-tertiary px-3 py-2 text-xs font-semibold text-text-secondary"
              >
                <Shield className="h-3.5 w-3.5" />
                클랜 대화
              </button>
            )}
          </div>
        )}
      </div>

      {/* Context Menu */}
      {ctx && (
        <ContextMenu
          ctx={ctx}
          onClose={() => setCtx(null)}
          onProfile={() => {
            router.push(`/users/${ctx.friendId}`);
          }}
          onNickname={() =>
            setModal({ type: "nickname", friendship: ctx.friendship })
          }
          onMemo={() => setModal({ type: "memo", friendship: ctx.friendship })}
          onCategory={() =>
            setModal({ type: "category", friendship: ctx.friendship })
          }
          onRemove={() => handleRemove(ctx.friendship)}
          onInvite={canInvite ? () => handleInviteToRoom(ctx.friendId) : null}
          onJoin={(() => {
            const status = getFriendStatus(ctx.friendId) as any;
            if (!status?.currentRoomId) return null;
            return () =>
              setModal({
                type: "joinRoom",
                roomId: status.currentRoomId,
                roomName: status.currentRoomName ?? "친구의 방",
                isPrivate: status.currentRoomIsPrivate ?? false,
                gameTitle: status.currentRoomGameTitle,
              });
          })()}
        />
      )}

      {/* Modals */}
      {modal?.type === "nickname" && (
        <NicknameModal
          friendship={modal.friendship}
          friendId={getFriendUser(modal.friendship).id}
          onClose={() => setModal(null)}
        />
      )}
      {modal?.type === "memo" && (
        <MemoModal
          friendship={modal.friendship}
          friendId={getFriendUser(modal.friendship).id}
          onClose={() => setModal(null)}
        />
      )}
      {modal?.type === "category" && (
        <CategoryPickerModal
          friendship={modal.friendship}
          friendId={getFriendUser(modal.friendship).id}
          onClose={() => setModal(null)}
        />
      )}
      {modal?.type === "addFriend" && (
        <AddFriendModal onClose={() => setModal(null)} />
      )}
      {modal?.type === "addCategory" && (
        <AddCategoryModal onClose={() => setModal(null)} />
      )}
      {modal?.type === "joinRoom" && (
        <JoinRoomModal
          roomId={modal.roomId}
          roomName={modal.roomName}
          isPrivate={modal.isPrivate}
          gameTitle={modal.gameTitle}
          onClose={() => setModal(null)}
        />
      )}
      {renameCat && (
        <RenameCategoryModal
          categoryId={renameCat.id}
          currentName={renameCat.name}
          onClose={() => setRenameCat(null)}
        />
      )}
      {confirmState && (
        <ConfirmModal
          title={confirmState.title}
          message={confirmState.message}
          onConfirm={confirmState.onConfirm}
          onClose={() => setConfirmState(null)}
        />
      )}
    </>
  );
}
