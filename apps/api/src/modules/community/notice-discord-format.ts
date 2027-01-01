/*
 * 사이트 공지 ↔ 디스코드 #공지 글 변환 (순수 함수).
 *
 * 디스코드 메시지에는 제목이 없어 첫 줄을 제목으로 쓴다. 사이트 공지는 마크다운이라
 * 디스코드 임베드에 거의 그대로 들어가지만, 그림 문법(![](…))은 디스코드가 그리지 못한다.
 * 그래서 글을 그림 자리에서 끊어 「글 + 그 아래 그림」 토막으로 나누고, 토막마다
 * 임베드 하나로 보내 그림이 글 사이사이에 들어가게 한다.
 */

/** 사이트 제목 길이 상한 */
export const NOTICE_TITLE_MAX = 100;
/**
 * 디스코드로 보내는 본문 글자 수 상한.
 * 임베드 하나의 본문은 4096자, 메시지 하나의 임베드 글자 합은 6000자까지라
 * 제목·바닥글·「전체 글」 안내 줄 몫을 빼고 넉넉히 작게 자른다.
 */
export const NOTICE_EMBED_BODY_MAX = 3500;
/** 디스코드 메시지 하나에 넣을 수 있는 임베드 수 — 토막 수 상한 */
export const NOTICE_EMBED_MAX = 10;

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

/** 편집기(Tiptap) 문서의 글자 조각 하나 → 디스코드 마크다운 (굵게·기울임·링크 등) */
function inlineToMarkdown(node: unknown): string {
  if (!node || typeof node !== "object") return "";
  if (Array.isArray(node)) return node.map(inlineToMarkdown).join("");
  const { type, text, marks, content, attrs } = node as {
    type?: unknown;
    text?: unknown;
    marks?: { type?: unknown; attrs?: { href?: unknown } }[];
    content?: unknown;
    attrs?: { src?: unknown };
  };
  if (type === "hardBreak") return "\n";
  // 문단 안에 든 그림도 그림 문법으로 남겨 자리(순서)를 지킨다
  if (type === "image") {
    return typeof attrs?.src === "string" && attrs.src
      ? `\n\n![](${attrs.src})\n\n`
      : "";
  }
  if (type !== "text" || typeof text !== "string") {
    return inlineToMarkdown(content);
  }
  let out = text;
  for (const mark of Array.isArray(marks) ? marks : []) {
    if (mark.type === "code") out = `\`${out}\``;
    else if (mark.type === "bold") out = `**${out}**`;
    else if (mark.type === "italic") out = `*${out}*`;
    else if (mark.type === "strike") out = `~~${out}~~`;
    else if (mark.type === "underline") out = `__${out}__`;
    else if (mark.type === "link" && typeof mark.attrs?.href === "string")
      out = `[${out}](${mark.attrs.href})`;
  }
  return out;
}

/**
 * 편집기(Tiptap) 문서 → 디스코드 마크다운.
 *
 * 편집기 글은 본문(content)에 글자만 남아 머리글·목록 모양도, 그림이 어디 있었는지도
 * 알 수 없다. 그래서 JSON 문서를 순서대로 따라가며 마크다운으로 다시 적는다.
 * 그림은 `![](주소)` 로 남겨 두어 마크다운 공지와 같은 길로 토막을 나눈다.
 */
