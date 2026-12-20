import "reflect-metadata";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { isActiveGameTitle } from "./active-game-title";
import { GameScopeQueryDto } from "./game-scope.dto";
import {
  AdminGameQueryDto,
  AdminStatsSeriesQueryDto,
} from "../../modules/admin/dto/admin-query.dto";
import { CreateBoardDto } from "../../modules/board/dto/create-board.dto";
import { UpdateBoardDto } from "../../modules/board/dto/update-board.dto";
import {
  ClanGameQueryDto,
  ListClansQueryDto,
} from "../../modules/clan/dto/clan-query.dto";
import { CreateClanDto } from "../../modules/clan/dto/create-clan.dto";
import {
  LimitQueryDto,
  ListPostsQueryDto,
} from "../../modules/community/dto/community-query.dto";
import { CreatePostDto } from "../../modules/community/dto/create-post.dto";
import { CreateRoomDto } from "../../modules/room/dto/create-room.dto";
import { ListRoomsQueryDto } from "../../modules/room/dto/room-query.dto";
import {
  StartStreamerOAuthDto,
  UpdateStreamerGamesDto,
  UpsertStreamerProfileDto,
} from "../../modules/user/dto/upsert-streamer-profile.dto";

/**
 * 롤 분리 1단계 — 게임을 받는 모든 입력이 롤을 거절한다.
 *
 * 이 서비스는 배그 전용이다(롤은 넥서스에 남았다). 화면에서 롤을 고르는 길을 막아도
 * API 에 직접 LOL 을 보내면 롤 방·클랜·게시글이 다시 생긴다. 그래서 게임을 받는
 * DTO 를 빠짐없이 표로 두고, 하나라도 LOL 을 받으면 실패한다.
 * 다른 필수 칸의 오류는 보지 않고 게임 칸의 오류만 본다.
 */
type Case = [
  name: string,
  dto: new () => object,
  field: string,
  rejected: unknown,
  accepted: unknown,
];

const cases: Case[] = [
  ["GameScopeQueryDto", GameScopeQueryDto, "gameTitle", "LOL", "PUBG"],
  ["AdminGameQueryDto", AdminGameQueryDto, "gameTitle", "LOL", "PUBG"],
  ["AdminStatsSeriesQueryDto", AdminStatsSeriesQueryDto, "scope", "LOL", "ALL"],
  ["CreateBoardDto", CreateBoardDto, "gameTitle", "LOL", "PUBG"],
  ["UpdateBoardDto", UpdateBoardDto, "gameTitle", "LOL", "PUBG"],
  ["ClanGameQueryDto", ClanGameQueryDto, "gameTitle", "LOL", "PUBG"],
  ["ListClansQueryDto", ListClansQueryDto, "gameTitle", "LOL", "PUBG"],
  ["CreateClanDto", CreateClanDto, "gameTitle", "LOL", "PUBG"],
  ["ListPostsQueryDto", ListPostsQueryDto, "gameTitle", "LOL", "PUBG"],
  ["LimitQueryDto", LimitQueryDto, "gameTitle", "LOL", "PUBG"],
  ["CreatePostDto", CreatePostDto, "gameTitle", "LOL", "PUBG"],
  ["CreateRoomDto", CreateRoomDto, "gameTitle", "LOL", "PUBG"],
  ["ListRoomsQueryDto", ListRoomsQueryDto, "gameTitle", "LOL", "PUBG"],
  [
    "UpsertStreamerProfileDto",
    UpsertStreamerProfileDto,
    "games",
    ["PUBG", "LOL"],
    ["PUBG"],
  ],
  [
    "UpdateStreamerGamesDto",
    UpdateStreamerGamesDto,
    "games",
    ["PUBG", "LOL"],
    ["PUBG"],
  ],
  ["StartStreamerOAuthDto", StartStreamerOAuthDto, "games", ["LOL"], ["PUBG"]],
];

/** 해당 칸에 걸린 검증 오류만 */
async function fieldErrors(
  dto: new () => object,
  field: string,
  value: unknown,
) {
  const errors = await validate(plainToInstance(dto, { [field]: value }));
  return errors.filter((error) => error.property === field);
}

describe("게임 입력은 배그만 받는다", () => {
  it.each(cases)("%s.%s 는 롤을 거절한다", async (_name, dto, field, bad) => {
    expect((await fieldErrors(dto, field, bad)).length).toBeGreaterThan(0);
  });

  it.each(cases)(
    "%s.%s 는 배그를 받는다",
    async (_name, dto, field, _bad, good) => {
      expect(await fieldErrors(dto, field, good)).toEqual([]);
    },
  );

  it("isActiveGameTitle 은 배그만 참이다", () => {
    expect(isActiveGameTitle("PUBG")).toBe(true);
    expect(isActiveGameTitle("LOL")).toBe(false);
    expect(isActiveGameTitle(undefined)).toBe(false);
  });
});
