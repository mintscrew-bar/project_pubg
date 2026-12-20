import { buildLiveDraftView, type DraftAccount } from "./live-draft.util";

const player = (cellId: number, puuid: string | null, over = {}) => ({
  cellId,
  puuid,
  gameName: puuid ? `롤${cellId}` : null,
  tagLine: puuid ? "KR1" : null,
  position: null,
  championId: null,
  intentId: null,
  isActing: false,
  ...over,
});

const dto = (over: Record<string, unknown> = {}) =>
  ({
    phase: "BAN_PICK",
    timeLeftMs: 20_000,
    sentAt: 0,
    actingSide: "blue",
    actingType: "ban",
    blue: {
      bans: [266, null],
      players: [player(0, "a"), player(1, "b"), player(2, null)],
    },
    red: {
      bans: [],
      players: [player(5, "c"), player(6, "d", { championId: 103 })],
    },
    ...over,
  }) as any;

const accounts = new Map<string, DraftAccount>([
  ["a", { userId: "ua", username: "하루", tier: "GOLD" }],
  ["b", { userId: "ub", username: "마룬", tier: null }],
  ["c", { userId: "uc", username: "레오", tier: "DIAMOND" }],
]);
const teams = [
  { name: "하루팀", memberUserIds: ["ua", "ub", "ux"] },
  { name: "레오팀", memberUserIds: ["uc", "uy"] },
];

describe("buildLiveDraftView (밴픽 → 오버레이 모양)", () => {
  it("롤 계정을 스쿼드업 유저로 맞추고, 못 맞춘 칸은 롤 이름만 남긴다", () => {
    const view = buildLiveDraftView(dto(), accounts, teams);
    expect(view.blue.players[0]).toMatchObject({
      userId: "ua",
      username: "하루",
      tier: "GOLD",
      gameName: "롤0",
    });
    expect(view.blue.players[2]).toMatchObject({
      userId: null,
      username: null,
      gameName: null,
    });
    expect(view.red.players[1]).toMatchObject({
      userId: null,
      gameName: "롤6",
      championId: 103,
    });
  });

  it("밴은 늘 5칸으로 채운다", () => {
    const view = buildLiveDraftView(dto(), accounts, teams);
    expect(view.blue.bans).toEqual([266, null, null, null, null]);
    expect(view.red.bans).toEqual([null, null, null, null, null]);
  });

  it("진영 선수가 가장 많이 속한 방 팀 이름을 붙인다", () => {
    const view = buildLiveDraftView(dto(), accounts, teams);
    expect(view.blue.teamName).toBe("하루팀");
    expect(view.red.teamName).toBe("레오팀");
  });

  it("스쿼드업 선수가 없으면 팀 이름은 비운다(오버레이가 블루·레드 팀으로)", () => {
    const view = buildLiveDraftView(dto(), new Map(), teams);
    expect(view.blue.teamName).toBeNull();
    expect(view.red.teamName).toBeNull();
  });

  it("두 진영이 같은 팀으로 맞춰지면 더 많이 겹친 쪽만 이름을 갖는다", () => {
    const oneTeam = [{ name: "섞인팀", memberUserIds: ["ua", "ub", "uc"] }];
    const view = buildLiveDraftView(dto(), accounts, oneTeam);
    expect(view.blue.teamName).toBe("섞인팀");
    expect(view.red.teamName).toBeNull();
  });

  it("남은 시간은 0 아래로 내려가지 않는다", () => {
    expect(
      buildLiveDraftView(dto({ timeLeftMs: -500 }), accounts, teams).timeLeftMs,
    ).toBe(0);
  });
});
