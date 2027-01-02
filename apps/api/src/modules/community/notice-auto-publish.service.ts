import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  Optional,
} from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { copyFile, mkdir, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { PrismaService } from "../prisma/prisma.service";
import { NOTICE_SAVED_EVENT } from "./notice-discord-events";
import {
  NOTICE_AUTO_PUBLISH_MIN,
  buildNoticeFromEntries,
  noticeAutoTitle,
  noticeEntryIdOf,
  parseNoticeEntry,
  type NoticeEntry,
} from "./notice-entry";

/** 공지 게시판 — 운영 DB 의 고정 ID */
const NOTICE_BOARD_ID = "board_notice";
/** 서버가 뜬 뒤 이만큼 기다렸다가 확인한다 — 디스코드 봇이 로그인해야 #공지 로도 나간다 */
const START_DELAY_MS = 90_000;

/**
 * 쌓인 공지 항목을 묶어 공지로 올린다 (사용자 결정 2027-01-02).
 *
 * 항목 파일은 이미지에 같이 실려 오므로(`notice-entries/`), 배포로 서버가 다시 뜰 때마다
 * 아직 공지하지 않은 항목을 세어 10개 이상이면 공지 글 하나를 만든다. 글이 저장되면
 * 기존 공지 연동이 디스코드 #공지 로도 옮긴다.
 *
 * 어떤 항목을 이미 공지했는지는 `notice_entry_publications` 에 적는다. 글 저장과 한
 * 트랜잭션이라, 같은 항목이 두 번 나가거나 글 없이 장부만 남는 일이 없다.
 */
@Injectable()
export class NoticeAutoPublishService implements OnApplicationBootstrap {
  private readonly logger = new Logger(NoticeAutoPublishService.name);
  /** dist/modules/community → 앱 루트. 업로드 폴더(upload.service.ts)와 같은 기준 */
  private readonly appRoot = join(__dirname, "..", "..", "..");

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly eventEmitter?: EventEmitter2,
  ) {}

  onApplicationBootstrap() {
    if (process.env.NODE_ENV !== "production") return;
    const timer = setTimeout(() => {
      this.publishIfReady().catch((err) =>
        this.logger.warn(`자동 공지 실패: ${err?.message ?? err}`),
      );
    }, START_DELAY_MS);
    timer.unref();
  }

  /** 항목 폴더를 읽는다. 폴더가 없으면 빈 목록 */
  private async readEntries(dir: string): Promise<NoticeEntry[]> {
    const files = await readdir(dir).catch(() => [] as string[]);
    const entries: NoticeEntry[] = [];
    for (const file of files.sort()) {
      const id = noticeEntryIdOf(file);
      if (!id) continue;
      try {
        entries.push(
          parseNoticeEntry(id, await readFile(join(dir, file), "utf8")),
        );
      } catch (err: any) {
        // 형식이 틀린 항목 하나 때문에 나머지 공지가 막히지 않게 한다
        this.logger.warn(`공지 항목을 읽지 못했어요 — ${err?.message ?? err}`);
      }
    }
    return entries;
  }

  async publishIfReady(): Promise<{ published: number; pending: number }> {
    const dir = join(this.appRoot, "notice-entries");
    const entries = await this.readEntries(dir);
    const done = new Set(
      (
        await this.prisma.noticeEntryPublication.findMany({
          select: { entryId: true },
        })
      ).map((row) => row.entryId),
    );
    const pending = entries.filter((entry) => !done.has(entry.id));
    if (pending.length < NOTICE_AUTO_PUBLISH_MIN) {
      this.logger.log(
        `자동 공지 대기 — 쌓인 항목 ${pending.length}/${NOTICE_AUTO_PUBLISH_MIN}`,
      );
      return { published: 0, pending: pending.length };
    }

    // 글쓴이는 가장 먼저 만들어진 관리자 계정
    const author = await this.prisma.user.findFirst({
      where: { role: "ADMIN" },
      orderBy: { createdAt: "asc" },
      select: { id: true },
    });
    if (!author) {
      this.logger.warn("자동 공지를 쓸 관리자 계정이 없어요");
      return { published: 0, pending: pending.length };
    }

    // 그림을 업로드 폴더로 옮긴다 — 사이트와 디스코드가 /uploads 주소로 읽는다
    const uploadDir = join(this.appRoot, "uploads", "community");
    await mkdir(uploadDir, { recursive: true });
    for (const entry of pending) {
      if (!entry.image) continue;
      try {
        await copyFile(
          join(dir, entry.image),
          join(uploadDir, `notice-entry-${entry.image}`),
        );
      } catch {
        // 그림이 없으면 글만 싣는다
        this.logger.warn(`${entry.id}: 그림 ${entry.image} 을 찾지 못했어요`);
        entry.image = null;
      }
    }

    const content = buildNoticeFromEntries(
      pending,
      (fileName) => `/uploads/community/notice-entry-${fileName}`,
    );
    const post = await this.prisma.$transaction(async (tx) => {
      const created = await tx.post.create({
        data: {
          title: noticeAutoTitle(new Date()),
          content,
          contentFormat: "MARKDOWN",
          category: "NOTICE",
          boardId: NOTICE_BOARD_ID,
          authorId: author.id,
        },
        select: { id: true },
      });
      // 다른 곳에서 이미 내보낸 항목이 있으면 여기서 거절돼 글도 같이 취소된다
      await tx.noticeEntryPublication.createMany({
        data: pending.map((entry) => ({
          entryId: entry.id,
          postId: created.id,
        })),
      });
      return created;
    });

    this.logger.log(`자동 공지 게시 — 항목 ${pending.length}개, 글 ${post.id}`);
    this.eventEmitter?.emit(NOTICE_SAVED_EVENT, { postId: post.id });
    return { published: pending.length, pending: 0 };
  }
}
