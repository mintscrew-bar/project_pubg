"use client";

import { useCallback, useEffect, useState } from "react";
import { Copy, RefreshCw, Radio, Loader2 } from "lucide-react";
import {
  Card,
  CardHeader,
  CardTitle,
  CardContent,
  Button,
} from "@/components/ui";
import { useToast } from "@/components/ui/Toast";
import { broadcastApi } from "@/lib/api-client";

/**
 * 방송 토큰(OBS 오버레이) 관리 — 스트리머당 1개.
 * OBS 브라우저 소스에 한 번 등록해두면 내가 만든 방을 자동 추종한다.
 * 토큰은 hash 저장이라 원문 복구 불가 → 발급/재생성 시에만 링크를 보여준다.
 */
const SCENE_PRESETS: {
  key: string;
  label: string;
  scene: string;
  recommended?: boolean;
  desc: string;
}[] = [
  {
    key: "control",
    label: "컨트롤 모드",
    scene: "control",
    recommended: true,
    desc: "OBS에 이 링크 하나만 등록하세요. 조작 패널·외부 장비(스트림덱 등)로 대기·경매·대진표·경기 장면을 실시간 전환합니다. 대부분 이거 하나면 충분합니다.",
  },
  {
    key: "room",
    label: "방 상태 자동",
    scene: "room",
    desc: "방의 진행 단계(대기 → 경매/드래프트 → 역할 선택)를 자동으로 따라가며 표시합니다. 조작 없이 방송하고 싶을 때 쓰세요.",
  },
  {
    key: "bracket",
    label: "대진표",
    scene: "bracket",
    desc: "토너먼트 대진표만 고정으로 띄웁니다. 경기 사이 브레이크 화면이나 별도 소스로 항상 대진표를 보여줄 때 유용합니다.",
  },
  {
    key: "match",
    label: "경기 중계",
    scene: "match",
    desc: "현재 진행 중인 경기(진영·팀)를 띄웁니다. 특정 경기를 고정하려면 로비의 방송 버튼에서 중계 경기를 지정하세요.",
  },
];

// 외부 조작 토큰 webhook 프리셋 — 컨트롤 모드 OBS 소스의 장면을 바꾸는 명령
const CONTROL_SCENE_PRESETS: { scene: string; label: string; desc: string }[] =
  [
    {
      scene: "auto",
      label: "auto (자동)",
      desc: "방 진행 단계에 맞춰 장면을 자동 전환합니다.",
    },
    {
      scene: "bracket",
      label: "bracket (대진표)",
      desc: "대진표 화면으로 고정합니다.",
    },
    {
      scene: "match",
      label: "match (경기)",
      desc: "현재 중계 경기 화면으로 고정합니다.",
    },
  ];

