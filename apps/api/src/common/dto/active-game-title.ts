import { IsIn, type ValidationOptions } from "class-validator";

/**
 * 이 서비스가 지금 받는 게임.
 *
 * 이 저장소(project_pubg)는 2026-12-14 넥서스에서 갈라져 나온 배그 전용 서비스다.
 * 롤은 넥서스(project_nexus)에 남았다. DB 의 `GameTitle` enum 과 롤 전용 코드는
 * 아직 지우지 않아서(다음 단계) enum 으로 검증하면 LOL 이 그대로 통과한다.
 * 그러면 화면에서 롤로 가는 길을 닫아도 API 에 직접 LOL 을 보내 롤 방·클랜·게시글을
 * 만들 수 있다. 게임을 받는 입력은 enum 대신 이 목록으로 검증한다.
 */
export const ACTIVE_GAME_TITLES = ["PUBG"] as const;

export type ActiveGameTitle = (typeof ACTIVE_GAME_TITLES)[number];

/**
 * 게임 입력 검증 — `@IsEnum(GameTitle)` 대신 쓴다.
 * 넘긴 옵션(`each`, `message` 등)은 그대로 살린다.
 */
export function IsActiveGameTitle(
  options?: ValidationOptions,
): PropertyDecorator {
  return IsIn([...ACTIVE_GAME_TITLES], {
    message: "지원하지 않는 게임입니다.",
    ...options,
  });
}

/** DB 에서 읽은 값처럼 LOL 이 섞일 수 있는 곳에서 배그만 걸러낼 때 */
export function isActiveGameTitle(value: unknown): value is ActiveGameTitle {
  return (ACTIVE_GAME_TITLES as readonly unknown[]).includes(value);
}
