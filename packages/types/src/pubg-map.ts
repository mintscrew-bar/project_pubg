/**
 * PUBG 맵 코드 → 화면에 적는 이름.
 *
 * PUBG API 는 맵을 내부 코드(`Savage_Main`)로 준다. 모르는 코드는 그대로 돌려준다 —
 * 새 맵이 나왔을 때 빈칸보다 코드라도 보이는 편이 낫다.
 */
const PUBG_MAP_LABELS: Record<string, string> = {
  Baltic_Main: "에란겔",
  Erangel_Main: "에란겔",
  Desert_Main: "미라마",
  Savage_Main: "사녹",
  DihorOtok_Main: "비켄디",
  Summerland_Main: "카라킨",
  Chimera_Main: "파라모",
  Heaven_Main: "헤이븐",
  Tiger_Main: "태이고",
  Kiki_Main: "데스턴",
  Neon_Main: "론도",
  Range_Main: "훈련장",
};

export function pubgMapLabel(
  mapName: string | null | undefined,
): string | null {
  if (!mapName) return null;
  return PUBG_MAP_LABELS[mapName] ?? mapName;
}