export function BroadcastTokenSection() {
  const { addToast } = useToast();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [exists, setExists] = useState(false);
  const [controlExists, setControlExists] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [controlToken, setControlToken] = useState<string | null>(null);

  // 마운트 시 토큰 상태만 조회(발급은 하지 않음 — 원문은 발급 시에만 노출)
  useEffect(() => {
    let alive = true;
    broadcastApi
      .getToken()
      .then((res) => {
        if (!alive) return;
        setExists(res.exists);
        setControlExists(res.controlExists);
      })
      .catch(() => addToast("방송 토큰 상태를 불러오지 못했습니다.", "error"))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [addToast]);

  const create = useCallback(async () => {
    setBusy(true);
    try {
      const res = await broadcastApi.createToken();
      setExists(res.exists);
      setToken(res.token);
      addToast(
        "방송 주소를 만들었습니다. 복사해서 OBS에 등록하세요.",
        "success",
      );
    } catch {
      addToast("발급에 실패했습니다.", "error");
    } finally {
      setBusy(false);
    }
  }, [addToast]);

  const rotate = useCallback(async () => {
    setBusy(true);
    try {
      const res = await broadcastApi.rotateToken();
      setExists(true);
      setToken(res.token);
      addToast("새 방송 주소를 만들었습니다. 기존 주소는 꺼집니다.", "success");
    } catch {
      addToast("재생성에 실패했습니다.", "error");
    } finally {
      setBusy(false);
    }
  }, [addToast]);

  const revoke = useCallback(async () => {
    setBusy(true);
    try {
      await broadcastApi.revokeToken();
      setToken(null);
      setControlToken(null);
      setExists(false);
      setControlExists(false);
      addToast("방송 주소를 껐습니다.", "info");
    } catch {
      addToast("비활성화에 실패했습니다.", "error");
    } finally {
      setBusy(false);
    }
  }, [addToast]);

  const createControlToken = useCallback(async () => {
    setBusy(true);
    try {
      const res = await broadcastApi.createControlToken();
      setControlExists(res.exists);
      setControlToken(res.token);
      addToast("방송 조작 토큰을 발급했습니다.", "success");
    } catch {
      addToast("조작 토큰 발급에 실패했습니다.", "error");
    } finally {
      setBusy(false);
    }
  }, [addToast]);

  const rotateControlToken = useCallback(async () => {
    setBusy(true);
    try {
      const res = await broadcastApi.rotateControlToken();
      setControlExists(true);
      setControlToken(res.token);
      addToast("새 방송 조작 토큰을 발급했습니다.", "success");
    } catch {
      addToast("조작 토큰 재생성에 실패했습니다.", "error");
    } finally {
      setBusy(false);
    }
  }, [addToast]);

  const revokeControlToken = useCallback(async () => {
    setBusy(true);
    try {
      await broadcastApi.revokeControlToken();
      setControlToken(null);
      setControlExists(false);
      addToast("방송 조작 토큰을 비활성화했습니다.", "info");
    } catch {
      addToast("조작 토큰 비활성화에 실패했습니다.", "error");
    } finally {
      setBusy(false);
    }
  }, [addToast]);

  const copy = useCallback(
    async (scene: string) => {
      if (!token) return;
      const url = `${window.location.origin}/broadcast/${token}?scene=${scene}`;
      await navigator.clipboard.writeText(url);
      addToast("방송 주소를 복사했습니다.", "success");
    },
    [token, addToast],
  );

  const copyControlWebhook = useCallback(
    async (scene: string) => {
      if (!controlToken) return;
      const url = `${window.location.origin}/api/broadcast/control/${controlToken}/action`;
      await navigator.clipboard.writeText(
        `POST ${url}\nContent-Type: application/json\n\n{"scene":"${scene}"}`,
      );
      addToast("외부 장비용 webhook 예시를 복사했습니다.", "success");
    },
    [controlToken, addToast],
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Radio className="h-5 w-5 text-accent-primary" />
          방송 주소 (OBS)
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {/* 등록 방법은 한 줄로 — 예전에는 안내 상자가 네 개라 정작 주소가 묻혔다 */}
        <p className="break-keep text-sm text-text-secondary">
          OBS에서 <b>브라우저 소스</b>(1920×1080)를 추가하고 아래 주소를
          붙여넣으세요. 한 번만 등록하면 내가 들어간 방을 따라갑니다.
        </p>

        {loading ? (
          <div className="flex items-center justify-center py-8 text-text-tertiary">
            <Loader2 className="h-6 w-6 animate-spin" />
          </div>
        ) : (
          <>
            {/* 아직 발급 전 */}
            {!exists && !token && (
              <Button onClick={create} disabled={busy}>
                {busy ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : (
                  <Radio className="mr-2 h-4 w-4" />
                )}
                방송 주소 만들기
              </Button>
            )}

            {/* 방금 발급/재생성 → 주소 하나를 크게. 나머지 화면은 접어 둔다 */}
            {token && (
              <div className="space-y-2">
                <div className="m-keep-border flex flex-col gap-3 rounded-lg border border-accent-primary/30 bg-accent-primary/5 p-3 sm:flex-row sm:items-center">
                  <code className="min-w-0 flex-1 truncate text-xs text-text-secondary">
                    {`${typeof window === "undefined" ? "" : window.location.origin}/broadcast/••••••?scene=control`}
                  </code>
                  <Button
                    className="flex-shrink-0 whitespace-nowrap"
                    onClick={() => copy("control")}
                  >
                    <Copy className="mr-1.5 h-4 w-4" />
                    주소 복사
                  </Button>
                </div>
                <p className="break-keep text-xs text-text-tertiary">
                  주소는 지금만 복사할 수 있습니다. 배경은 투명이고, 불투명이
                  필요하면 끝에{" "}
                  <code className="rounded bg-bg-elevated px-1">
                    &bg=opaque
                  </code>
                  를 붙이세요.
                </p>
                <details className="text-sm">
                  <summary className="cursor-pointer text-xs text-text-tertiary hover:text-text-primary">
                    특정 화면만 띄우는 주소
                  </summary>
                  <ul className="mt-2 divide-y divide-bg-tertiary">
                    {SCENE_PRESETS.filter((p) => !p.recommended).map((p) => (
                      <li
                        key={p.key}
                        className="flex items-center justify-between gap-3 py-2"
                      >
                        <span className="text-sm text-text-primary">
                          {p.label}
                        </span>
                        <Button
                          size="sm"
                          variant="secondary"
                          className="flex-shrink-0"
                          onClick={() => copy(p.scene)}
                        >
                          <Copy className="mr-1 h-3.5 w-3.5" />
                          복사
                        </Button>
                      </li>
                    ))}
                  </ul>
                </details>
              </div>
            )}

            {/* 이미 발급됨(원문 분실 상태) */}
            {exists && !token && (
              <p className="break-keep rounded-lg bg-bg-tertiary p-3 text-sm text-text-secondary">
                방송 주소가 켜져 있습니다. 보안상 다시 보여 줄 수 없으니,
                잃어버렸다면 <b>새로 만들기</b>를 누르세요(기존 주소는
                꺼집니다).
              </p>
            )}

            {/* 관리 버튼 */}
            {(exists || token) && (
              <div className="flex items-center justify-between">
                <button
                  type="button"
                  onClick={revoke}
                  disabled={busy}
                  className="text-xs text-text-tertiary hover:text-accent-danger disabled:opacity-40"
                >
                  주소 끄기
                </button>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={rotate}
                  disabled={busy}
                >
                  <RefreshCw className="mr-1 h-3.5 w-3.5" />
                  새로 만들기
                </Button>
              </div>
            )}

            {/* 외부 장비 — 쓰는 사람이 드물어 접어 둔다 */}
            <details className="border-t border-bg-tertiary pt-3">
              <summary className="cursor-pointer text-sm font-semibold text-text-secondary hover:text-text-primary">
                외부 장비로 조작 (스트림덱 등)
              </summary>
              <div className="mt-3 space-y-3">
                <p className="break-keep text-xs text-text-tertiary">
                  방송 주소를 OBS에 띄운 상태에서, 아래 명령을 장비 버튼에
                  등록하면 장면이 바뀝니다. 방송 주소와 다른 별도 토큰입니다.
                </p>
                {!controlExists && !controlToken ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={createControlToken}
                    disabled={busy}
                  >
                    조작 토큰 발급
                  </Button>
                ) : (
                  <div className="space-y-2">
                    {controlToken ? (
                      <ul className="divide-y divide-bg-tertiary">
                        {CONTROL_SCENE_PRESETS.map((p) => (
                          <li
                            key={p.scene}
                            className="flex items-center justify-between gap-3 py-2"
                          >
                            <span className="min-w-0">
                              <span className="block text-sm text-text-primary">
                                {p.label}
                              </span>
                              <span className="block break-keep text-[11px] text-text-tertiary">
                                {p.desc}
                              </span>
                            </span>
                            <Button
                              size="sm"
                              variant="secondary"
                              className="flex-shrink-0 whitespace-nowrap"
                              onClick={() => copyControlWebhook(p.scene)}
                            >
                              <Copy className="mr-1 h-3.5 w-3.5" />
                              명령 복사
                            </Button>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="break-keep rounded-lg bg-bg-tertiary p-3 text-sm text-text-secondary">
                        조작 토큰이 켜져 있습니다. 다시 보여 줄 수 없으니
                        잃어버렸다면 새로 만드세요.
                      </p>
                    )}
                    <div className="flex items-center justify-between">
                      <button
                        type="button"
                        onClick={revokeControlToken}
                        disabled={busy}
                        className="text-xs text-text-tertiary hover:text-accent-danger disabled:opacity-40"
                      >
                        조작 토큰 끄기
                      </button>
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={rotateControlToken}
                        disabled={busy}
                      >
                        <RefreshCw className="mr-1 h-3.5 w-3.5" />
                        새로 만들기
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            </details>
          </>
        )}
      </CardContent>
    </Card>
  );
}
