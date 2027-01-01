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

/** 디스코드 글 하나에 붙이는 그림 수 상한 — 같은 주소의 임베드는 그림 4장까지 한 묶음으로 보인다 */
export const NOTICE_EMBED_IMAGE_MAX = 4;

/**
 * 편집기(Tiptap)로 저장한 글의 그림 주소를 문서 순서대로 모은다.
 *
 * 편집기 글은 본문(content)에 글자만 남고 그림은 JSON 문서(contentJson)에만 있다.
 * 그래서 마크다운 그림 문법만 찾으면 사이트에서 고친 공지의 그림이 통째로 빠졌다(2027-01-01).
 */
export function richTextImageUrls(doc: unknown): string[] {
  const urls: string[] = [];
  const walk = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    const { type, attrs, content } = node as {
      type?: unknown;
      attrs?: { src?: unknown };
      content?: unknown;
    };
    if (type === "image" && typeof attrs?.src === "string" && attrs.src)
      urls.push(attrs.src);
    walk(content);
  };
  walk(doc);
  return urls;
}

/**
 * 사이트 공지 본문 → 디스코드 임베드 본문과 그림.
 *
 * @param contentJson 편집기로 저장한 글의 JSON 문서 — 그림은 여기서도 찾는다
 */
export function noticeToDiscordBody(
  content: string,
  appUrl: string,
  postUrl: string,
  contentJson?: unknown,
): { description: string; imageUrl: string | null; imageUrls: string[] } {
  // 마크다운 그림과 편집기 그림을 합친다(같은 주소는 한 번만)
  const images = [
    ...new Set([
      ...Array.from(content.matchAll(IMAGE_MD), (m) => m[1]),
      ...richTextImageUrls(contentJson),
    ]),
  ].map((url) => absoluteUrl(url, appUrl));
  let body = content
    .replace(IMAGE_MD, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (body.length > NOTICE_EMBED_BODY_MAX) {
    body = `${body.slice(0, NOTICE_EMBED_BODY_MAX).trimEnd()}…`;
  }
  // 그림이 다 못 들어가거나 글이 잘렸을 때만 전체 글로 보낸다
  const more =
    images.length > NOTICE_EMBED_IMAGE_MAX || body.endsWith("…")
      ? `\n\n[전체 글 보기](${postUrl})`
      : "";
  return {
    description: `${body}${more}`.trim() || `[전체 글 보기](${postUrl})`,
    imageUrl: images[0] ?? null,
    imageUrls: images.slice(0, NOTICE_EMBED_IMAGE_MAX),
  };
}
