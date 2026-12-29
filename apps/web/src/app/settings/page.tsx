"use client";

import { useEffect, useState } from "react";
import { useFillHeight } from "@/hooks/useFillHeight";
import { getRoleLabel } from "@/lib/role-icon";
import { Switch } from "@/components/ui/Switch";
import { useRouter } from "next/navigation";
import { useAuthStore } from "@/stores/auth-store";
import { userApi, statsApi, appealApi, discordApi } from "@/lib/api-client";
import { useDdragonStore } from "@/stores/ddragon-store";
import { ChampionImage } from "@/components/ChampionImage";
import {
  Card,
  CardHeader,
  CardTitle,
  CardContent,
  Button,
  Label,
  LoadingSpinner,
  ConfirmModal,
  Badge,
} from "@/components/ui";
import { useToast } from "@/components/ui/Toast";
import { useTheme } from "next-themes";
import {
  getStoredThemePreference,
  isPersistedTheme,
} from "@/hooks/usePersistentTheme";
import Link from "next/link";
import {
  Bell,
  Shield,
  Palette,
  LogOut,
  MonitorDown,
  Check,
  Info,
  Search,
  X,
  Link as LinkIcon,
  AlertCircle,
  ExternalLink,
  ChevronRight,
  RefreshCw,
  Loader2,
  Server,
  Volume2,
  VolumeX,
} from "lucide-react";
import { AddAccountModal } from "@/components/domain/AddAccountModal";
import { DesktopAppSection } from "./_components/DesktopAppSection";
import { WindowSizeSection } from "./_components/WindowSizeSection";
import { DesktopDiagnostics } from "./_components/DesktopDiagnostics";
import { CosmeticFxSection } from "./_components/CosmeticFxSection";
import { useRiotStore } from "@/stores/riot-store";
import { enabledGames } from "@nexus/types";
import { pubgApi } from "@/lib/api-client";
import { useSfxStore } from "@/stores/sfx-store";
import { GAME_SFX, playSfx } from "@/lib/sfx";
import { gameAccountSettingsPath } from "@/lib/profile-routes";
import { useQuery } from "@tanstack/react-query";
import { useQueryDataSetter } from "@/hooks/useQuerySetter";
import { useIsClient } from "@/hooks/useIsClient";
import { useDesktopMode } from "@/hooks/useDesktopMode";

// 「앱」 — 창 크기·자동 실행·연결된 PC·앱 진단을 한 곳에(2026-12-10, 시안 S1)
type SettingsTab =
  "accounts" | "notifications" | "privacy" | "appearance" | "app" | "about";

interface UserSettings {
  notifyFriendRequest: boolean;
  notifyFriendAccepted: boolean;
  notifyMatchStart: boolean;
  notifyMatchResult: boolean;
  notifyTeamInvite: boolean;
  notifyMention: boolean;
  notifyComment: boolean;
  notifyClanActivity: boolean;
  notifySystem: boolean;
  showOnlineStatus: boolean;
  showRiotAccounts: boolean;
  showChampionStats: boolean;
  allowFriendRequests: boolean;
  highlightChampionId: string | null;
  highlightStatType: string | null;
  theme: string;
}

interface DiscordGuildLink {
  guildId: string;
  guildName: string | null;
  status: "PENDING" | "ACTIVE" | "DISABLED";
  activatedAt: string | null;
  createdAt: string;
}

const DISCORD_GUILD_STATUS_META: Record<
  DiscordGuildLink["status"],
  {
    label: string;
    variant: "secondary" | "success" | "danger";
    description: string;
  }
> = {
  PENDING: {
    label: "연동 확인 중",
    variant: "secondary",
    description: "잠시 후 새로고침하면 연동 상태를 확인할 수 있습니다.",
  },
  ACTIVE: {
    label: "활성",
    variant: "success",
    description: "방 생성 시 이 서버를 선택할 수 있습니다.",
  },
  DISABLED: {
    label: "비활성",
    variant: "danger",
    description: "현재 이 서버에서는 내전 채널을 만들 수 없습니다.",
  },
};

const EMPTY_GUILD_LINKS: DiscordGuildLink[] = [];

// 받아 오기 전·실패 시 보일 기본 설정
const DEFAULT_SETTINGS: UserSettings = {
  notifyFriendRequest: true,
  notifyFriendAccepted: true,
  notifyMatchStart: true,
  notifyMatchResult: true,
  notifyTeamInvite: true,
  notifyMention: true,
  notifyComment: true,
  notifyClanActivity: true,
  notifySystem: true,
  showOnlineStatus: true,
  showRiotAccounts: true,
  showChampionStats: true,
  allowFriendRequests: true,
  highlightChampionId: null,
  highlightStatType: null,
  theme: "dark",
};

/** 주소의 ?tab= 이 아는 탭이면 그 탭, 아니면 null */
function tabFromUrl(): SettingsTab | null {
  const tab = new URLSearchParams(window.location.search).get("tab");
  return tab === "accounts" ||
    tab === "notifications" ||
    tab === "privacy" ||
    tab === "appearance" ||
    tab === "app" ||
    tab === "about"
    ? tab
    : null;
}

