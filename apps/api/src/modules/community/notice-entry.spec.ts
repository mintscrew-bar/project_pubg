import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  buildNoticeFromEntries,
  noticeAutoTitle,
  noticeEntryIdOf,
  parseNoticeEntry,
} from "./notice-entry";

const raw = (head: string, body = "본문이에요.") =>
  `---\n${head}\n---\n${body}\n`;

describe("자동 공지 항목", () => {
  it("파일 이름이 날짜-이름.md 일 때만 항목으로 본다", () => {
    expect(noticeEntryIdOf("20270102-target-cap.md")).toBe(
      "20270102-target-cap",
    );
    expect(noticeEntryIdOf("README.md")).toBeNull();
    expect(noticeEntryIdOf("20270102-target-cap.png")).toBeNull();
  });

  it("머리말과 본문을 읽는다", () => {
    expect(
      parseNoticeEntry(
        "20270102-a",
        raw("title: 제목: 쌍점 포함\nkind: 새 기능\nimage: 20270102-a.png"),
      ),
    ).toEqual({
      id: "20270102-a",
      title: "제목: 쌍점 포함",
      kind: "새 기능",
      image: "20270102-a.png",
      body: "본문이에요.",
    });
  });

  it.each([
    ["머리말 없음", "그냥 글"],
    ["제목 없음", raw("kind: 새 기능")],
    ["모르는 종류", raw("title: a\nkind: 기타")],
    ["본문 없음", raw("title: a\nkind: 고친 것", "")],
    ["이상한 그림 이름", raw("title: a\nkind: 고친 것\nimage: ../x.png")],
  ])("%s 이면 이유를 적어 거절한다", (_, text) => {
    expect(() => parseNoticeEntry("20270102-a", text)).toThrow("20270102-a");
  });

  it("종류별로 묶고 그림은 글 아래에 둔다", () => {
    const content = buildNoticeFromEntries(
      [
        {
          id: "20270103-b",
          title: "고침",
          kind: "고친 것",
          image: null,
          body: "b",
        },
        {
          id: "20270102-a",
          title: "기능",
          kind: "새 기능",
          image: "a.png",
          body: "a",
        },
      ],
      (name) => `/uploads/community/notice-entry-${name}`,
    );
    expect(content).toBe(
      [
        "## 새 기능",
        "### 기능",
        "a",
        "![기능](/uploads/community/notice-entry-a.png)",
        "## 고친 것",
        "### 고침",
        "b",
      ].join("\n\n"),
    );
  });

  it("제목 날짜는 한국 시간 기준이다", () => {
    expect(noticeAutoTitle(new Date("2027-01-02T16:00:00Z"))).toBe(
      "1월 3일 업데이트 안내",
    );
  });

  it("저장소에 있는 항목 파일이 모두 형식에 맞고 그림 파일이 있다", () => {
    const dir = join(__dirname, "..", "..", "..", "notice-entries");
    const files = readdirSync(dir);
    for (const file of files) {
      const id = noticeEntryIdOf(file);
      if (!id) continue;
      const entry = parseNoticeEntry(id, readFileSync(join(dir, file), "utf8"));
      if (entry.image) expect(files).toContain(entry.image);
    }
  });
});
