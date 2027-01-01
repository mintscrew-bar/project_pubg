/*
 * 사이트 공지 ↔ 디스코드 #공지 글 변환 (순수 함수).
 *
 * 디스코드 메시지에는 제목이 없어 첫 줄을 제목으로 쓴다. 사이트 공지는 마크다운이라
 * 디스코드 임베드에 거의 그대로 들어가지만, 그림 문법(![](…))은 디스코드가 그리지 못해
 * 본문에서 빼고 첫 그림만 임베드 그림으로 붙인다.
 */

/** 사이트 제목 길이 상한 */
export const NOTICE_TITLE_MAX = 100;
/** 디스코드 임베드 본문 상한(4096)보다 넉넉히 작게 자른다 — 「전체 글」 안내 줄이 붙는다 */
export const NOTICE_EMBED_BODY_MAX = 3500;

const IMAGE_MD = /!\[[^\]]*\]\(([^)\s]+)\)/g;
const IMAGE_LINE = /^\s*!\[[^\]]*\]\([^)\s]+\)\s*$/;

/** 디스코드 멘션·전체 호출 지우기 — 사이트 글에 <@123> 같은 글자가 남지 않게 */
function stripMentions(text: string) {
  return text
    .replace(/<@[!&]?\d+>/g, "")
    .replace(/@(everyone|here)/g, "")
    .replace(/[ \t]+\n/g, "\n");
}

/** 디스코드 메시지 글 → 사이트 공지 제목·본문 */
export function discordTextToNotice(
  raw: string,
  fallbackTitle: string,
): { title: string; content: string } {
  const text = stripMentions(raw).trim();
  const lines = text.split("\n");
  const firstIndex = lines.findIndex((line) => line.trim().length > 0);
  if (firstIndex < 0) return { title: fallbackTitle, content: "" };

  // 첫 줄의 머리글 표시(#)·굵게(**)·밑줄(__) 은 떼고 제목으로 쓴다
  const title = lines[firstIndex]
    .trim()
    .replace(/^#{1,6}\s+/, "")
    .replace(/^(\*\*|__)(.+)\1$/, "$2")
    .trim()
    .slice(0, NOTICE_TITLE_MAX);
  const rest = lines
    .slice(firstIndex + 1)
    .join("\n")
    .trim();
  // 한 줄짜리 공지는 본문이 비지 않게 같은 글을 본문에도 둔다
  return { title: title || fallbackTitle, content: rest || text };
}

/** 본문 끝에 붙은 그림 줄들 — 디스코드에서 글을 고쳤을 때 첨부 그림을 지키려고 떼어 둔다 */
export function trailingImageBlock(content: string): string {
  const lines = content.split("\n");
  let start = lines.length;
  while (
    start > 0 &&
    (IMAGE_LINE.test(lines[start - 1]) || lines[start - 1].trim() === "")
  ) {
    start -= 1;
  }
  return lines.slice(start).join("\n").trim();
}

/** 본문 뒤에 첨부 그림을 마크다운으로 붙인다 */
export function appendImages(content: string, imageUrls: string[]): string {
  if (imageUrls.length === 0) return content;
  const images = imageUrls.map((url) => `![](${url})`).join("\n\n");
  return content ? `${content}\n\n${images}` : images;
}

/** 상대 주소(/uploads/…)를 절대 주소로 — 디스코드는 절대 주소만 그린다 */
export function absoluteUrl(url: string, appUrl: string): string {
  if (/^https?:\/\//.test(url)) return url;
  return `${appUrl.replace(/\/$/, "")}${url.startsWith("/") ? "" : "/"}${url}`;
}

/** 사이트 공지 본문 → 디스코드 임베드 본문과 대표 그림 */
export function noticeToDiscordBody(
  content: string,
  appUrl: string,
  postUrl: string,
): { description: string; imageUrl: string | null } {
  const images = Array.from(content.matchAll(IMAGE_MD), (m) => m[1]);
  let body = content
    .replace(IMAGE_MD, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (body.length > NOTICE_EMBED_BODY_MAX) {
    body = `${body.slice(0, NOTICE_EMBED_BODY_MAX).trimEnd()}…`;
  }
  const more =
    images.length > 1 || body.endsWith("…")
      ? `\n\n[전체 글 보기](${postUrl})`
      : "";
  return {
    description: `${body}${more}`.trim() || `[전체 글 보기](${postUrl})`,
    imageUrl: images[0] ? absoluteUrl(images[0], appUrl) : null,
  };
}
