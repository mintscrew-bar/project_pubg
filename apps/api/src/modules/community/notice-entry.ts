/**
 * 자동 공지 항목 (사용자 결정 2027-01-02).
 *
 * 유저가 체감하는 수정을 할 때마다 `apps/api/notice-entries/` 에 항목 파일을 하나 남긴다.
 * 유저가 읽을 글과 캡처를 그때 같이 준비해 두고, 아직 공지되지 않은 항목이 10개 쌓이면
 * 서버가 묶어서 공지 글 하나로 올린다(notice-auto-publish.service.ts).
 *
 * 파일 형식 — `YYYYMMDD-이름.md`:
 *
 *     ---
 *     title: 목표 점수 상한을 없앴어요
 *     kind: 새 기능
 *     image: 20270102-target-cap.png
 *     ---
 *     방을 만들 때 목표 점수를 300 넘게 넣을 수 있어요.
 *
 * kind 는 「새 기능」·「고친 것」·「화면 정리」 중 하나. image 는 없어도 된다(같은 폴더의 파일 이름).
 * 이 파일의 함수는 순수 함수라 따로 검사한다.
 */

export const NOTICE_ENTRY_KINDS = ["새 기능", "고친 것", "화면 정리"] as const;
export type NoticeEntryKind = (typeof NOTICE_ENTRY_KINDS)[number];

/** 공지되지 않은 항목이 이만큼 쌓이면 공지를 올린다 */
export const NOTICE_AUTO_PUBLISH_MIN = 10;

export interface NoticeEntry {
  /** 파일 이름에서 `.md` 를 뺀 값 — 공지했는지 적는 장부의 열쇠 */
  id: string;
  title: string;
  kind: NoticeEntryKind;
  /** 같은 폴더의 그림 파일 이름 */
  image: string | null;
  body: string;
}

const ENTRY_FILE = /^(\d{8}-[a-z0-9-]+)\.md$/;
const IMAGE_FILE = /^[a-z0-9-]+\.(png|jpg|jpeg|webp|gif)$/;

/** 항목 파일 이름이면 항목 ID, 아니면 null */
export function noticeEntryIdOf(fileName: string): string | null {
  return fileName.match(ENTRY_FILE)?.[1] ?? null;
}

/**
 * 항목 파일 하나를 읽는다. 형식이 틀리면 이유를 적어 던진다 —
 * 조용히 건너뛰면 항목이 공지에서 빠진 걸 아무도 모른다.
 */
export function parseNoticeEntry(id: string, raw: string): NoticeEntry {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) throw new Error(`${id}: 머리말(--- 사이)이 없어요`);
  const head = new Map<string, string>();
  for (const line of match[1].split(/\r?\n/)) {
    const at = line.indexOf(":");
    if (at === -1) continue;
    head.set(line.slice(0, at).trim(), line.slice(at + 1).trim());
  }
  const title = head.get("title") ?? "";
  const kind = head.get("kind") ?? "";
  const image = head.get("image") || null;
  const body = match[2].trim();
  if (!title) throw new Error(`${id}: title 이 비었어요`);
  if (!NOTICE_ENTRY_KINDS.includes(kind as NoticeEntryKind))
    throw new Error(
      `${id}: kind 는 ${NOTICE_ENTRY_KINDS.join("·")} 중 하나여야 해요`,
    );
  if (!body) throw new Error(`${id}: 본문이 비었어요`);
  if (image && !IMAGE_FILE.test(image))
    throw new Error(`${id}: image 파일 이름이 올바르지 않아요`);
  return { id, title, kind: kind as NoticeEntryKind, image, body };
}

/** 공지 제목 — 올리는 날짜(한국 시간) 기준 */
export function noticeAutoTitle(now: Date): string {
  const kst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  return `${kst.getUTCMonth() + 1}월 ${kst.getUTCDate()}일 업데이트 안내`;
}

/**
 * 항목들을 공지 글(마크다운) 하나로 묶는다. 종류별로 모으고, 종류 안에서는 오래된 순.
 * @param imageUrlOf 그림 파일 이름 → 사이트에서 보이는 주소
 */
export function buildNoticeFromEntries(
  entries: NoticeEntry[],
  imageUrlOf: (fileName: string) => string,
): string {
  const blocks: string[] = [];
  for (const kind of NOTICE_ENTRY_KINDS) {
    const group = entries
      .filter((entry) => entry.kind === kind)
      .sort((a, b) => a.id.localeCompare(b.id));
    if (group.length === 0) continue;
    blocks.push(`## ${kind}`);
    for (const entry of group) {
      blocks.push(`### ${entry.title}`, entry.body);
      if (entry.image)
        blocks.push(`![${entry.title}](${imageUrlOf(entry.image)})`);
    }
  }
  return blocks.join("\n\n");
}
