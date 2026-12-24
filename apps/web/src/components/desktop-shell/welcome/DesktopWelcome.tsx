"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { useAuthStore } from "@/stores/auth-store";
import { useRiotStore } from "@/stores/riot-store";
import { useDesktopBridge } from "@/hooks/useDesktopBridge";
import { AddAccountModal } from "@/components/domain/AddAccountModal";
import { cn } from "@/lib/utils";
import type { DesktopStatus } from "@/lib/desktop";
import { welcomeStep, type WelcomeStep } from "./welcome-step";

const DONE_KEY = (userId: string) => `nexus.desktop.welcome.done:${userId}`;
const RIOT_LATER_KEY = (userId: string) =>
  `nexus.desktop.welcome.riotLater:${userId}`;
/** 로그인 전에 1단계를 봤다 — 로그인하고 돌아오면 2·3단계까지 이어서 */
const IN_FLOW_KEY = "nexus.desktop.welcome.inFlow";

const read = (storage: Storage, key: string) => {
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
};
const write = (storage: Storage, key: string, value: string | null) => {
  try {
    if (value === null) storage.removeItem(key);
    else storage.setItem(key, value);
  } catch {}
};

const STEPS = ["디스코드 로그인", "라이엇 계정 연결", "롤 클라이언트 확인"];

/**
 * 앱 첫 실행 안내(시안 L2, docs/features/desktop-app-mockups/home-login.html?v=l2) —
 * 앱 틀(메뉴) 위를 덮는 가운데 카드. 제목 표시줄은 그대로 보인다(창 옮기기·닫기).
 * 1 디스코드 로그인 → 2 라이엇 계정 연결(기존 계정 추가 창) → 3 롤 클라이언트 확인 → 홈.
 */
