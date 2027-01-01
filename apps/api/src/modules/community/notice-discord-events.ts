/*
 * 공지 ↔ 디스코드 연동 이벤트 이름.
 * 글을 쓰는 쪽(커뮤니티·관리자 서비스)과 듣는 쪽(notice-discord-sync.service.ts)이 같이 쓴다.
 */

/** 글이 저장(작성·수정)됐을 때 — 공지 게시판 글인지는 듣는 쪽이 가린다 */
export const NOTICE_SAVED_EVENT = "community.post.saved";
/** 글이 지워졌을 때 */
export const NOTICE_DELETED_EVENT = "community.post.deleted";
