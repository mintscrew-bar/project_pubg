/**
 * 로그인 유지 기간 — API(세션 행·쿠키)와 웹(쿠키를 자기 도메인에 다시 심는 라우트)이 같이 쓴다.
 *
 * 로그인은 "마지막으로 들어온 날부터 7일" 유지된다(사용자 결정 2026-12-15).
 * 전에는 "로그인한 날부터 7일" 고정이라 매일 들어와도 7일마다 풀렸다 — 2026-12-10~15
 * 운영 기록에서 풀린 4건이 전부 쿠키 만료였고 서버가 거절한 건 0건이었다.
 *
 * 기간을 정하는 값이 세션 행(expiresAt)·쿠키(maxAge)·토큰(exp) 세 군데에 따로 적혀 있었다.
 * 이제 세션 행이 유일한 기준이고(토큰 exp 는 보지 않는다 — jwt-refresh.strategy),
 * 쿠키는 세션을 늘릴 때 같은 기간으로 다시 심는다.
 */
export const REFRESH_SESSION_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

/** 세션 행 만료·쿠키 수명(밀리초) */
export const REFRESH_SESSION_MS = REFRESH_SESSION_DAYS * DAY_MS;

/** 쿠키 Max-Age(초) — Next 의 cookies.set 은 초 단위를 받는다 */
export const REFRESH_SESSION_MAX_AGE_SECONDS = REFRESH_SESSION_MS / 1000;

/**
 * 연장 간격 — 마지막 연장에서 하루가 지나야 다시 늘린다.
 * 접속 토큰은 15분마다 갱신되는데, 그때마다 DB 를 쓰고 쿠키를 다시 내려보낼 필요는 없다.
 */
export const REFRESH_SESSION_RENEW_INTERVAL_MS = DAY_MS;

/** 이 세션을 지금 늘려야 하는지 — 남은 기간이 (7일 − 하루)보다 짧으면 참 */
export function shouldRenewSession(
  expiresAt: Date | number,
  now: number = Date.now(),
): boolean {
  const remaining = new Date(expiresAt).getTime() - now;
  return remaining < REFRESH_SESSION_MS - REFRESH_SESSION_RENEW_INTERVAL_MS;
}

/** 지금부터 7일 뒤 */
export function nextSessionExpiry(now: number = Date.now()): Date {
  return new Date(now + REFRESH_SESSION_MS);
}