export function DesktopWelcome() {
  const pathname = usePathname();
  const { isAuthenticated, isLoading, user, loginWithDiscord } = useAuthStore();
  const { accounts, fetchAccounts } = useRiotStore();
  const { bridge } = useDesktopBridge();
  const [accountsLoaded, setAccountsLoaded] = useState(false);
  const [riotLater, setRiotLater] = useState(false);
  const [done, setDone] = useState(false);
  const [inFlow, setInFlow] = useState(false);
  const [riotModal, setRiotModal] = useState(false);
  const [redirecting, setRedirecting] = useState(false);
  const [lcu, setLcu] = useState<DesktopStatus["lcu"] | null>(null);

  // 이 PC 에 남긴 안내 상태(사용자별)와 라이엇 계정 목록 — 외부 값이라 비동기로 반영
  useEffect(() => {
    let alive = true;
    Promise.resolve().then(() => {
      if (!alive) return;
      setInFlow(read(sessionStorage, IN_FLOW_KEY) === "1");
      if (user?.id) {
        setDone(read(localStorage, DONE_KEY(user.id)) === "1");
        setRiotLater(read(sessionStorage, RIOT_LATER_KEY(user.id)) === "1");
      }
    });
    if (isAuthenticated) {
      void fetchAccounts().finally(() => {
        if (alive) setAccountsLoaded(true);
      });
    }
    return () => {
      alive = false;
    };
  }, [isAuthenticated, user?.id, fetchAccounts]);

  // 3단계 — 롤 클라이언트 연결 상태
  useEffect(() => {
    if (!bridge) return;
    return bridge.onStatus((status) => setLcu(status.lcu));
  }, [bridge]);

  const step: WelcomeStep = welcomeStep({
    authLoading: isLoading,
    authenticated: isAuthenticated,
    onAuthPage: pathname.startsWith("/auth"),
    accountsLoaded,
    accountCount: accounts.length,
    done,
    inFlow,
    riotLater,
  });
  if (step === null) return null;

  const login = () => {
    write(sessionStorage, IN_FLOW_KEY, "1");
    setRedirecting(true);
    loginWithDiscord();
  };
  const later = () => {
    if (!user?.id) return;
    write(sessionStorage, RIOT_LATER_KEY(user.id), "1");
    // 롤 화면에서 뜨는 계정 추가 창도 이번 접속 동안은 다시 띄우지 않는다(RiotAccountChecker)
    write(sessionStorage, `riot-modal-dismissed-${user.id}`, "true");
    setRiotLater(true);
  };
  const finish = () => {
    if (user?.id) write(localStorage, DONE_KEY(user.id), "1");
    write(sessionStorage, IN_FLOW_KEY, null);
    setDone(true);
  };

  return (
    <div
      data-desktop-welcome={step}
      className="fixed inset-x-0 bottom-0 top-10 z-[58] grid place-items-center bg-bg-primary"
      style={{
        backgroundImage:
          "radial-gradient(ellipse at 50% 0%, rgb(var(--color-accent-primary) / 0.10), transparent 60%)",
      }}
    >
      <div className="w-[460px] rounded-xl bg-bg-secondary px-[30px] py-7">
        <ol className="mb-5 grid grid-cols-3 gap-2" aria-label="처음 설정 단계">
          {STEPS.map((label, i) => {
            const n = i + 1;
            return (
              <li key={label} aria-current={n === step ? "step" : undefined}>
                <span
                  className={cn(
                    "mb-2 block h-1 rounded-sm",
                    n < step
                      ? "bg-accent-success"
                      : n === step
                        ? "bg-accent-primary"
                        : "bg-bg-elevated",
                  )}
                />
                <small
                  className={cn(
                    "whitespace-nowrap text-[11px] font-bold",
                    n === step ? "text-text-primary" : "text-text-muted",
                  )}
                >
                  {n}. {label}
                </small>
              </li>
            );
          })}
        </ol>

        {step === 1 && (
          <>
            <h1 className="text-[22px] font-black text-text-primary">
              DROP.ing 시작하기
            </h1>
            <p className="mb-5 mt-2 break-keep text-sm leading-6 text-text-muted">
              디스코드 계정으로 로그인해요. 따로 가입은 없어요.
            </p>
            <button
              type="button"
              onClick={login}
              disabled={redirecting}
              className="flex h-[46px] w-full items-center justify-center gap-2.5 rounded-md bg-[#5865F2] text-sm font-extrabold text-white transition-opacity hover:opacity-90 disabled:opacity-60"
            >
              {redirecting ? "디스코드로 이동하는 중…" : "Discord로 로그인"}
            </button>
            <p className="mt-3.5 break-keep text-[11px] leading-5 text-text-muted">
              기본 프로필과 이메일만 받아요. 비밀번호는 어떤 경우에도 묻지
              않아요. 로그인하면 이용약관과 개인정보 처리방침에 동의하는 것으로
              봐요.
            </p>
          </>
        )}

        {step === 2 && (
          <>
            <h1 className="text-[22px] font-black text-text-primary">
              라이엇 계정 연결
            </h1>
            <p className="mb-5 mt-2 break-keep text-sm leading-6 text-text-muted">
              내전 참가와 전적에 써요. 롤에서 쓰는 Riot ID(이름#태그)를 넣으면
              확인한 뒤 연결해요.
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={later}
                className="h-10 flex-1 rounded-md bg-bg-tertiary text-[13px] font-extrabold text-text-primary transition-colors hover:bg-bg-elevated"
              >
                나중에
              </button>
              <button
                type="button"
                onClick={() => setRiotModal(true)}
                className="h-10 flex-[2] rounded-md bg-accent-primary text-[13px] font-extrabold text-white transition-colors hover:bg-accent-hover"
              >
                연결하기
              </button>
            </div>
            <AddAccountModal
              isOpen={riotModal}
              onClose={() => setRiotModal(false)}
              onAccountAdded={() => {
                setRiotModal(false);
                void fetchAccounts();
              }}
            />
          </>
        )}

        {step === 3 && (
          <>
            <h1 className="text-[22px] font-black text-text-primary">
              롤 클라이언트 확인
            </h1>
            <p className="mb-4 mt-2 break-keep text-sm leading-6 text-text-muted">
              롤이 켜져 있으면 밴픽 정보·게임 결과를 앱이 알아서 받아요. 롤
              클라이언트는 읽기만 해요.
            </p>
            <p
              data-welcome-lcu={lcu ?? "unknown"}
              className={cn(
                "mb-5 flex items-center gap-2 rounded-md bg-bg-tertiary px-3 py-2.5 text-[13px] font-semibold",
                lcu === "connected"
                  ? "text-accent-success"
                  : "text-text-secondary",
              )}
            >
              <span
                className={cn(
                  "h-2 w-2 rounded-full",
                  lcu === "connected"
                    ? "bg-accent-success"
                    : "animate-pulse bg-text-muted",
                )}
              />
              {lcu === "connected"
                ? "롤 클라이언트와 연결됐어요"
                : "롤을 켜면 자동으로 연결돼요 — 지금 켜지 않아도 괜찮아요"}
            </p>
            <button
              type="button"
              onClick={finish}
              className="h-10 w-full rounded-md bg-accent-primary text-[13px] font-extrabold text-white transition-colors hover:bg-accent-hover"
            >
              시작하기
            </button>
          </>
        )}
      </div>
    </div>
  );
}
