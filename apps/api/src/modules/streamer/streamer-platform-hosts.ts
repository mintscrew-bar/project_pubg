import { StreamerPlatform } from "@nexus/database";

/**
 * 방송 플랫폼별로 받아 주는 주소(호스트).
 * 사이트의 방송 채널 등록과 디스코드 봇의 「스트리머 역할 받기」 가 같은 표를 쓴다.
 */
export const STREAMER_PLATFORM_HOSTS: Record<StreamerPlatform, string[]> = {
  CHZZK: ["chzzk.naver.com"],
  SOOP: ["sooplive.com", "sooplive.co.kr", "afreecatv.com"],
  YOUTUBE: ["youtube.com", "youtu.be"],
};

/** 화면·봇 안내에 쓰는 플랫폼 이름 */
export const STREAMER_PLATFORM_LABELS: Record<StreamerPlatform, string> = {
  CHZZK: "치지직",
  SOOP: "SOOP",
  YOUTUBE: "유튜브",
};

/**
 * 붙여 넣은 방송 주소가 어느 플랫폼인지 알아낸다.
 * `https://` 를 빼고 붙여도 받는다. 아는 플랫폼이 아니거나 주소가 아니면 null.
 */
export function detectStreamerPlatform(
  rawUrl: string,
): StreamerPlatform | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  let hostname: string;
  try {
    hostname = new URL(
      /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`,
    ).hostname
      .toLowerCase()
      .replace(/^www\./, "");
  } catch {
    return null;
  }
  for (const platform of Object.keys(
    STREAMER_PLATFORM_HOSTS,
  ) as StreamerPlatform[]) {
    const matched = STREAMER_PLATFORM_HOSTS[platform].some(
      (host) => hostname === host || hostname.endsWith(`.${host}`),
    );
    if (matched) return platform;
  }
  return null;
}