export function richTextToMarkdown(doc: unknown): string {
  const block = (node: unknown, indent: string): string => {
    if (!node || typeof node !== "object") return "";
    if (Array.isArray(node)) {
      return node
        .map((child) => block(child, indent))
        .filter(Boolean)
        .join("\n\n");
    }
    const { type, attrs, content } = node as {
      type?: unknown;
      attrs?: { level?: unknown; src?: unknown };
      content?: unknown;
    };
    const children = Array.isArray(content) ? content : [];
    switch (type) {
      case "paragraph":
        return inlineToMarkdown(children);
      case "heading": {
        // 디스코드 머리글은 세 단계(#·##·###)까지만 그린다
        const level = Math.min(Math.max(Number(attrs?.level) || 1, 1), 3);
        return `${"#".repeat(level)} ${inlineToMarkdown(children)}`;
      }
      case "image":
        return typeof attrs?.src === "string" && attrs.src
          ? `![](${attrs.src})`
          : "";
      case "bulletList":
      case "orderedList":
        return children
          .map((item, index) => {
            const bullet = type === "orderedList" ? `${index + 1}.` : "-";
            // 항목 안 문단은 한 줄씩, 안쪽 목록은 한 단계 들여 쓴다
            const body = block(
              (item as { content?: unknown })?.content,
              `${indent}  `,
            ).replace(/\n{2,}/g, "\n");
            return `${indent}${bullet} ${body.trimStart()}`;
          })
          .join("\n");
      case "blockquote":
        return block(children, indent)
          .split("\n")
          .map((line) => `> ${line}`)
          .join("\n");
      case "codeBlock":
        return `\`\`\`\n${children
          .map((c) => (c as { text?: unknown })?.text ?? "")
          .join("")}\n\`\`\``;
      case "horizontalRule":
        return "";
      default:
        // 모르는 상자는 안쪽 글만 살린다
        return children.length > 0
          ? block(children, indent)
          : inlineToMarkdown(node);
    }
  };
  return block((doc as { content?: unknown })?.content ?? doc, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** 디스코드로 보내는 공지 토막 — 글과 그 아래에 붙는 그림 한 장 */
export interface NoticeDiscordSection {
  description: string;
  imageUrl: string | null;
}

/**
 * 사이트 공지 본문 → 디스코드 토막들(글 + 그 아래 그림).
 *
 * 그림 자리에서 글을 끊어, 그림이 글 사이사이 제자리에 오게 한다.
 * 전에는 그림을 모두 글 끝에 묶어 붙여서 어느 설명의 그림인지 알 수 없었다(2027-01-02).
 *
 * @param contentJson 편집기로 저장한 글의 JSON 문서 — 있으면 이 문서를 기준으로 한다
 */
export function noticeToDiscordSections(
  content: string,
  appUrl: string,
  postUrl: string,
  contentJson?: unknown,
): NoticeDiscordSection[] {
  const more = `[전체 글 보기](${postUrl})`;
  // 편집기 글은 본문에 글자만 남으므로 문서에서 마크다운을 다시 만든다
  const fromDoc =
    contentJson && typeof contentJson === "object"
      ? richTextToMarkdown(contentJson)
      : "";
  const source = fromDoc || content;

  // 그림 자리에서 끊는다: [글, 그림, 글, 그림, …, 글]
  const sections: NoticeDiscordSection[] = [];
  let last = 0;
  for (const match of source.matchAll(IMAGE_MD)) {
    sections.push({
      description: source.slice(last, match.index),
      imageUrl: absoluteUrl(match[1], appUrl),
    });
    last = (match.index ?? 0) + match[0].length;
  }
  sections.push({ description: source.slice(last), imageUrl: null });

  // 상한에 맞춘다 — 글자 합과 토막 수. 넘치면 거기서 끊고 전체 글로 보낸다
  const kept: NoticeDiscordSection[] = [];
  let budget = NOTICE_EMBED_BODY_MAX;
  let cut = false;
  for (const section of sections) {
    const text = section.description.replace(/\n{3,}/g, "\n\n").trim();
    if (!text && !section.imageUrl) continue;
    if (kept.length >= NOTICE_EMBED_MAX) {
      cut = true;
      break;
    }
    if (text.length > budget) {
      // 남은 만큼만 싣고 끝낸다 — 잘린 글 아래 그림은 자리가 어긋나므로 뺀다
      const part = text.slice(0, budget).trimEnd();
      if (part) kept.push({ description: `${part}…`, imageUrl: null });
      cut = true;
      break;
    }
    budget -= text.length;
    kept.push({ description: text, imageUrl: section.imageUrl });
  }

  if (kept.length === 0) return [{ description: more, imageUrl: null }];
  if (cut) {
    const tail = kept[kept.length - 1];
    tail.description = tail.description
      ? `${tail.description}\n\n${more}`
      : more;
  }
  return kept;
}
