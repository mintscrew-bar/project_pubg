"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import { authApi, setAccessToken } from "@/lib/api-client";
import { useAuthStore } from "@/stores/auth-store";
import { Logo } from "@/components/Logo";
import Link from "next/link";
import { CheckSquare, Square, AlertCircle, Loader2 } from "lucide-react";

// 개인정보보호법 제21조 준수: 신규 OAuth 가입자의 명시적 약관 동의 취득
function AgreePageContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const { fetchUser } = useAuthStore();
  // 최초 진입 시 토큰을 상태에 보관한 뒤 URL에서 제거한다. 처음 그릴 때 한 번만 읽어
  // 두므로(초기값 함수) 주소를 지운 뒤에도 남는다 — 예전엔 효과에서 setPendingToken·
  // setTokenResolved 했다(react-hooks/set-state-in-effect).
  const [pendingToken] = useState<string | null>(() =>
    searchParams.get("token"),
  );
  // 초기값에서 바로 읽으므로 기다릴 것이 없다
  const tokenResolved = true;

  useEffect(() => {
    if (searchParams.get("token")) {
      window.history.replaceState({}, "", "/auth/agree");
    }
  }, [searchParams]);

  const [agreements, setAgreements] = useState({
    termsOfService: false,
    privacyPolicy: false,
    ageVerification: false,
    marketingConsent: false,
  });
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 토큰 만료 감지 — 만료 시 agree 화면 대신 재로그인 안내 화면 표시
  const [isTokenExpired, setIsTokenExpired] = useState(false);

  // 필수 항목이 모두 동의되었는지 확인
  const allRequiredChecked =
    agreements.termsOfService &&
    agreements.privacyPolicy &&
    agreements.ageVerification;

  const toggle = (key: keyof typeof agreements) => {
    setAgreements((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const toggleAll = () => {
    const all = allRequiredChecked && agreements.marketingConsent;
    setAgreements({
      termsOfService: !all,
      privacyPolicy: !all,
      ageVerification: !all,
      marketingConsent: !all,
    });
  };

  const handleSubmit = async () => {
    if (!allRequiredChecked || !pendingToken) return;
    setIsSubmitting(true);
    setError(null);

    try {
      const { accessToken } = await authApi.agreeToTerms(
        pendingToken,
        agreements,
      );
      // 정식 액세스 토큰 저장
      setAccessToken(accessToken);
      // 유저 정보 갱신
      await fetchUser();
      // 첫 로그인 온보딩은 설정 페이지가 아니라 메인 페이지의 가이드에서 진행한다.
      router.replace("/");
    } catch (err: any) {
      const status = err?.response?.status;
      const msg =
        err?.response?.data?.message ||
        "약관 동의 처리 중 오류가 발생했습니다.";
      // 401 또는 "만료" 문자 포함 → 토큰 만료 화면으로 전환
      if (
        status === 401 ||
        msg.includes("만료") ||
        msg.includes("유효하지 않")
      ) {
        setIsTokenExpired(true);
      } else {
        setError(msg);
      }
      setIsSubmitting(false);
    }
  };

  if (!tokenResolved) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-text-tertiary" />
      </div>
    );
  }

  if (!pendingToken || isTokenExpired) {
    return (
      <div className="flex min-h-screen items-center justify-center px-4">
        <div className="text-center max-w-sm">
          <AlertCircle className="h-10 w-10 text-red-400 mx-auto mb-3" />
          <p className="text-text-primary font-semibold mb-1">
            {isTokenExpired
              ? "인증 시간이 만료되었습니다."
              : "유효하지 않은 접근입니다."}
          </p>
          <p className="text-sm text-text-tertiary mb-5">
            {isTokenExpired
              ? "약관 동의 페이지는 10분 내에 완료해야 합니다. Discord로 다시 로그인해 주세요."
              : "소셜 로그인을 통해 다시 시도해주세요."}
          </p>
          <Link
            href="/auth/login"
            className="inline-flex items-center gap-2 px-5 py-2.5 bg-accent-primary text-accent-on text-sm font-semibold rounded-xl hover:bg-accent-hover transition-colors"
          >
            다시 로그인하기
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen items-center justify-center px-4 py-12">
      <div className="w-full max-w-lg">
        {/* 헤더 */}
        <div className="text-center mb-8">
          <div className="flex justify-center mb-5">
            <Logo size="xl" />
          </div>
          <h1 className="text-xl font-bold text-text-primary mb-1">
            서비스 이용 약관 동의
          </h1>
          <p className="text-sm text-text-tertiary">
            DROP.ing 서비스를 이용하려면 아래 약관에 동의해야 합니다.
          </p>
        </div>

        {/* 동의 카드 */}
        <div className="bg-bg-secondary border border-bg-tertiary rounded-xl p-6 space-y-4">
          {/* 전체 동의 */}
          <button
            onClick={toggleAll}
            className="w-full flex items-center gap-3 p-3 rounded-lg bg-bg-tertiary hover:bg-bg-elevated transition-colors text-left"
          >
            {allRequiredChecked && agreements.marketingConsent ? (
              <CheckSquare className="h-5 w-5 text-accent-primary flex-shrink-0" />
            ) : (
              <Square className="h-5 w-5 text-text-tertiary flex-shrink-0" />
            )}
            <span className="text-sm font-semibold text-text-primary">
              전체 동의
            </span>
          </button>

          <hr className="border-bg-elevated" />

          {/* 필수 항목들 */}
          <CheckItem
            checked={agreements.termsOfService}
            onToggle={() => toggle("termsOfService")}
            label="이용약관 동의"
            required
            href="/terms"
          />
          <CheckItem
            checked={agreements.privacyPolicy}
            onToggle={() => toggle("privacyPolicy")}
            label="개인정보 수집·이용 동의"
            required
            href="/privacy"
          />
          <CheckItem
            checked={agreements.ageVerification}
            onToggle={() => toggle("ageVerification")}
            label="만 14세 이상임을 확인합니다"
            required
          />

          <hr className="border-bg-elevated" />

          {/* 선택 항목 */}
          <CheckItem
            checked={agreements.marketingConsent}
            onToggle={() => toggle("marketingConsent")}
            label="마케팅 정보 수신 동의 (선택)"
          />
          <p className="text-xs text-text-tertiary pl-8">
            서비스 업데이트, 이벤트 알림 등을 받을 수 있습니다. 동의하지 않아도
            서비스 이용이 가능하며, 언제든지 설정에서 변경할 수 있습니다.
          </p>
        </div>

        {/* 에러 메시지 */}
        {error && (
          <div className="mt-4 flex items-center gap-2 text-sm text-red-400 bg-red-500/10 border border-red-500/20 rounded-lg p-3">
            <AlertCircle className="h-4 w-4 flex-shrink-0" />
            {error}
          </div>
        )}

        {/* 동의 버튼 */}
        <button
          onClick={handleSubmit}
          disabled={!allRequiredChecked || isSubmitting}
          className="mt-5 w-full py-3 rounded-xl bg-accent-primary text-accent-on font-semibold text-sm hover:bg-accent-hover disabled:opacity-40 disabled:cursor-not-allowed transition-colors flex items-center justify-center gap-2"
        >
          {isSubmitting ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              처리 중...
            </>
          ) : (
            "동의하고 시작하기"
          )}
        </button>

        <p className="mt-4 text-center text-xs text-text-tertiary">
          동의를 완료하면 DROP.ing 계정이 생성됩니다.
        </p>
      </div>
    </div>
  );
}

// 체크 항목 컴포넌트
function CheckItem({
  checked,
  onToggle,
  label,
  required,
  href,
}: {
  checked: boolean;
  onToggle: () => void;
  label: string;
  required?: boolean;
  href?: string;
}) {
  return (
    <div className="flex items-center gap-3">
      <button onClick={onToggle} className="flex-shrink-0">
        {checked ? (
          <CheckSquare className="h-5 w-5 text-accent-primary" />
        ) : (
          <Square className="h-5 w-5 text-text-tertiary" />
        )}
      </button>
      <div className="flex items-center gap-1.5 flex-1">
        {required && (
          <span className="text-xs text-red-400 font-medium">[필수]</span>
        )}
        <span className="text-sm text-text-secondary">{label}</span>
        {href && (
          <Link
            href={href}
            target="_blank"
            className="text-xs text-accent-primary hover:underline ml-auto"
          >
            보기
          </Link>
        )}
      </div>
    </div>
  );
}

export default function AgreePage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center">
          <Loader2 className="h-8 w-8 animate-spin text-text-tertiary" />
        </div>
      }
    >
      <AgreePageContent />
    </Suspense>
  );
}
