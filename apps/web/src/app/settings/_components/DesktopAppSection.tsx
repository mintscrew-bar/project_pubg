"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Loader2, Monitor } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui";
import { Switch } from "@/components/ui/Switch";
import { useToast } from "@/components/ui/Toast";
import { desktopApi } from "@/lib/api-client";
import { useDesktopBridge } from "@/hooks/useDesktopBridge";
import { DESKTOP_DEVICE_ID_KEY } from "@/lib/desktop-session";

const DEVICES_QUERY_KEY = ["settings", "desktop-devices"] as const;

/** 마지막 접속 — 「방금」「3분 전」「2일 전」 */
function lastSeenLabel(iso: string | null): string {
  if (!iso) return "접속 기록 없음";
  const diffMin = Math.floor((Date.now() - new Date(iso).getTime()) / 60_000);
  if (diffMin < 1) return "방금 접속";
  if (diffMin < 60) return `${diffMin}분 전 접속`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour}시간 전 접속`;
  return `${Math.floor(diffHour / 24)}일 전 접속`;
}

function readThisDeviceId(): string | null {
  try {
    return localStorage.getItem(DESKTOP_DEVICE_ID_KEY);
  } catch {
    return null;
  }
}

/**
 * 설정 「데스크톱 앱」 — 연결된 PC 목록·끊기, 앱 안이면 자동 실행 스위치, 브라우저면 받기 링크.
 * (docs/features/2026-12-07-nexus-desktop-design.md 3·6절)
 */
export function DesktopAppSection() {
  const { addToast } = useToast();
  const queryClient = useQueryClient();
  const { ready, bridge } = useDesktopBridge();
  const [autostart, setAutostart] = useState<boolean | null>(null);
  const [thisDeviceId, setThisDeviceId] = useState<string | null>(null);

  const devicesQuery = useQuery({
    queryKey: DEVICES_QUERY_KEY,
    queryFn: desktopApi.listDevices,
  });

  // 이 PC 표시·자동 실행 상태는 앱 본체·브라우저 저장소에서 읽는다(외부 값 → 비동기 콜백으로만 반영)
  useEffect(() => {
    if (!bridge) return;
    let alive = true;
    bridge
      .getAutostart()
      .then((on) => {
        if (alive) setAutostart(on);
      })
      .catch(() => {});
    Promise.resolve().then(() => {
      if (alive) setThisDeviceId(readThisDeviceId());
    });
    return () => {
      alive = false;
    };
  }, [bridge]);

  const revoke = useMutation({
    mutationFn: (id: string) => desktopApi.revokeDevice(id),
    onSuccess: () => {
      addToast("PC 연결을 끊었습니다.", "success");
      void queryClient.invalidateQueries({ queryKey: DEVICES_QUERY_KEY });
    },
    onError: () => addToast("PC 연결을 끊지 못했습니다.", "error"),
  });

  const toggleAutostart = async (on: boolean) => {
    if (!bridge) return;
    setAutostart(on);
    try {
      await bridge.setAutostart(on);
    } catch {
      setAutostart(!on);
      addToast("자동 실행 설정을 바꾸지 못했습니다.", "error");
    }
  };

  const devices = devicesQuery.data ?? [];

  return (
    <Card>
      <CardHeader>
        <CardTitle>데스크톱 앱</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-text-secondary">
          DROP.ing 데스크톱 앱은 내전 밴픽 중 상대 정보와 방송 밴픽 화면을
          보여줍니다. 롤 클라이언트는 읽기만 합니다.
        </p>

        {ready && !bridge && (
          <Link
            href="/download"
            className="inline-flex min-h-10 items-center gap-2 whitespace-nowrap rounded-lg bg-accent-primary px-4 text-sm font-semibold text-white transition-colors hover:bg-accent-primary/90"
          >
            <Download className="h-4 w-4" aria-hidden />
            데스크톱 앱 받기
          </Link>
        )}

        {bridge && (
          <div className="flex items-center justify-between gap-3 rounded-lg bg-bg-tertiary/50 p-3 sm:p-4">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-text-primary">
                윈도우 켤 때 자동 실행
              </p>
              <p className="text-xs text-text-muted break-keep">
                켜 두면 롤을 켤 때 따로 앱을 열지 않아도 됩니다.
              </p>
            </div>
            <Switch
              checked={autostart ?? false}
              disabled={autostart === null}
              onCheckedChange={(on) => void toggleAutostart(on)}
              aria-label="윈도우 켤 때 자동 실행"
            />
          </div>
        )}

        <div className="space-y-2">
          <p className="text-xs font-semibold text-text-muted">연결된 PC</p>
          {devicesQuery.isLoading ? (
            <Loader2 className="h-4 w-4 animate-spin text-text-muted" />
          ) : devices.length === 0 ? (
            <p className="text-sm text-text-muted">연결된 PC 가 없습니다.</p>
          ) : (
            <ul className="space-y-2">
              {devices.map((device) => (
                <li
                  key={device.id}
                  className="flex items-center gap-3 rounded-lg bg-bg-tertiary/50 px-3 py-2.5"
                >
                  <Monitor
                    className="h-4 w-4 shrink-0 text-text-muted"
                    aria-hidden
                  />
                  <div className="min-w-0 flex-1">
                    <p className="flex items-center gap-2 text-sm font-semibold text-text-primary">
                      <span className="truncate">{device.name}</span>
                      {device.id === thisDeviceId && (
                        <span className="whitespace-nowrap rounded bg-accent-primary/15 px-1.5 py-0.5 text-[11px] font-bold text-accent-primary">
                          이 PC
                        </span>
                      )}
                    </p>
                    <p className="whitespace-nowrap text-xs text-text-muted">
                      {lastSeenLabel(device.lastSeenAt)}
                      {device.appVersion ? ` · v${device.appVersion}` : ""}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => revoke.mutate(device.id)}
                    disabled={revoke.isPending}
                    className="min-h-9 whitespace-nowrap rounded-lg px-3 text-xs font-semibold text-text-secondary transition-colors hover:bg-accent-danger/10 hover:text-accent-danger disabled:opacity-50"
                  >
                    끊기
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