export default function SettingsPage() {
  const router = useRouter();
  const { user, isAuthenticated, isLoading, logout, deleteAccount, fetchUser } =
    useAuthStore();
  const { champions, championMap, fetchChampions } = useDdragonStore();
  const { setTheme: setNextTheme } = useTheme();
  const { fetchAccounts } = useRiotStore();
  const sfxEnabled = useSfxStore((state) => state.enabled);
  const sfxVolume = useSfxStore((state) => state.volume);
  const setSfxEnabled = useSfxStore((state) => state.setEnabled);
  const setSfxVolume = useSfxStore((state) => state.setVolume);
  const [showRiotModal, setShowRiotModal] = useState(false);
  // 배그 계정 수. 등록 화면이 따로라 여기서는 개수만 확인한다.
  const [pubgAccountCount, setPubgAccountCount] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const accounts = await pubgApi.getAccounts();
        if (!cancelled) setPubgAccountCount(accounts?.length ?? 0);
      } catch {
        // 배그 연동은 선택이다. 실패해도 설정 화면은 그대로 뜬다.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);
  const { addToast } = useToast();
  // 누른 탭(없으면 null). 처음엔 주소의 ?tab= 을 따른다 — 예전엔 효과에서 주소를 읽어
  // setActiveTab 했다(react-hooks/set-state-in-effect). 주소는 하이드레이션 뒤에 읽는다.
  const [chosenTab, setActiveTab] = useState<SettingsTab | null>(null);
  const isClient = useIsClient();
  // 방송 설정(채널·OBS 연결)은 「방송」 화면의 연결 탭으로 옮겼다(웹·앱 모두, 2026-12-10).
  const desktop = useDesktopMode();
  // 왼쪽 메뉴는 화면 아래까지 — 로그아웃을 맨 아래에(넓은 화면)
  const [navRef, navHeight] = useFillHeight<HTMLElement>({ min: 420 });
  const urlTab = isClient ? tabFromUrl() : null;
  const activeTab: SettingsTab = chosenTab ?? urlTab ?? "notifications";
  // 예전 링크(?tab=broadcast)로 들어오면 방송 화면의 「연결」로 보낸다
  const legacyBroadcast =
    isClient &&
    new URLSearchParams(window.location.search).get("tab") === "broadcast";
  useEffect(() => {
    if (legacyBroadcast) router.replace("/streaming?tab=connection");
  }, [legacyBroadcast, router]);
  const [isLogoutModalOpen, setIsLogoutModalOpen] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  // 회원 탈퇴 모달 상태
  const [isDeleteAccountModalOpen, setIsDeleteAccountModalOpen] =
    useState(false);
  const [isDeletingAccount, setIsDeletingAccount] = useState(false);
  // 이의신청 모달 상태
  const [isAppealModalOpen, setIsAppealModalOpen] = useState(false);
  const [appealReason, setAppealReason] = useState("");
  const [isSubmittingAppeal, setIsSubmittingAppeal] = useState(false);
  const [latestAppeal, setLatestAppeal] = useState<{
    status: string;
    adminNote?: string;
    createdAt: string;
  } | null>(null);
  const [championSearch, setChampionSearch] = useState("");
  const [showChampionPicker, setShowChampionPicker] = useState(false);
  // Discord 아바타 동기화 상태
  const [isSyncingAvatar, setIsSyncingAvatar] = useState(false);
  // 봇 서버 추가 진행 상태
  const [isAddingBot, setIsAddingBot] = useState(false);

  useEffect(() => {
    if (!isLoading && !isAuthenticated) {
      router.push("/auth/login");
    }
  }, [isAuthenticated, isLoading, router]);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const searchParams = new URLSearchParams(window.location.search);

    const discordGuildResult = searchParams.get("discord_guild");
    if (discordGuildResult === "active") {
      addToast("Discord 서버 연동이 완료되었습니다.", "success");
    } else if (discordGuildResult === "error") {
      addToast(
        "Discord 서버 연동에 실패했습니다. 봇 설치와 채널 관리·멤버 이동 권한을 확인해주세요.",
        "error",
      );
    }

    const chzzkOAuthResult = searchParams.get("chzzk_oauth");
    if (chzzkOAuthResult === "success") {
      addToast("치지직 채널 연결과 소유권 인증이 완료되었습니다.", "success");
    } else if (chzzkOAuthResult === "error") {
      addToast("치지직 채널 연결에 실패했습니다. 다시 시도해주세요.", "error");
    }

    // 계정 등록 온보딩은 홈에서만 진행한다. 이전 버전의 설정 URL은 쿼리만 정리한다.
    const legacyRiotOnboarding = searchParams.get("onboarding") === "riot";

    if (discordGuildResult || chzzkOAuthResult || legacyRiotOnboarding) {
      searchParams.delete("discord_guild");
      searchParams.delete("chzzk_oauth");
      searchParams.delete("onboarding");
      const query = searchParams.toString();
      window.history.replaceState(
        null,
        "",
        `/settings${query ? `?${query}` : ""}`,
      );
    }
  }, [addToast]);

  // Fetch champions for highlight picker
  useEffect(() => {
    if (!isLoading && isAuthenticated && user) {
      fetchChampions();
    }
  }, [isLoading, isAuthenticated, user, fetchChampions]);

  // 밴/제재 상태일 때 최근 이의신청 조회
  useEffect(() => {
    if (
      !isLoading &&
      isAuthenticated &&
      user &&
      (user.isBanned || user.isRestricted)
    ) {
      appealApi
        .getLatest()
        .then((data) => {
          if (data) setLatestAppeal(data);
        })
        .catch(() => {}); // 이의신청 없어도 에러 무시
    }
  }, [isLoading, isAuthenticated, user]);

  // 설정은 React Query 로 — 예전엔 효과에서 setSettingsLoading·setSettings 했다
  // (react-hooks/set-state-in-effect). 바꾼 값은 캐시를 바로 고친다(setSettings).
  const accountReady = !isLoading && isAuthenticated && !!user;
  const settingsKey = ["settings-page", user?.id];
  const settingsQuery = useQuery<UserSettings>({
    queryKey: settingsKey,
    enabled: accountReady,
    queryFn: async () => {
      const data = await userApi.getSettings();
      const serverTheme = isPersistedTheme(data.theme) ? data.theme : "dark";
      const storedTheme = getStoredThemePreference();
      const savedTheme = storedTheme ?? serverTheme;
      // 브라우저에 명시적으로 저장된 테마가 있으면 서버의 오래된 기본값보다 우선한다.
      setNextTheme(savedTheme);
      if (storedTheme && storedTheme !== serverTheme) {
        void userApi.updateSettings({ theme: storedTheme }).catch((error) => {
          console.error("Theme settings sync error:", error);
        });
      }
      return {
        notifyFriendRequest: data.notifyFriendRequest ?? true,
        notifyFriendAccepted: data.notifyFriendAccepted ?? true,
        notifyMatchStart: data.notifyMatchStart ?? true,
        notifyMatchResult: data.notifyMatchResult ?? true,
        notifyTeamInvite: data.notifyTeamInvite ?? true,
        notifyMention: data.notifyMention ?? true,
        notifyComment: data.notifyComment ?? true,
        notifyClanActivity: data.notifyClanActivity ?? true,
        notifySystem: data.notifySystem ?? true,
        showOnlineStatus: data.showOnlineStatus ?? true,
        showRiotAccounts: data.showRiotAccounts ?? true,
        showChampionStats: data.showChampionStats ?? true,
        allowFriendRequests: data.allowFriendRequests ?? true,
        highlightChampionId: data.highlightChampionId ?? null,
        highlightStatType: data.highlightStatType ?? null,
        theme: savedTheme,
      };
    },
  });
  const settings = settingsQuery.data ?? DEFAULT_SETTINGS;
  const setSettings = useQueryDataSetter<UserSettings>(
    settingsKey,
    DEFAULT_SETTINGS,
  );
  // 로그인 확인 중이면 그 결과를, 확인됐으면 설정 조회를 기다린다
  const settingsLoading = accountReady ? settingsQuery.isPending : isLoading;

  // 디스코드 연동 서버 목록 — 로그인했을 때만 React Query 로(예전엔 효과에서 set 3개)
  const guildLinksQuery = useQuery<DiscordGuildLink[]>({
    queryKey: ["discord", "my-guild-links-all", user?.id],
    enabled: accountReady,
    queryFn: async () => (await discordApi.getMyGuildLinks()).guilds,
  });
  const discordGuildLinks = accountReady
    ? (guildLinksQuery.data ?? EMPTY_GUILD_LINKS)
    : EMPTY_GUILD_LINKS;
  const isLoadingGuildLinks = accountReady && guildLinksQuery.isFetching;
  const guildLinksError =
    accountReady && guildLinksQuery.isError && !guildLinksQuery.isFetching
      ? "연동 서버 목록을 불러오지 못했습니다."
      : null;

  if (isLoading) {
    return (
      <div className="flex items-center justify-center flex-grow">
        <LoadingSpinner size="lg" />
      </div>
    );
  }

  if (!isAuthenticated || !user) {
    return null;
  }

  const handleSyncDiscordAvatar = async () => {
    setIsSyncingAvatar(true);
    try {
      await userApi.syncDiscordAvatar();
      await fetchUser();
      addToast("Discord 프로필 사진으로 동기화되었습니다.", "success");
    } catch (err: any) {
      const msg = err?.response?.data?.message || "동기화에 실패했습니다.";
      addToast(msg, "error");
    } finally {
      setIsSyncingAvatar(false);
    }
  };

  const handleAddBotToServer = async () => {
    setIsAddingBot(true);
    try {
      const { url } = await discordApi.getGuildInstallUrl();
      window.location.href = url;
    } catch (err: any) {
      const msg =
        err?.response?.data?.message || "봇 추가 링크 생성에 실패했습니다.";
      addToast(msg, "error");
      setIsAddingBot(false);
    }
  };

  const handleRefreshGuildLinks = async () => {
    const result = await guildLinksQuery.refetch();
    if (result.isError)
      addToast("연동 서버 목록을 불러오지 못했습니다.", "error");
  };

  const handleSettingChange = async (
    key: keyof UserSettings,
    value: boolean | string | null,
  ) => {
    const newSettings = { ...settings, [key]: value };
    setSettings(newSettings);

    // 테마 변경 시 next-themes에 즉시 반영
    if (key === "theme" && typeof value === "string") {
      setNextTheme(value);
    }

    try {
      await userApi.updateSettings({ [key]: value });
    } catch (error) {
      console.error("Settings update error:", error);
      // Revert on error
      setSettings(settings);
      if (key === "theme") {
        setNextTheme(settings.theme);
      }
    }
  };

  const handleLogout = async () => {
    setIsLoggingOut(true);
    try {
      await logout();
    } finally {
      setIsLoggingOut(false);
      setIsLogoutModalOpen(false);
    }
  };

  /**
   * 회원 탈퇴 확인 후 처리
   * - deleteAccount() 호출 시 서버 삭제 → 로컬 상태 초기화 → 홈 리다이렉트
   */
  const handleDeleteAccount = async () => {
    setIsDeletingAccount(true);
    try {
      await deleteAccount();
    } catch (error) {
      console.error("회원 탈퇴 오류:", error);
      addToast(
        "회원 탈퇴 중 오류가 발생했습니다. 잠시 후 다시 시도해주세요.",
        "error",
      );
    } finally {
      setIsDeletingAccount(false);
      setIsDeleteAccountModalOpen(false);
    }
  };

  /** 이의신청 제출 처리 */
  const handleSubmitAppeal = async () => {
    if (!appealReason.trim()) {
      addToast("이의신청 사유를 입력해주세요.", "error");
      return;
    }
    setIsSubmittingAppeal(true);
    try {
      const result = await appealApi.submit(appealReason.trim());
      setLatestAppeal(result);
      setIsAppealModalOpen(false);
      setAppealReason("");
      addToast(
        "이의신청이 접수되었습니다. 관리자 심사 후 처리됩니다.",
        "success",
      );
    } catch (error: any) {
      const msg =
        error?.response?.data?.message ??
        "이의신청 제출 중 오류가 발생했습니다.";
      addToast(msg, "error");
    } finally {
      setIsSubmittingAppeal(false);
    }
  };

  const showAppTab =
    desktop || enabledGames().some((game) => game.title === "LOL");

  const tabs = [
    { id: "accounts" as const, label: "계정·연결", icon: LinkIcon },
    { id: "notifications" as const, label: "알림", icon: Bell },
    { id: "privacy" as const, label: "개인정보", icon: Shield },
    { id: "appearance" as const, label: "화면·소리", icon: Palette },
    // 웹에선 앱 받기·연결된 PC, 앱에선 창 크기·자동 실행·진단까지
    {
      id: "app" as const,
      label: desktop ? "앱" : "데스크톱 앱",
      icon: MonitorDown,
    },
    { id: "about" as const, label: "정보", icon: Info },
    // 데스크톱 앱은 롤 밴픽용이다 — 롤을 꺼 둔 사이트의 웹 화면에서는 탭을 숨긴다.
  ].filter((tab) => tab.id !== "app" || showAppTab);

  const logoutButtons = (
    <>
      <button
        onClick={() => setIsLogoutModalOpen(true)}
        className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold text-accent-danger transition-colors hover:bg-accent-danger/10"
      >
        <LogOut className="h-4 w-4" />
        로그아웃
      </button>
      <button
        onClick={() => setIsDeleteAccountModalOpen(true)}
        className="rounded-lg px-3 py-1.5 text-left text-xs text-text-tertiary transition-colors hover:bg-accent-danger/10 hover:text-accent-danger"
      >
        회원 탈퇴
      </button>
    </>
  );

  return (
    // 시안 S1(2026-12-10): 왼쪽 메뉴 목록 + 오른쪽에 고른 묶음만. 예전엔 위 탭 + 긴 카드라
    // 앱(본문 680px)에서 「연결된 계정」이 두 화면 반을 스크롤해야 했다. 폰은 위 가로 탭.
    <div className="min-w-0 flex-grow p-3 sm:p-4 md:p-6 animate-fade-in">
      <div className="mx-auto flex max-w-6xl flex-col gap-4 md:flex-row md:items-start md:gap-8">
        <aside
          ref={navRef}
          style={navHeight ? { height: navHeight } : undefined}
          className="md:sticky md:top-4 md:flex md:w-52 md:shrink-0 md:flex-col"
        >
          <h1 className="mb-3 px-1 text-2xl font-bold text-text-primary md:mb-4 md:px-3">
            설정
          </h1>
          <nav
            aria-label="설정 메뉴"
            className="-mx-3 flex gap-1 overflow-x-auto px-3 pb-1 md:mx-0 md:flex-col md:gap-0.5 md:overflow-visible md:px-0 md:pb-0"
          >
            {tabs.map((tab) => (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                aria-current={activeTab === tab.id ? "page" : undefined}
                className={`flex shrink-0 items-center gap-2.5 whitespace-nowrap rounded-lg px-3 py-2 text-sm font-semibold transition-colors md:py-2.5 ${
                  activeTab === tab.id
                    ? "bg-bg-tertiary text-text-primary"
                    : "text-text-tertiary hover:bg-bg-tertiary/50 hover:text-text-secondary"
                }`}
              >
                <tab.icon
                  className={`h-4 w-4 shrink-0 ${activeTab === tab.id ? "text-accent-primary" : ""}`}
                />
                {tab.label}
              </button>
            ))}
          </nav>
          {/* 로그아웃·탈퇴 — 넓은 화면은 메뉴 맨 아래 */}
          <div className="mt-auto hidden flex-col items-start gap-0.5 pt-4 md:flex">
            {logoutButtons}
          </div>
        </aside>

        <div className="min-w-0 max-w-3xl flex-1">
          <h2 className="mb-3 hidden text-base font-bold text-text-primary md:block">
            {tabs.find((t) => t.id === activeTab)?.label}
          </h2>
          <div className="min-w-0">
            {activeTab === "accounts" && (
              <div className="space-y-4">
                {/* 밴/제재 상태 배너 + 이의신청 UI */}
                {(user?.isBanned || user?.isRestricted) && (
                  <div className="p-4 bg-accent-danger/10 border border-accent-danger/30 rounded-lg">
                    <div className="flex items-start gap-3">
                      <AlertCircle className="h-5 w-5 text-accent-danger flex-shrink-0 mt-0.5" />
                      <div className="flex-1">
                        <p className="font-semibold text-accent-danger">
                          {user.isBanned
                            ? "계정이 정지되었습니다"
                            : "계정이 임시 제재되었습니다"}
                        </p>
                        {user.isBanned && user.banReason && (
                          <p className="text-sm text-text-secondary mt-1">
                            사유: {user.banReason}
                          </p>
                        )}
                        {user.isRestricted && user.restrictedUntil && (
                          <p className="text-sm text-text-secondary mt-1">
                            제재 해제 예정:{" "}
                            {new Date(user.restrictedUntil).toLocaleDateString(
                              "ko-KR",
                            )}
                          </p>
                        )}

                        {/* 이의신청 상태 표시 */}
                        {latestAppeal ? (
                          <div className="mt-3 p-3 bg-bg-secondary rounded-lg">
                            {latestAppeal.status === "PENDING" && (
                              <p className="text-sm text-accent-warning font-medium">
                                ⏳ 이의신청 심사 중입니다.
                              </p>
                            )}
                            {latestAppeal.status === "APPROVED" && (
                              <p className="text-sm text-accent-success font-medium">
                                ✅ 이의신청이 승인되었습니다. 페이지를
                                새로고침해주세요.
                              </p>
                            )}
                            {latestAppeal.status === "REJECTED" && (
                              <div>
                                <p className="text-sm text-accent-danger font-medium">
                                  ❌ 이의신청이 거절되었습니다.
                                </p>
                                {latestAppeal.adminNote && (
                                  <p className="text-sm text-text-secondary mt-1">
                                    관리자 메모: {latestAppeal.adminNote}
                                  </p>
                                )}
                              </div>
                            )}
                          </div>
                        ) : (
                          <Button
                            size="sm"
                            variant="outline"
                            className="mt-3"
                            onClick={() => setIsAppealModalOpen(true)}
                          >
                            이의신청하기
                          </Button>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {/*
                  계정 연결 — 예전 「내전 참여 준비」 3단계(한 단계마다 큰 줄) + 「게임 계정」 카드를
                  줄마다 상태·버튼 하나로 합쳤다(2026-12-10, 시안 S1). 다 끝나면 제목 옆 「3/3 ✓」.
                  설정은 게임 무관 화면이라 롤·배그 계정을 같이 둔다(롤은 모달, 배그는 닉네임 조회 화면).
                  꺼 둔 게임의 줄은 보이지 않는다 — 배그 전용 사이트에 라이엇 줄이 남아 있었다.
                */}
                {(() => {
                  const hasDiscord = !!user?.authProviders?.some(
                    (p: any) => p.provider === "DISCORD",
                  );
                  const primaryRiot = user?.riotAccounts?.[0];
                  const hasRiot = !!primaryRiot;
                  const hasRoles = !!primaryRiot?.mainRole;
                  const pubgEnabled = enabledGames().some(
                    (g) => g.title === "PUBG",
                  );
                  const lolEnabled = enabledGames().some(
                    (g) => g.title === "LOL",
                  );
                  const rows: {
                    key: string;
                    title: string;
                    desc: string;
                    done: boolean;
                    action: React.ReactNode;
                  }[] = [
                    {
                      key: "discord",
                      title: "디스코드",
                      desc: hasDiscord
                        ? "연결됨 · 로그인에 사용"
                        : "로그인에 사용한 디스코드 계정",
                      done: hasDiscord,
                      action: hasDiscord ? (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={handleSyncDiscordAvatar}
                          disabled={isSyncingAvatar}
                          className="flex items-center gap-1.5"
                        >
                          {isSyncingAvatar ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <RefreshCw className="h-3.5 w-3.5" />
                          )}
                          사진 동기화
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          onClick={() => {
                            const apiUrl =
                              process.env.NEXT_PUBLIC_API_URL ||
                              "http://localhost:4000";
                            // 디스코드 연동 — Next 페이지가 아니라 API(OAuth) 주소라 브라우저가 실제로 이동해야 한다
                            // eslint-disable-next-line @next/next/no-location-assign-relative-destination
                            window.location.href = `${apiUrl}/auth/link/discord`;
                          }}
                        >
                          연동하기
                        </Button>
                      ),
                    },
                    ...(lolEnabled
                      ? [
                          {
                            key: "riot",
                            title: "라이엇(롤)",
                            desc: hasRiot
                              ? `${primaryRiot.gameName}#${primaryRiot.tagLine}`
                              : "소환사명으로 계정 인증",
                            done: hasRiot,
                            action: (
                              <Button
                                size="sm"
                                variant={hasRiot ? "outline" : "primary"}
                                onClick={() => {
                                  if (hasRiot) {
                                    router.push(gameAccountSettingsPath("LOL"));
                                    return;
                                  }
                                  setShowRiotModal(true);
                                }}
                              >
                                {hasRiot ? "계정 관리" : "연동하기"}
                              </Button>
                            ),
                          },
                          {
                            key: "roles",
                            title: "역할·선호 챔피언",
                            desc: hasRoles
                              ? `주 ${getRoleLabel(primaryRiot?.mainRole) ?? primaryRiot?.mainRole}${
                                  primaryRiot?.subRole
                                    ? ` · 부 ${getRoleLabel(primaryRiot.subRole) ?? primaryRiot.subRole}`
                                    : ""
                                }`
                              : "주/부 역할과 선호 챔피언",
                            done: hasRoles,
                            action: !hasRiot ? null : (
                              <Button
                                size="sm"
                                variant={hasRoles ? "outline" : "primary"}
                                onClick={() =>
                                  router.push(gameAccountSettingsPath("LOL"))
                                }
                              >
                                {hasRoles ? "수정" : "설정하기"}
                              </Button>
                            ),
                          },
                        ]
                      : []),
                    ...(pubgEnabled
                      ? [
                          {
                            key: "pubg",
                            title: "배틀그라운드",
                            desc:
                              pubgAccountCount > 0
                                ? `연동됨 · 계정 ${pubgAccountCount}개`
                                : "연결 안 됨 · 배그 내전에 필요",
                            done: pubgAccountCount > 0,
                            action: (
                              <Button
                                size="sm"
                                variant={
                                  pubgAccountCount > 0 ? "outline" : "primary"
                                }
                                onClick={() =>
                                  router.push(gameAccountSettingsPath("PUBG"))
                                }
                              >
                                {pubgAccountCount > 0
                                  ? "계정 관리"
                                  : "등록하기"}
                              </Button>
                            ),
                          },
                        ]
                      : []),
                  ];
                  // 준비 단계 수는 보이는 줄 수를 따른다(꺼 둔 게임은 세지 않는다)
                  const doneCount = rows.filter((row) => row.done).length;
                  const allDone = doneCount === rows.length;
                  return (
                    <Card>
                      <CardHeader>
                        <div className="flex items-center gap-3">
                          <CardTitle>계정 연결</CardTitle>
                          <span
                            className={`ml-auto whitespace-nowrap text-xs font-bold ${
                              allDone
                                ? "text-accent-success"
                                : "text-accent-warning"
                            }`}
                          >
                            내전 참여 준비 {doneCount}/{rows.length}
                            {allDone ? " ✓" : ""}
                          </span>
                        </div>
                        {lolEnabled && !hasRiot && (
                          <p className="mt-1 text-sm text-text-secondary">
                            처음이면 라이엇 계정부터 — 소환사명 입력 → 역할·선호
                            챔피언 선택까지 1~2분이면 끝나요.
                          </p>
                        )}
                      </CardHeader>
                      <CardContent className="pt-0">
                        {rows.map((row) => (
                          <div
                            key={row.key}
                            className="flex items-center gap-3 border-t border-bg-tertiary py-3 first:border-t-0"
                          >
                            <span
                              className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${
                                row.done
                                  ? "bg-accent-success/15 text-accent-success"
                                  : "bg-bg-tertiary text-text-tertiary"
                              }`}
                            >
                              {row.done ? (
                                <Check className="h-3.5 w-3.5" />
                              ) : (
                                <span className="h-1.5 w-1.5 rounded-full bg-current" />
                              )}
                            </span>
                            <div className="min-w-0 flex-1">
                              <p className="font-semibold text-text-primary">
                                {row.title}
                              </p>
                              <p className="truncate text-xs text-text-tertiary">
                                {row.desc}
                              </p>
                            </div>
                            {row.action}
                          </div>
                        ))}
                      </CardContent>
                    </Card>
                  );
                })()}

                {/* 디스코드 서버 — 예전 「봇 추가」 카드와 「연동한 서버」 카드를 하나로 */}
                <Card>
                  <CardHeader>
                    <div className="flex items-start gap-3">
                      <div className="min-w-0 flex-1">
                        <CardTitle>디스코드 서버</CardTitle>
                        <p className="mt-1 text-sm text-text-secondary">
                          봇이 있는 내 서버에서 내전 음성 채널이 자동으로
                          생겨요. 승인된 서버는 방 만들 때 고를 수 있어요.
                        </p>
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={handleRefreshGuildLinks}
                        disabled={isLoadingGuildLinks}
                        className="shrink-0"
                        aria-label="서버 목록 새로고침"
                      >
                        <RefreshCw
                          className={`h-4 w-4 ${isLoadingGuildLinks ? "animate-spin" : ""}`}
                        />
                      </Button>
                      <Button
                        size="sm"
                        onClick={handleAddBotToServer}
                        disabled={isAddingBot}
                        className="shrink-0"
                      >
                        {isAddingBot ? (
                          <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                        ) : null}
                        봇 추가
                      </Button>
                    </div>
                  </CardHeader>
                  <CardContent className="pt-0">
                    {isLoadingGuildLinks ? (
                      <div className="flex justify-center py-6">
                        <LoadingSpinner />
                      </div>
                    ) : guildLinksError ? (
                      <div className="rounded-lg bg-accent-danger/10 p-3 text-sm text-accent-danger">
                        {guildLinksError}
                      </div>
                    ) : discordGuildLinks.length === 0 ? (
                      <p className="rounded-lg bg-bg-tertiary/50 p-3 text-sm text-text-secondary">
                        아직 연동한 서버가 없어요. 「봇 추가」로 내 서버에 봇을
                        넣으면 여기에 나와요.
                      </p>
                    ) : (
                      discordGuildLinks.map((guild) => {
                        const statusMeta =
                          DISCORD_GUILD_STATUS_META[guild.status];
                        return (
                          <div
                            key={guild.guildId}
                            className="flex items-center gap-3 border-t border-bg-tertiary py-3 first:border-t-0"
                          >
                            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-bg-tertiary">
                              <Server className="h-4 w-4 text-accent-primary" />
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="flex min-w-0 items-center gap-2">
                                <p className="truncate font-semibold text-text-primary">
                                  {guild.guildName || "이름 미확인 서버"}
                                </p>
                                <Badge variant={statusMeta.variant} size="sm">
                                  {statusMeta.label}
                                </Badge>
                              </div>
                              <p className="truncate text-xs text-text-tertiary">
                                {statusMeta.description}
                              </p>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </CardContent>
                </Card>

                {/* Riot 계정 연동 모달 */}
                <AddAccountModal
                  isOpen={showRiotModal}
                  onClose={() => setShowRiotModal(false)}
                  onAccountAdded={() => {
                    fetchAccounts();
                    fetchUser();
                    setShowRiotModal(false);
                  }}
                />
              </div>
            )}

            {activeTab === "notifications" && (
              <Card>
                <CardContent className="space-y-1 pt-5">
                  {settingsLoading ? (
                    <div className="flex justify-center py-8">
                      <LoadingSpinner />
                    </div>
                  ) : (
                    <>
                      <div className="mb-2">
                        <h3 className="mb-1 text-xs font-bold text-text-tertiary">
                          소셜 알림
                        </h3>
                        <div>
                          {/*
                            친구 요청·수락 알림 스위치는 뺐다. 친구·클랜 관련은 알림(종)이
                            아니라 친구창 "대기" 탭에서 보여서 끌 대상이 없다(2026-09-22).
                            DB 필드(notifyFriendRequest/Accepted)는 남겨 둔다.
                          */}
                          <div className="flex items-center justify-between gap-4 border-b border-bg-tertiary py-2.5 last:border-b-0">
                            <div>
                              <p className="font-medium text-text-primary">
                                팀 초대
                              </p>
                              <p className="text-sm text-text-secondary">
                                팀에 초대되었을 때 알림
                              </p>
                            </div>
                            <Switch
                              checked={settings.notifyTeamInvite}
                              onCheckedChange={(on) =>
                                handleSettingChange("notifyTeamInvite", on)
                              }
                              aria-label="{step.title}"
                            />
                          </div>
                        </div>
                      </div>

                      <div className="mb-2">
                        <h3 className="mb-1 text-xs font-bold text-text-tertiary">
                          경기 알림
                        </h3>
                        <div>
                          <div className="flex items-center justify-between gap-4 border-b border-bg-tertiary py-2.5 last:border-b-0">
                            <div>
                              <p className="font-medium text-text-primary">
                                경기 시작
                              </p>
                              <p className="text-sm text-text-secondary">
                                경기가 시작될 때 알림
                              </p>
                            </div>
                            <Switch
                              checked={settings.notifyMatchStart}
                              onCheckedChange={(on) =>
                                handleSettingChange("notifyMatchStart", on)
                              }
                              aria-label="경기 시작"
                            />
                          </div>
                          <div className="flex items-center justify-between gap-4 border-b border-bg-tertiary py-2.5 last:border-b-0">
                            <div>
                              <p className="font-medium text-text-primary">
                                경기 결과
                              </p>
                              <p className="text-sm text-text-secondary">
                                경기 결과가 등록되었을 때 알림
                              </p>
                            </div>
                            <Switch
                              checked={settings.notifyMatchResult}
                              onCheckedChange={(on) =>
                                handleSettingChange("notifyMatchResult", on)
                              }
                              aria-label="경기 결과"
                            />
                          </div>
                        </div>
                      </div>

                      <div className="mb-2">
                        <h3 className="mb-1 text-xs font-bold text-text-tertiary">
                          커뮤니티 알림
                        </h3>
                        <div>
                          <div className="flex items-center justify-between gap-4 border-b border-bg-tertiary py-2.5 last:border-b-0">
                            <div>
                              <p className="font-medium text-text-primary">
                                멘션
                              </p>
                              <p className="text-sm text-text-secondary">
                                다른 사용자가 나를 멘션했을 때 알림
                              </p>
                            </div>
                            <Switch
                              checked={settings.notifyMention}
                              onCheckedChange={(on) =>
                                handleSettingChange("notifyMention", on)
                              }
                              aria-label="멘션"
                            />
                          </div>
                          <div className="flex items-center justify-between gap-4 border-b border-bg-tertiary py-2.5 last:border-b-0">
                            <div>
                              <p className="font-medium text-text-primary">
                                댓글
                              </p>
                              <p className="text-sm text-text-secondary">
                                내 게시글에 댓글이 달렸을 때 알림
                              </p>
                            </div>
                            <Switch
                              checked={settings.notifyComment}
                              onCheckedChange={(on) =>
                                handleSettingChange("notifyComment", on)
                              }
                              aria-label="댓글"
                            />
                          </div>
                          <div className="flex items-center justify-between gap-4 border-b border-bg-tertiary py-2.5 last:border-b-0">
                            <div>
                              <p className="font-medium text-text-primary">
                                클랜 활동
                              </p>
                              <p className="text-sm text-text-secondary">
                                클랜 관련 활동 알림
                              </p>
                            </div>
                            <Switch
                              checked={settings.notifyClanActivity}
                              onCheckedChange={(on) =>
                                handleSettingChange("notifyClanActivity", on)
                              }
                              aria-label="클랜 활동"
                            />
                          </div>
                        </div>
                      </div>

                      <div>
                        <h3 className="mb-1 text-xs font-bold text-text-tertiary">
                          기타
                        </h3>
                        <div className="flex items-center justify-between py-3">
                          <div>
                            <p className="font-medium text-text-primary">
                              시스템 알림
                            </p>
                            <p className="text-sm text-text-secondary">
                              중요한 시스템 공지사항 알림
                            </p>
                          </div>
                          <Switch
                            checked={settings.notifySystem}
                            onCheckedChange={(on) =>
                              handleSettingChange("notifySystem", on)
                            }
                            aria-label="시스템 알림"
                          />
                        </div>
                      </div>
                    </>
                  )}
                </CardContent>
              </Card>
            )}

            {activeTab === "privacy" && (
              <Card>
                <CardContent className="space-y-1 pt-5">
                  {settingsLoading ? (
                    <div className="flex justify-center py-8">
                      <LoadingSpinner />
                    </div>
                  ) : (
                    <>
                      <div className="flex items-center justify-between gap-4 border-b border-bg-tertiary py-2.5 last:border-b-0">
                        <div>
                          <p className="font-medium text-text-primary">
                            온라인 상태 표시
                          </p>
                          <p className="text-sm text-text-secondary">
                            접속 중일 때 온라인 상태를 표시합니다
                          </p>
                        </div>
                        <Switch
                          checked={settings.showOnlineStatus}
                          onCheckedChange={(on) =>
                            handleSettingChange("showOnlineStatus", on)
                          }
                          aria-label="온라인 상태 표시"
                        />
                      </div>
                      {/* 롤 공개 설정 — 롤을 꺼 둔 사이트에서는 보이지 않는다 */}
                      {enabledGames().some((g) => g.title === "LOL") && (
                        <>
                          <div className="flex items-center justify-between gap-4 border-b border-bg-tertiary py-2.5 last:border-b-0">
                            <div>
                              <p className="font-medium text-text-primary">
                                Riot 계정 공개
                              </p>
                              <p className="text-sm text-text-secondary">
                                연동된 Riot 계정 정보를 다른 사용자에게
                                공개합니다
                              </p>
                            </div>
                            <Switch
                              checked={settings.showRiotAccounts}
                              onCheckedChange={(on) =>
                                handleSettingChange("showRiotAccounts", on)
                              }
                              aria-label="Riot 계정 공개"
                            />
                          </div>
                          <div className="flex items-center justify-between gap-4 border-b border-bg-tertiary py-2.5 last:border-b-0">
                            <div>
                              <p className="font-medium text-text-primary">
                                챔피언 통계 공개
                              </p>
                              <p className="text-sm text-text-secondary">
                                선호 챔피언 및 내전 모스트 챔피언을 공개합니다
                              </p>
                            </div>
                            <Switch
                              checked={settings.showChampionStats}
                              onCheckedChange={(on) =>
                                handleSettingChange("showChampionStats", on)
                              }
                              aria-label="챔피언 통계 공개"
                            />
                          </div>
                        </>
                      )}
                      <div className="flex items-center justify-between py-3">
                        <div>
                          <p className="font-medium text-text-primary">
                            친구 요청 허용
                          </p>
                          <p className="text-sm text-text-secondary">
                            다른 사용자가 친구 요청을 보낼 수 있습니다
                          </p>
                        </div>
                        <Switch
                          checked={settings.allowFriendRequests}
                          onCheckedChange={(on) =>
                            handleSettingChange("allowFriendRequests", on)
                          }
                          aria-label="친구 요청 허용"
                        />
                      </div>
                    </>
                  )}
                </CardContent>
              </Card>
            )}

            {activeTab === "appearance" && (
              <Card>
                <CardContent className="space-y-4 pt-5">
                  <div>
                    <Label>테마</Label>
                    <div className="grid grid-cols-3 gap-3 mt-2">
                      <button
                        onClick={() => handleSettingChange("theme", "dark")}
                        className={`p-4 rounded-lg border-2 transition-colors ${
                          settings.theme === "dark"
                            ? "border-accent-primary bg-bg-tertiary"
                            : "border-bg-tertiary bg-bg-tertiary hover:border-accent-primary/50"
                        }`}
                      >
                        <div className="h-8 bg-[#0f0f0f] rounded mb-2" />
                        <p className="text-sm text-text-primary">다크</p>
                      </button>
                      <button
                        onClick={() => handleSettingChange("theme", "light")}
                        className={`p-4 rounded-lg border-2 transition-colors ${
                          settings.theme === "light"
                            ? "border-accent-primary bg-bg-tertiary"
                            : "border-bg-tertiary bg-bg-tertiary hover:border-accent-primary/50"
                        }`}
                      >
                        <div className="h-8 bg-[#f0f0f0] rounded mb-2" />
                        <p className="text-sm text-text-primary">라이트</p>
                      </button>
                      <button
                        onClick={() => handleSettingChange("theme", "system")}
                        className={`p-4 rounded-lg border-2 transition-colors ${
                          settings.theme === "system"
                            ? "border-accent-primary bg-bg-tertiary"
                            : "border-bg-tertiary bg-bg-tertiary hover:border-accent-primary/50"
                        }`}
                      >
                        <div className="h-8 bg-gradient-to-r from-[#0f0f0f] to-[#f0f0f0] rounded mb-2" />
                        <p className="text-sm text-text-primary">시스템</p>
                      </button>
                    </div>
                  </div>
                  <div className="border-t border-bg-tertiary pt-5">
                    <div className="flex items-center justify-between gap-4">
                      <div className="flex items-start gap-3">
                        <div className="mt-0.5 rounded-lg bg-bg-tertiary p-2 text-text-secondary">
                          {sfxEnabled ? (
                            <Volume2 className="h-4 w-4" />
                          ) : (
                            <VolumeX className="h-4 w-4" />
                          )}
                        </div>
                        <div>
                          <p className="font-medium text-text-primary">
                            게임 효과음
                          </p>
                          <p className="mt-1 text-sm text-text-secondary">
                            입찰, 카운트다운, 팀 편성 동작의 효과음을 조절합니다
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={sfxEnabled}
                        onClick={() => setSfxEnabled(!sfxEnabled)}
                        className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${
                          sfxEnabled ? "bg-accent-primary" : "bg-bg-elevated"
                        }`}
                      >
                        <span
                          className={`absolute left-1 top-1 h-5 w-5 rounded-full bg-white transition-transform ${
                            sfxEnabled ? "translate-x-5" : "translate-x-0"
                          }`}
                        />
                        <span className="sr-only">
                          게임 효과음 켜기 또는 끄기
                        </span>
                      </button>
                    </div>

                    <div className={`mt-5 ${sfxEnabled ? "" : "opacity-45"}`}>
                      <div className="mb-2 flex items-center justify-between">
                        <Label htmlFor="sfx-volume">효과음 크기</Label>
                        <span className="text-sm font-semibold text-text-secondary">
                          {Math.round(sfxVolume * 100)}%
                        </span>
                      </div>
                      <div className="flex items-center gap-3">
                        <VolumeX className="h-4 w-4 shrink-0 text-text-muted" />
                        <input
                          id="sfx-volume"
                          type="range"
                          min="0"
                          max="100"
                          step="1"
                          value={Math.round(sfxVolume * 100)}
                          disabled={!sfxEnabled}
                          onChange={(event) =>
                            setSfxVolume(Number(event.target.value) / 100)
                          }
                          className="h-2 w-full cursor-pointer accent-accent-primary disabled:cursor-not-allowed"
                        />
                        <Volume2 className="h-4 w-4 shrink-0 text-text-muted" />
                      </div>
                      <button
                        type="button"
                        disabled={!sfxEnabled}
                        onClick={() => void playSfx(GAME_SFX.bid)}
                        className="mt-3 rounded-lg border border-bg-elevated px-3 py-2 text-xs font-semibold text-text-secondary transition-colors hover:border-accent-primary/50 hover:text-text-primary disabled:cursor-not-allowed"
                      >
                        현재 크기로 미리듣기
                      </button>
                    </div>
                  </div>
                  <CosmeticFxSection />
                </CardContent>
              </Card>
            )}

            {activeTab === "app" && showAppTab && (
              <div className="space-y-4">
                {/* 앱(0.1.5+) — 롤 클라이언트처럼 창 크기 세 가지 */}
                {desktop && (
                  <Card>
                    <CardContent className="pt-5">
                      <WindowSizeSection />
                    </CardContent>
                  </Card>
                )}
                {/* 자동 실행·연결된 PC(웹이면 앱 받기) */}
                <DesktopAppSection />
                {/* 앱 안에서만 — 사이트↔앱 본체 통로 진단(실제 PC 문제를 원격으로 보려고) */}
                {desktop && (
                  <Card>
                    <CardContent className="pt-5">
                      <DesktopDiagnostics />
                    </CardContent>
                  </Card>
                )}
              </div>
            )}

            {activeTab === "about" && (
              <div className="space-y-4">
                <Card>
                  <CardHeader>
                    <CardTitle>서비스 정보</CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-0">
                    <InfoRow label="서비스 이름" value="DROP.ing" />
                    <InfoRow
                      label="버전"
                      value={process.env.NEXT_PUBLIC_APP_VERSION ?? "—"}
                      mono
                    />
                    <InfoRow label="제작" value="Harumaroon" />
                    <InfoRow
                      label="문의"
                      value="nexuscshelper@gmail.com"
                      accent
                      href="mailto:nexuscshelper@gmail.com"
                    />
                    <div className="pt-4 mt-3 border-t border-bg-tertiary">
                      <p className="text-xs text-text-tertiary leading-relaxed">
                        &copy; {new Date().getFullYear()} Harumaroon. All rights
                        reserved.
                      </p>
                      <p className="text-xs text-text-tertiary leading-relaxed mt-1">
                        DROP.ing isn&apos;t endorsed by KRAFTON, Inc. and
                        doesn&apos;t reflect the views or opinions of KRAFTON or
                        anyone officially involved in producing or managing
                        PUBG: BATTLEGROUNDS. PUBG: BATTLEGROUNDS and KRAFTON are
                        trademarks or registered trademarks of KRAFTON, Inc.
                      </p>
                    </div>
                  </CardContent>
                </Card>

                {/* 약관은 전용 페이지로 연결 — 내용 이중 관리 방지 */}
                <LegalLink href="/terms" label="서비스 이용약관" />
                <LegalLink href="/privacy" label="개인정보 처리방침" />
                <LegalSection
                  title="오픈소스 라이선스"
                  content={OPEN_SOURCE_NOTICE}
                />
              </div>
            )}
          </div>

          {/* 폰 — 로그아웃·탈퇴는 내용 아래 */}
          <div className="mt-6 flex flex-wrap items-center justify-end gap-2 border-t border-bg-tertiary pt-4 md:hidden">
            {logoutButtons}
          </div>
        </div>
      </div>

      <ConfirmModal
        isOpen={isLogoutModalOpen}
        onClose={() => setIsLogoutModalOpen(false)}
        onConfirm={handleLogout}
        title="로그아웃"
        message="로그아웃 하시겠습니까?"
        confirmText="로그아웃"
        cancelText="취소"
        variant="danger"
        isLoading={isLoggingOut}
      />

      {/* 회원 탈퇴 확인 모달 — 되돌릴 수 없음을 명확히 안내 */}
      <ConfirmModal
        isOpen={isDeleteAccountModalOpen}
        onClose={() => setIsDeleteAccountModalOpen(false)}
        onConfirm={handleDeleteAccount}
        title="회원 탈퇴"
        message="정말로 탈퇴하시겠습니까? 이 작업은 되돌릴 수 없습니다."
        confirmText="탈퇴하기"
        cancelText="취소"
        variant="danger"
        isLoading={isDeletingAccount}
      />

      {/* 이의신청 모달 */}
      {isAppealModalOpen && (
        <div
          data-app-overlay
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60"
        >
          <div className="bg-bg-secondary rounded-xl p-6 w-full max-w-md shadow-xl border border-bg-tertiary">
            <h2 className="text-lg font-bold text-text-primary mb-2">
              이의신청
            </h2>
            <p className="text-sm text-text-secondary mb-4">
              제재에 이의가 있으시면 사유를 상세히 작성해주세요. 관리자 심사 후
              처리 결과를 알려드립니다.
            </p>
            <textarea
              value={appealReason}
              onChange={(e) => setAppealReason(e.target.value)}
              maxLength={1000}
              rows={5}
              placeholder="이의신청 사유를 입력해주세요. (최대 1000자)"
              className="w-full bg-bg-primary border border-bg-tertiary rounded-lg p-3 text-sm text-text-primary resize-none focus:outline-none focus:border-accent-primary"
            />
            <p className="text-xs text-text-tertiary text-right mt-1">
              {appealReason.length}/1000
            </p>
            <div className="flex gap-3 mt-4">
              <Button
                variant="outline"
                className="flex-1"
                onClick={() => {
                  setIsAppealModalOpen(false);
                  setAppealReason("");
                }}
                disabled={isSubmittingAppeal}
              >
                취소
              </Button>
              <Button
                className="flex-1"
                onClick={handleSubmitAppeal}
                disabled={isSubmittingAppeal || !appealReason.trim()}
              >
                {isSubmittingAppeal ? "제출 중..." : "제출하기"}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ─── Info row ─── */
function InfoRow({
  label,
  value,
  mono,
  accent,
  href,
}: {
  label: string;
  value: string;
  mono?: boolean;
  accent?: boolean;
  href?: string;
}) {
  const textClass = `text-sm font-medium ${mono ? "font-mono" : ""} ${accent ? "text-accent-primary" : "text-text-primary"}`;
  return (
    <div className="flex items-center justify-between py-2.5 border-b border-bg-tertiary last:border-b-0">
      <span className="text-text-secondary text-sm">{label}</span>
      {href ? (
        <a href={href} className={`${textClass} hover:underline`}>
          {value}
        </a>
      ) : (
        <span className={textClass}>{value}</span>
      )}
    </div>
  );
}

/* ─── 외부 약관 페이지 링크 버튼 ─── */
function LegalLink({ href, label }: { href: string; label: string }) {
  return (
    <Card>
      <Link
        href={href}
        className="w-full flex items-center justify-between px-6 py-4 hover:bg-bg-tertiary/50 transition-colors rounded-xl"
      >
        <span className="font-semibold text-text-primary">{label}</span>
        <ExternalLink className="h-4 w-4 text-text-tertiary" />
      </Link>
    </Card>
  );
}

/* ─── Collapsible legal section (오픈소스 라이선스용) ─── */
function LegalSection({ title, content }: { title: string; content: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Card>
      <button
        onClick={() => setOpen(!open)}
        className="w-full flex items-center justify-between px-6 py-4 text-left"
      >
        <span className="font-semibold text-text-primary">{title}</span>
        <ExternalLink
          className={`h-4 w-4 text-text-tertiary transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>
      {open && (
        <CardContent className="pt-0 px-6 pb-6">
          <div className="max-w-none text-text-secondary text-sm leading-relaxed whitespace-pre-line">
            {content}
          </div>
        </CardContent>
      )}
    </Card>
  );
}

/* ─── 오픈소스 라이선스 고지 ─── */
const OPEN_SOURCE_NOTICE = `DROP.ing은 다음의 오픈소스 소프트웨어를 사용하여 제작되었습니다.

프론트엔드
• Next.js (MIT License) – Vercel
• React (MIT License) – Meta Platforms
• Tailwind CSS (MIT License) – Tailwind Labs
• Zustand (MIT License) – Poimandres
• Lucide React (ISC License) – Lucide Contributors
• Socket.IO Client (MIT License) – Socket.IO

백엔드
• NestJS (MIT License) – Kamil Myśliwiec
• Prisma (Apache 2.0 License) – Prisma Data
• Socket.IO (MIT License) – Socket.IO
• Passport (MIT License) – Jared Hanson
• bcrypt (MIT License)

인프라 및 기타
• PostgreSQL (PostgreSQL License)
• Redis (BSD 3-Clause License)
• TypeScript (Apache 2.0 License) – Microsoft
• Turborepo (MIT License) – Vercel

게임 데이터
• PUBG Developer API – KRAFTON, Inc. 이용 약관에 따름

각 오픈소스 소프트웨어의 라이선스 전문은 해당 프로젝트의 공식 저장소에서 확인할 수 있습니다.`;
