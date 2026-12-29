import Link from "next/link";
import { Shield } from "lucide-react";
import { useGamePrefix } from "@/hooks/useCurrentGame";

interface LobbyErrorStateProps {
  error: string;
  onGoSettings: () => void;
  onGoProfile: () => void;
  /** 비로그인 상태에서 로그인 후 이 로비로 돌아오게 하는 링크 */
  loginHref?: string;
  /** 연결 타임아웃 등 일시적 실패에서 다시 시도 */
  onRetry?: () => void;
}

export function LobbyErrorState({
  error,
  onGoSettings,
  onGoProfile,
  loginHref,
  onRetry,
}: LobbyErrorStateProps) {
  const gamePrefix = useGamePrefix();
  const [errorType, errorMessage] = error.includes("::")
    ? error.split("::")
    : ["UNKNOWN", error];
  const isDiscordError = errorType === "DISCORD_NOT_LINKED";
  const isRiotError = errorType === "RIOT_NOT_LINKED";
  // 비로그인 접근과 연결 타임아웃은 사용자가 스스로 복구할 수 있는 상태이므로
  // 실패(빨강)가 아니라 안내(노랑) 톤으로 보여준다.
  const isAuthRequired = errorType === "NOT_AUTHENTICATED";
  const isTimeout = errorType === "CONNECT_TIMEOUT";
  // 방장 퇴장 해산은 실패가 아니라 방이 정상적으로 닫힌 것이다.
  const isDisbanded = errorType === "ROOM_DISBANDED";
  const isRecoverable =
    isDiscordError || isRiotError || isAuthRequired || isTimeout || isDisbanded;

  return (
    <div className="flex-grow flex items-center justify-center p-8">
      <div className="bg-bg-secondary border border-bg-tertiary rounded-xl p-8 max-w-md">
        <div className="text-center mb-6">
          <div
            className={`w-16 h-16 rounded-full mx-auto mb-4 flex items-center justify-center ${
              isRecoverable ? "bg-accent-warning/10" : "bg-accent-danger/10"
            }`}
          >
            <Shield
              className={`h-8 w-8 ${
                isRecoverable ? "text-accent-warning" : "text-accent-danger"
              }`}
            />
          </div>
          <h2 className="text-xl font-bold text-text-primary mb-2">
            {isDiscordError && "Discord 계정 연동 필요"}
            {isRiotError && "Riot 계정 연동 필요"}
            {isAuthRequired && "로그인이 필요합니다"}
            {isTimeout && "로비에 연결하지 못했습니다"}
            {isDisbanded && "방이 해산되었습니다"}
            {!isRecoverable && "로비 입장 실패"}
          </h2>
          <p className="text-text-secondary">{errorMessage}</p>
        </div>

        <div className="flex flex-col gap-2">
          {isDiscordError && (
            <button
              onClick={onGoSettings}
              className="w-full px-4 py-3 bg-accent-primary text-accent-on rounded-lg font-medium hover:bg-accent-primary/90 transition-colors"
            >
              설정에서 Discord 연동하기
            </button>
          )}
          {isRiotError && (
            <button
              onClick={onGoProfile}
              className="w-full px-4 py-3 bg-accent-primary text-accent-on rounded-lg font-medium hover:bg-accent-primary/90 transition-colors"
            >
              프로필에서 Riot 계정 연동하기
            </button>
          )}
          {isAuthRequired && loginHref && (
            <Link
              href={loginHref}
              className="w-full px-4 py-3 bg-accent-primary text-accent-on text-center rounded-lg font-medium hover:bg-accent-primary/90 transition-colors"
            >
              로그인하고 입장하기
            </Link>
          )}
          {isTimeout && onRetry && (
            <button
              onClick={onRetry}
              className="w-full px-4 py-3 bg-accent-primary text-accent-on rounded-lg font-medium hover:bg-accent-primary/90 transition-colors"
            >
              다시 시도
            </button>
          )}
          <Link
            href={`${gamePrefix}/tournaments`}
            className="w-full px-4 py-3 bg-bg-tertiary text-text-primary text-center rounded-lg font-medium hover:bg-bg-elevated transition-colors"
          >
            로비 목록으로 돌아가기
          </Link>
        </div>
      </div>
    </div>
  );
}
