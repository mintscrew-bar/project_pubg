import type { Metadata } from "next";
import { HelpCircle } from "lucide-react";
import { guideGame, guideUrl } from "@/lib/guide-links";
import { GuidePageLayout, GuideSection } from "../_components/GuidePageLayout";
import { PubgFaqGuide } from "../_content/pubg";
import { jsonLdHtml } from "@/lib/json-ld";

/**
 * 가이드는 게임마다 문안이 다르다. canonical 을 게임 경로로 내지 않으면
 * 같은 주소 하나에 두 글이 걸린 것처럼 색인된다.
 */
export async function generateMetadata({
  params,
}: {
  params: Promise<{ game: string }>;
}): Promise<Metadata> {
  const game = guideGame((await params).game);
  return {
    title:
      game === "PUBG"
        ? "자주 묻는 질문 (배그) — DROP.ing"
        : "자주 묻는 질문 — DROP.ing",
    description:
      "DROP.ing 내전 시작 조건, 팀 편성, 대진표, Discord 연동에 관한 답변입니다.",
    alternates: { canonical: guideUrl("/guide/faq", game) },
  };
}

const faqs = [
  [
    "DROP.ing은 어떤 서비스인가요?",
    "경매·스네이크·자동 밸런스·자유 팀 선택, 역할 선택, 대진표, Discord 음성 연동과 경기 기록을 한 흐름으로 지원하는 롤 내전 도구입니다.",
  ],
  [
    "팀은 어떤 방식으로 구성하나요?",
    "방을 만들 때 경매, 스네이크, 자동 밸런스, 자유 팀 선택 중 하나를 고릅니다. 자동 밸런스는 라인별 티어와 랭크·내전 기록으로 팀과 역할을 함께 편성하고, 자유 팀 선택은 참가자가 직접 팀으로 이동합니다.",
  ],
  [
    "자동 밸런스와 자유 팀 선택은 언제 시작할 수 있나요?",
    "두 방식 모두 정원이 차고 모든 참가자가 준비해야 합니다. 자유 팀 선택은 각 팀 인원도 맞아야 하며, 팀을 옮기면 준비 상태를 다시 확인해야 합니다.",
  ],
  [
    "내전 시작 버튼이 왜 활성화되지 않나요?",
    "로비 상단의 시작 조건을 확인하세요. 참가 인원, 자유 팀 선택 인원, Discord 대기실 입장, 준비 완료 중 하나라도 미완료면 시작할 수 없습니다. 각 카드에 현재 인원과 미완료 참가자 이름이 표시됩니다.",
  ],
  [
    "Discord를 연동했는데 음성 미입장으로 표시됩니다.",
    "계정 연동만으로는 입장 처리되지 않습니다. 방 생성 때 선택한 Discord 서버에서 『방 제목』 카테고리의 '── 대기실 ──' 음성 채널에 실제로 접속해야 합니다. 잠시 뒤에도 바뀌지 않으면 Discord 계정 연결 상태와 봇의 채널 보기 권한을 확인하세요.",
  ],
  [
    "팀 선택이 끝나면 무엇을 하나요?",
    "모든 팀 구성 방식은 역할 선택으로 이어집니다. 제한 시간 안에 선택하지 않은 역할은 참가자의 선호 포지션을 참고해 자동 배정됩니다.",
  ],
  [
    "대진표는 어떻게 만들어지나요?",
    "4팀과 8팀은 첫 라운드를 무작위로 배치해 단일 또는 더블 엘리미네이션으로 진행할 수 있습니다. 그 외 팀 수는 리그 방식으로 진행합니다.",
  ],
  [
    "Discord 봇은 어떻게 추가하나요?",
    "설정에서 봇을 서버에 추가하면 필수 권한 확인 후 서버 연동이 자동으로 활성화됩니다. 방 생성 시 그 서버를 선택할 수 있으며, 봇에는 채널 보기·관리, 메시지 보내기, 연결, 멤버 이동 권한이 필요합니다.",
  ],
  [
    "방 정원이 찼는데 관전자로 들어갈 수 있나요?",
    "관전을 허용한 방이라면 선수 정원이 가득 찬 뒤 들어오는 사용자는 관전자로 입장합니다. 관전자는 선수 정원·준비·팀 편성에서 제외되며 방장은 운영자로 관전하면서 진행할 수도 있습니다.",
  ],
  [
    "Discord 명령어는 어디에서 확인하나요?",
    "Discord에서 /nexus help를 입력하거나 Discord 연동 가이드 페이지에서 주요 사용자·관리자 명령어를 확인할 수 있습니다.",
  ],
  [
    "내전 기록도 볼 수 있나요?",
    "내전 전적에서 경기별 승패, KDA, 챔피언과 역할을 확인할 수 있고, 누적 기록은 랭킹과 클랜 페이지에서도 활용됩니다.",
  ],
] as const;

function LolFaqGuidePage() {
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: faqs.map(([question, answer]) => ({
      "@type": "Question",
      name: question,
      acceptedAnswer: { "@type": "Answer", text: answer },
    })),
  };

  return (
    <GuidePageLayout
      icon={HelpCircle}
      title="자주 묻는 질문"
      description="방 생성부터 경기 기록까지, 진행 중 자주 막히는 지점을 짧게 정리했습니다."
    >
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: jsonLdHtml(jsonLd) }}
      />
      <GuideSection title="기능과 진행 방식">
        <div className="grid gap-3 md:grid-cols-2">
          {faqs.map(([question, answer]) => (
            <article
              key={question}
              className="rounded-2xl bg-bg-primary/35 p-5 md:p-6"
            >
              <h2 className="font-bold leading-6 text-text-primary">
                {question}
              </h2>
              <p className="mt-3 text-sm leading-7 text-text-secondary">
                {answer}
              </p>
            </article>
          ))}
        </div>
      </GuideSection>
    </GuidePageLayout>
  );
}

export default async function GuidePage({
  params,
}: {
  params: Promise<{ game: string }>;
}) {
  const game = guideGame((await params).game);
  return game === "PUBG" ? <PubgFaqGuide /> : <LolFaqGuidePage />;
}
