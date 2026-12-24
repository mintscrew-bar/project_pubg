"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import { enabledGames, type GameTitle } from "@nexus/types";

/**
 * 이 서비스가 받는 방송 게임만 남긴다. 넥서스에서 갈라져 나와 기본값·옛 프로필에
 * LOL 이 남아 있으면, 화면엔 배그 체크박스만 보이는데 숨은 LOL 이 같이 저장 요청으로
 * 가서 서버가 「유효한 방송 게임을 선택해주세요」로 막았다. 비면 첫 게임(배그)으로.
 */
function activeGames(games?: GameTitle[] | null): GameTitle[] {
  const allowed = enabledGames().map((game) => game.title);
  const kept = (games ?? []).filter((game) => allowed.includes(game));
  return kept.length ? kept : allowed.slice(0, 1);
}
import {
  ExternalLink,
  Loader2,
  Pencil,
  Plus,
  Radio,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui";
import { ChannelVerifyModal } from "@/components/domain/ChannelVerifyModal";
import { useToast } from "@/components/ui/Toast";
import {
  streamerApi,
  userApi,
  type StreamerLink,
  type StreamerPlatform,
  type StreamerProfile,
} from "@/lib/api-client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { MY_STREAMER_PROFILES_KEY } from "@/lib/streamer-profiles-query";

const PLATFORMS: Array<{
  value: StreamerPlatform;
  label: string;
  placeholder: string;
}> = [
  {
    value: "CHZZK",
    label: "치지직",
    placeholder: "https://chzzk.naver.com/...",
  },
  {
    value: "SOOP",
    label: "SOOP",
    placeholder: "https://www.sooplive.com/station/...",
  },
  {
    value: "YOUTUBE",
    label: "유튜브",
    placeholder: "https://youtube.com/@...",
  },
];

// 받아 오기 전 빈 목록 — 그릴 때마다 새 배열이 생기지 않게 모듈 상수로 둔다
const EMPTY_PROFILES: StreamerProfile[] = [];
const EMPTY_LINKS: StreamerLink[] = [];

export function StreamerSettingsSection() {
  const { addToast } = useToast();
  const queryClient = useQueryClient();
  // 방송 채널·링크 목록은 React Query 로 — 예전엔 효과에서 reload() 로 setProfiles·
  // setLoading 했다(react-hooks/set-state-in-effect).
  const streamerQuery = useQuery({
    queryKey: ["settings", "streamer"],
    queryFn: async () => {
      const [profiles, links] = await Promise.all([
        userApi.getStreamerProfiles(),
        userApi.getStreamerLinks(),
      ]);
      return {
        profiles: profiles as StreamerProfile[],
        links: links as StreamerLink[],
      };
    },
  });
  const profiles = streamerQuery.data?.profiles ?? EMPTY_PROFILES;
  const links = streamerQuery.data?.links ?? EMPTY_LINKS;
  const loading = streamerQuery.isLoading;
  useEffect(() => {
    if (streamerQuery.isError)
      addToast("방송 설정을 불러오지 못했습니다.", "error");
  }, [streamerQuery.isError, addToast]);
  const [saving, setSaving] = useState(false);
  const [games, setGames] = useState<GameTitle[]>(() => activeGames());
  const [platform, setPlatform] = useState<StreamerPlatform>("CHZZK");
  const [channelUrl, setChannelUrl] = useState("");
  const [channelName, setChannelName] = useState("");
  const [verifying, setVerifying] = useState<StreamerPlatform | null>(null);
  const [linkLabel, setLinkLabel] = useState("");
  const [linkUrl, setLinkUrl] = useState("");
  const [linkImage, setLinkImage] = useState<File | null>(null);
  const [editingLink, setEditingLink] = useState<StreamerLink | null>(null);
  // SOOP 안내 카드에서 "채널 등록"을 누르면 아래 폼으로 시선을 옮기기 위한 참조
  const channelUrlRef = useRef<HTMLInputElement>(null);

  const multiGame = enabledGames().length > 1;
  const availablePlatforms = PLATFORMS.filter(
    (item) => !profiles.some((profile) => profile.platform === item.value),
  );
  const soopProfile = profiles.find((profile) => profile.platform === "SOOP");
  const selectedPlatform = availablePlatforms.some(
    (item) => item.value === platform,
  )
    ? platform
    : (availablePlatforms[0]?.value ?? "CHZZK");

  // 처리 뒤 새로고침 — 실패하면 예전처럼 던져서 부른 쪽 catch 가 받게 한다
  const reload = async () => {
    await streamerQuery.refetch({ throwOnError: true });
    // 방송 화면은 채널 등록 여부로 「조작」·「꾸미기」 탭을 보여 주고 숨긴다.
    // 「연결」 탭에서 채널을 등록·삭제하면 새로고침 없이 탭이 바로 바뀌도록 같이 갱신한다.
    void queryClient.invalidateQueries({ queryKey: MY_STREAMER_PROFILES_KEY });
  };

  const saveChannel = async () => {
    if (!channelUrl.trim()) return;
    setSaving(true);
    try {
      await userApi.upsertStreamerProfile({
        platform: selectedPlatform,
        channelUrl: channelUrl.trim(),
        channelName: channelName.trim() || undefined,
        games,
      });
      await reload();
      setChannelUrl("");
      setChannelName("");
      addToast("방송 채널을 저장했습니다.", "success");
    } catch (error: any) {
      addToast(
        error?.response?.data?.message || "채널 저장에 실패했습니다.",
        "error",
      );
    } finally {
      setSaving(false);
    }
  };

  const deleteChannel = async (value: StreamerPlatform) => {
    if (!confirm("이 방송 채널을 삭제할까요?")) return;
    await userApi.deleteStreamerProfile(value);
    await reload();
    addToast("방송 채널을 삭제했습니다.", "success");
  };

  /** SOOP 안내 카드 → 아래 채널 추가 폼을 SOOP으로 맞추고 URL 입력에 포커스 */
  const beginSoopRegister = () => {
    setPlatform("SOOP");
    channelUrlRef.current?.scrollIntoView({ block: "center" });
    channelUrlRef.current?.focus();
  };

  const connectChzzk = async () => {
    setSaving(true);
    try {
      const { url } = await streamerApi.startChzzkOAuth(games);
      window.location.assign(url);
    } catch (error: any) {
      addToast(
        error?.response?.data?.message || "치지직 연결을 시작하지 못했습니다.",
        "error",
      );
      setSaving(false);
    }
  };

  const saveLink = async () => {
    if (!linkLabel.trim() || !linkUrl.trim()) return;
    setSaving(true);
    try {
      const saved = editingLink
        ? await userApi.updateStreamerLink(editingLink.id, {
            label: linkLabel.trim(),
            url: linkUrl.trim(),
            order: editingLink.order,
          })
        : await userApi.createStreamerLink({
            label: linkLabel.trim(),
            url: linkUrl.trim(),
            order: links.length,
          });
      if (linkImage) {
        await userApi.uploadStreamerLinkImage(saved.id, linkImage);
      }
      await reload();
      setLinkLabel("");
      setLinkUrl("");
      setLinkImage(null);
      setEditingLink(null);
      addToast("방송 링크를 저장했습니다.", "success");
    } catch (error: any) {
      addToast(
        error?.response?.data?.message || "링크 저장에 실패했습니다.",
        "error",
      );
    } finally {
      setSaving(false);
    }
  };

  const beginEditLink = (link: StreamerLink) => {
    setEditingLink(link);
    setLinkLabel(link.label);
    setLinkUrl(link.url);
    setLinkImage(null);
  };

  const cancelEditLink = () => {
    setEditingLink(null);
    setLinkLabel("");
    setLinkUrl("");
    setLinkImage(null);
  };

  const deleteLink = async (id: string) => {
    if (!confirm("이 링크를 삭제할까요?")) return;
    await userApi.deleteStreamerLink(id);
    await reload();
    addToast("방송 링크를 삭제했습니다.", "success");
  };

  const toggleChannelGame = async (
    profile: StreamerProfile,
    game: GameTitle,
  ) => {
    const current = activeGames(profile.games);
    const next = current.includes(game)
      ? current.filter((item) => item !== game)
      : [...current, game];
    if (next.length === 0) {
      addToast("게임을 하나 이상 선택해주세요.", "error");
      return;
    }
    setSaving(true);
    try {
      await userApi.updateStreamerGames(profile.platform, next);
      await reload();
      addToast("방송 게임을 저장했습니다.", "success");
    } catch {
      addToast("방송 게임을 저장하지 못했습니다.", "error");
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <Card>
        <CardContent className="flex justify-center py-12">
          <Loader2 className="h-5 w-5 animate-spin text-accent-primary" />
        </CardContent>
      </Card>
    );
  }

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Radio className="h-5 w-5 text-accent-primary" />
            방송 채널
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* 게임이 하나뿐인 사이트에서는 고를 게 없다 — 칸을 아예 안 그린다 */}
          {multiGame && (
            <fieldset className="flex flex-wrap gap-4 rounded-lg border border-bg-elevated p-3">
              <legend className="px-1 text-sm font-semibold">
                연결할 채널의 방송 게임
              </legend>
              {enabledGames().map((game) => (
                <label
                  key={game.title}
                  className="flex items-center gap-2 text-sm"
                >
                  <input
                    type="checkbox"
                    checked={games.includes(game.title)}
                    disabled={saving}
                    onChange={() =>
                      setGames((current) =>
                        current.includes(game.title)
                          ? current.length > 1
                            ? current.filter((item) => item !== game.title)
                            : current
                          : [...current, game.title],
                      )
                    }
                  />
                  {game.label}
                </label>
              ))}
              <p className="w-full text-xs text-text-muted">
                두 게임 모두 선택할 수 있습니다. 선택한 게임의 스트리머 목록에
                노출됩니다.
              </p>
            </fieldset>
          )}
          {/*
            플랫폼별 인증 경로 안내. 치지직은 OAuth 한 번으로 끝나지만
            SOOP은 OAuth를 쓸 수 없어 코드 대조를 거친다.
            경로가 서로 다르므로 두 카드를 같은 비중으로 나란히 둔다.
          */}
          <div className="grid gap-3 md:grid-cols-2">
            <div className="flex flex-col rounded-xl border border-[#00ffa3]/25 bg-[#00ffa3]/5 p-4">
              <p className="font-semibold text-text-primary">치지직</p>
              <p className="mt-1 text-xs text-text-muted">
                로그인 한 번으로 인증됩니다.
              </p>
              <Button
                onClick={connectChzzk}
                disabled={saving}
                className="mt-3 w-full sm:w-auto sm:self-start"
              >
                치지직으로 연결
              </Button>
            </div>

            <div className="flex flex-col rounded-xl border border-[#2b6fff]/25 bg-[#2b6fff]/5 p-4">
              <p className="font-semibold text-text-primary">SOOP</p>
              <p className="mt-1 text-xs text-text-muted">
                방송국 제목에 인증 코드를 붙여넣어 확인합니다.
              </p>
              {soopProfile?.verifiedAt ? (
                <span className="mt-3 flex items-center gap-1 text-xs font-semibold text-[#00d68f] sm:mt-auto">
                  <ShieldCheck className="h-4 w-4" /> 인증됨
                </span>
              ) : (
                <Button
                  variant="outline"
                  onClick={() =>
                    soopProfile ? setVerifying("SOOP") : beginSoopRegister()
                  }
                  disabled={saving}
                  className="mt-3 w-full sm:w-auto sm:self-start"
                >
                  {soopProfile ? "SOOP 채널 인증하기" : "SOOP 채널 등록"}
                </Button>
              )}
            </div>
          </div>

          <div className="space-y-2">
            {profiles.map((profile) => (
              <div
                key={profile.platform}
                className="flex flex-wrap items-center gap-3 rounded-xl bg-bg-tertiary/60 p-3"
              >
                <span className="w-14 text-xs font-bold text-text-secondary">
                  {
                    PLATFORMS.find((item) => item.value === profile.platform)
                      ?.label
                  }
                </span>
                <a
                  href={profile.channelUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="min-w-0 flex-1 truncate text-sm text-accent-primary hover:underline"
                >
                  {profile.channelName || profile.channelUrl}
                </a>
                {profile.verifiedAt ? (
                  <span className="flex items-center gap-1 text-xs font-semibold text-[#00d68f]">
                    <ShieldCheck className="h-4 w-4" /> 인증됨
                  </span>
                ) : profile.platform !== "YOUTUBE" ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setVerifying(profile.platform)}
                  >
                    코드로 인증
                  </Button>
                ) : null}
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => deleteChannel(profile.platform)}
                  aria-label="채널 삭제"
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
                {multiGame && (
                  <div className="flex w-full flex-wrap gap-4 border-t border-bg-elevated pt-2">
                    {enabledGames().map((game) => (
                      <label
                        key={game.title}
                        className="flex items-center gap-2 text-xs text-text-secondary"
                      >
                        <input
                          type="checkbox"
                          checked={activeGames(profile.games).includes(
                            game.title,
                          )}
                          disabled={saving}
                          onChange={() =>
                            void toggleChannelGame(profile, game.title)
                          }
                        />
                        {game.label}
                      </label>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>

          {profiles.length < 3 && (
            <div className="grid min-w-0 gap-2 md:grid-cols-[120px_minmax(0,1fr)_160px_auto]">
              <select
                value={selectedPlatform}
                onChange={(event) =>
                  setPlatform(event.target.value as StreamerPlatform)
                }
                className="min-w-0 rounded-lg border border-bg-tertiary bg-bg-primary px-3 py-2 text-sm text-text-primary"
              >
                {availablePlatforms.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.label}
                  </option>
                ))}
              </select>
              <input
                ref={channelUrlRef}
                value={channelUrl}
                onChange={(event) => setChannelUrl(event.target.value)}
                placeholder={
                  PLATFORMS.find((item) => item.value === selectedPlatform)
                    ?.placeholder
                }
                className="min-w-0 rounded-lg border border-bg-tertiary bg-bg-primary px-3 py-2 text-sm text-text-primary"
              />
              <input
                value={channelName}
                onChange={(event) => setChannelName(event.target.value)}
                placeholder="채널명 (선택)"
                className="min-w-0 rounded-lg border border-bg-tertiary bg-bg-primary px-3 py-2 text-sm text-text-primary"
              />
              <Button
                onClick={saveChannel}
                disabled={saving || !channelUrl.trim()}
              >
                <Plus className="mr-1 h-4 w-4" />
                추가
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>방송·커뮤니티 링크</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {links.map((link) => (
            <div
              key={link.id}
              className="flex min-w-0 flex-wrap items-center gap-2 rounded-xl bg-bg-tertiary/60 p-3 sm:flex-nowrap sm:gap-3"
            >
              <div className="relative h-10 w-14 flex-shrink-0 overflow-hidden rounded-lg bg-bg-primary">
                {link.imageUrl ? (
                  <Image
                    src={link.imageUrl}
                    alt=""
                    fill
                    unoptimized
                    className="object-cover"
                  />
                ) : (
                  <span className="flex h-full items-center justify-center">
                    <ExternalLink className="h-4 w-4 text-text-muted" />
                  </span>
                )}
              </div>
              <a
                href={link.url}
                target="_blank"
                rel="noreferrer"
                className="min-w-0 flex-1"
              >
                <p className="truncate text-sm font-semibold text-text-primary">
                  {link.label}
                </p>
                <p className="truncate text-xs text-text-muted">{link.url}</p>
              </a>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => beginEditLink(link)}
                aria-label="링크 수정"
              >
                <Pencil className="h-4 w-4" />
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => deleteLink(link.id)}
                aria-label="링크 삭제"
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          ))}
          <div className="grid min-w-0 gap-2 md:grid-cols-[180px_minmax(0,1fr)_auto]">
            <input
              value={linkLabel}
              onChange={(event) => setLinkLabel(event.target.value)}
              placeholder="링크 이름"
              className="min-w-0 rounded-lg border border-bg-tertiary bg-bg-primary px-3 py-2 text-sm text-text-primary"
            />
            <input
              value={linkUrl}
              onChange={(event) => setLinkUrl(event.target.value)}
              placeholder="https://..."
              className="min-w-0 rounded-lg border border-bg-tertiary bg-bg-primary px-3 py-2 text-sm text-text-primary"
            />
            <div className="flex flex-wrap gap-2">
              <label className="inline-flex cursor-pointer items-center rounded-lg border border-bg-tertiary px-3 py-2 text-xs text-text-secondary hover:border-accent-primary/40">
                이미지
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/gif,image/webp"
                  className="hidden"
                  onChange={(event) =>
                    setLinkImage(event.target.files?.[0] ?? null)
                  }
                />
              </label>
              <Button
                variant="outline"
                onClick={saveLink}
                disabled={saving || !linkLabel.trim() || !linkUrl.trim()}
              >
                {editingLink ? "수정 저장" : "링크 추가"}
              </Button>
              {editingLink && (
                <Button variant="ghost" onClick={cancelEditLink}>
                  취소
                </Button>
              )}
            </div>
          </div>
          {linkImage && (
            <p className="text-xs text-text-muted">
              선택한 이미지: {linkImage.name}
            </p>
          )}
        </CardContent>
      </Card>

      {verifying && (
        <ChannelVerifyModal
          platform={verifying}
          onClose={() => setVerifying(null)}
          onVerified={reload}
          addToast={addToast}
        />
      )}
    </>
  );
}
