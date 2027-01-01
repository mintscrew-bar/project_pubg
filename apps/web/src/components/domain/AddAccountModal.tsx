import { useState, useEffect, useRef } from "react";
import { Modal } from "@/components/ui/Modal";
import { Input } from "@/components/ui/Input";
import { Button } from "@/components/ui/Button";
import { Label } from "@/components/ui/Label";
import { useRiotStore } from "@/stores/riot-store";
import { riotApi } from "@/lib/api-client";
import { useDdragonStore, Champion } from "@/stores/ddragon-store";
import {
  X,
  Loader2,
  AlertCircle,
  ArrowRight,
  ChevronDown,
  Info,
} from "lucide-react";
import { ChampionSelector } from "./ChampionSelector";
import { PeakTierSelector } from "./PeakTierSelector";
import {
  createEmptyLineTiers,
  LineTierMap,
  LineTierSelector,
  toLineTierPayload,
} from "./LineTierSelector";
import Image from "next/image";
import { getRoleIcon } from "@/lib/role-icon";
import { useResetOn } from "@/hooks/useResetOn";
import { useOpenCount } from "@/hooks/useOpenCount";

// Define specific props for the new AddAccountModal
interface AddAccountModalProps {
  isOpen: boolean;
  onClose: () => void;
  onAccountAdded: () => void; // Callback when an account is successfully added
}

type Role = "TOP" | "JUNGLE" | "MID" | "ADC" | "SUPPORT";
const ROLES: Role[] = ["TOP", "JUNGLE", "MID", "ADC", "SUPPORT"];

function AddAccountModalInner({
  isOpen,
  onClose,
  onAccountAdded,
}: AddAccountModalProps) {
  const {
    registerAccount,
    isLoading: storeLoading,
    error: storeError,
    reset: resetRiotStore,
    clearError: clearRiotStoreError,
  } = useRiotStore();

  const {
    champions,
    fetchChampions,
    isLoading: championsLoading,
  } = useDdragonStore();

  // step: Riot ID -> 과거 최고 티어(선택) -> 역할/챔피언
  const [step, setStep] = useState<1 | 2 | 3>(1);
  // Riot ID 는 "이름#태그" 한 칸으로 받는다 — 롤 클라이언트에서 복사하면 한 덩어리로 오기 때문
  const [riotIdInput, setRiotIdInput] = useState("");
  // 이 창에서 낸 오류 — 스토어 오류가 새로 오면 비워서 스토어 오류가 보이게 한다
  // (예전엔 효과에서 setLocalError(storeError) 로 덮었다, set-state-in-effect)
  const [ownError, setLocalError] = useResetOn<string | null>(null, storeError);
  const localError = ownError ?? storeError ?? null;
  // 등록 시 사용할 라이엇 ID 스냅샷 — step 1 통과 후 step 3 에서 그대로 전달
  const [pendingRiotId, setPendingRiotId] = useState<{
    gameName: string;
    tagLine: string;
  } | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  // 1단계에서 Riot ID 를 실제로 조회하는 중인지 (전적 검색과 같은 API)
  const [isCheckingRiotId, setIsCheckingRiotId] = useState(false);
  // 조회로 확인된 계정 — 2·3단계 위에 "이 계정으로 등록한다"고 보여 준다
  const [confirmedSummoner, setConfirmedSummoner] = useState<{
    gameName: string;
    tagLine: string;
    summonerLevel?: number;
  } | null>(null);
  const [peakTier, setPeakTier] = useState("");
  const [peakRank, setPeakRank] = useState("");
  const [peakLp, setPeakLp] = useState<number | null>(null);
  const [roleTiers, setRoleTiers] = useState<LineTierMap>(createEmptyLineTiers);

  // 역할 & 챔피언 선택 상태
  const [mainRole, setMainRole] = useState<Role>("MID");
  const [subRole, setSubRole] = useState<Role>("ADC");
  const [championsByRole, setChampionsByRole] = useState<
    Record<Role, string[]>
  >({
    TOP: [],
    JUNGLE: [],
    MID: [],
    ADC: [],
    SUPPORT: [],
  });
  // 현재 펼쳐진 섹션 — null이면 전부 접힘
  const [openSection, setOpenSection] = useState<Role | null>("MID");
  const stepRef = useRef(step);
  // 비동기 콜백이 최신 단계를 읽게 — 그리는 중이 아니라 그린 뒤에 옮긴다
  useEffect(() => {
    stepRef.current = step;
  }, [step]);

  // 열면 챔피언 목록을 받고, 닫으면 Riot 스토어를 비운다(바깥 상태만 다룬다).
  // 입력값은 열 때마다 창을 새로 만들어(useOpenCount key) 처음 값으로 돌아간다.
  useEffect(() => {
    if (isOpen) fetchChampions();
    else resetRiotStore();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  const handleClearError = () => {
    setLocalError(null);
    setShowCloseWarning(false);
    clearRiotStoreError();
  };

  // step 1: Riot ID 를 정리·검사한 뒤 전적 검색과 같은 API 로 실제 계정이 있는지 확인하고 다음 단계로.
  const handleSummonerSubmit = async () => {
    handleClearError();
    // 롤 클라이언트에서 복사하면 붙는 보이지 않는 방향 표시 문자를 걷고,
    // 한글 자판의 전각 ＃ 도 # 로 받는다. (서버도 같은 규칙으로 한 번 더 정리 — riot-id.util.ts)
    const invisible = /[\u200B-\u200F\u2028-\u202E\u2060-\u2069\uFEFF]/g;
    const cleaned = riotIdInput
      .replace(invisible, "")
      .replace(/\uFF03/g, "#")
      .trim();
    // 라이엇 이름·태그에는 # 를 쓸 수 없으니 마지막 # 로 나눈다
    const hashAt = cleaned.lastIndexOf("#");
    if (hashAt < 0) {
      setLocalError(
        "Riot ID를 이름#태그 형식으로 입력해주세요. (예: Hide on bush#KR1)",
      );
      return;
    }
    const cleanedGameName = cleaned.slice(0, hashAt).replace(/#/g, "").trim();
    const cleanedTagLine = cleaned.slice(hashAt + 1).trim();
    if (!cleanedGameName) {
      setLocalError("# 앞에 소환사 이름을 입력해주세요.");
      return;
    }
    // 라이엇 태그는 3~5글자다. 여기서 바로 막지 않으면 역할·챔피언까지 다 고른 뒤
    // 마지막 등록에서야 서버 오류가 떴다.
    if (cleanedTagLine.length < 3 || cleanedTagLine.length > 5) {
      setLocalError(
        `# 뒤의 태그는 3~5글자입니다. (예: KR1) 입력한 태그: ${cleanedTagLine || "(없음)"}`,
      );
      return;
    }
    // 전적 검색과 같은 API 로 바로 조회한다. 예전엔 역할·챔피언까지 다 고른 마지막 등록에서야
    // 처음 조회해서, 없는 Riot ID 를 넣으면 끝에 가서야 실패했다.
    // (검색 결과는 서버에 2분 캐시돼 마지막 등록에서 Riot 을 다시 부르지 않는다)
    setIsCheckingRiotId(true);
    try {
      const summoner = await riotApi.getSummoner(
        cleanedGameName,
        cleanedTagLine,
      );
      // Riot 이 돌려준 정확한 표기(대소문자 등)로 등록한다
      const confirmed = {
        gameName: summoner?.gameName || cleanedGameName,
        tagLine: summoner?.tagLine || cleanedTagLine,
        summonerLevel: summoner?.summonerLevel,
      };
      setRiotIdInput(`${confirmed.gameName}#${confirmed.tagLine}`);
      setConfirmedSummoner(confirmed);
      setPendingRiotId({
        gameName: confirmed.gameName,
        tagLine: confirmed.tagLine,
      });
      setStep(2);
    } catch (err: any) {
      const status = err?.response?.status;
      const serverMsg = err?.response?.data?.message;
      // 서버가 한국어로 사유를 주면(예: 한국 서버 롤 기록 없음) 그대로, 아니면 상황별 안내
      const koreanServerMsg =
        typeof serverMsg === "string" && /[가-힣]/.test(serverMsg)
          ? serverMsg
          : null;
      if (koreanServerMsg) {
        setLocalError(koreanServerMsg);
      } else if (status === 404) {
        setLocalError(
          `Riot ID "${cleanedGameName}#${cleanedTagLine}"을(를) 찾을 수 없습니다. 롤 클라이언트에 보이는 Riot ID와 같은지 확인해주세요.`,
        );
      } else if (status === 429) {
        setLocalError("요청이 많아 잠시 후 다시 시도해주세요.");
      } else {
        setLocalError(
          "Riot ID를 확인하지 못했습니다. 잠시 후 다시 시도해주세요.",
        );
      }
    } finally {
      setIsCheckingRiotId(false);
    }
  };

  const handleGoBackToStep1 = () => {
    setStep(1);
    setPendingRiotId(null);
    setConfirmedSummoner(null);
    handleClearError();
  };

  const handleGoBack = () => {
    if (step === 3) {
      setStep(2);
      handleClearError();
      return;
    }
    handleGoBackToStep1();
  };

  const handleGoToRoleSelection = () => {
    setStep(3);
    handleClearError();
  };

  // 주/부 역할 변경 시 새 주 역할로 이동
  const updateExpandedForRoles = (main: Role, _sub: Role) => {
    setOpenSection(main);
  };

  const toggleSection = (role: Role) => {
    setOpenSection((prev) => (prev === role ? null : role));
  };

  // 주/부 역할별 최소 3개 충족 여부
  const mainRoleSatisfied = championsByRole[mainRole].length >= 3;
  const subRoleSatisfied = championsByRole[subRole].length >= 3;
  const canSubmit =
    mainRoleSatisfied && subRoleSatisfied && mainRole !== subRole;

  const [showCloseWarning, setShowCloseWarning] = useState(false);

  const handleClose = () => {
    if (step === 3) {
      if (!showCloseWarning) {
        setShowCloseWarning(true);
        setLocalError(
          "역할 및 챔피언 선택을 완료하지 않으면 게임에 참여할 수 없습니다. 다시 열면 이 단계부터 이어서 진행할 수 있습니다.",
        );
        return;
      }
      setShowCloseWarning(false);
      onClose();
      return;
    }
    onClose();
  };

  const handleRoleSubmit = async () => {
    handleClearError();
    if (mainRole === subRole) {
      setLocalError("주 역할과 부 역할은 동일할 수 없습니다.");
      return;
    }
    if (!mainRoleSatisfied || !subRoleSatisfied) {
      const missing: string[] = [];
      if (!mainRoleSatisfied)
        missing.push(
          `주 역할(${mainRole}): ${championsByRole[mainRole].length}/3`,
        );
      if (!subRoleSatisfied)
        missing.push(
          `부 역할(${subRole}): ${championsByRole[subRole].length}/3`,
        );
      setLocalError(
        `선호 챔피언을 역할별 최소 3개 선택해주세요. ${missing.join(", ")}`,
      );
      return;
    }
    if (!pendingRiotId) {
      setLocalError("소환사 정보가 비어 있습니다. 처음부터 다시 시도해주세요.");
      setStep(1);
      return;
    }
    setIsSubmitting(true);
    try {
      await registerAccount({
        gameName: pendingRiotId.gameName,
        tagLine: pendingRiotId.tagLine,
        mainRole: mainRole,
        subRole: subRole,
        championsByRole: championsByRole,
        peakTier: peakTier || undefined,
        peakRank: peakTier ? peakRank || undefined : undefined,
        peakLp:
          peakTier && ["MASTER", "GRANDMASTER", "CHALLENGER"].includes(peakTier)
            ? (peakLp ?? undefined)
            : undefined,
        roleTiers: toLineTierPayload(roleTiers),
      });
      onAccountAdded();
      onClose();
    } catch (err: any) {
      // 백엔드 에러 메시지 우선 (axios "Request failed with status code 400" 대신 실제 사유 노출)
      const msg = err?.response?.data?.message || err?.message;
      setLocalError(
        Array.isArray(msg)
          ? msg.join("\n")
          : msg || "계정 등록에 실패했습니다.",
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleChampionSelectionChange = (
    role: Role,
    selectedKeys: string[],
  ) => {
    setChampionsByRole((prev) => ({ ...prev, [role]: selectedKeys }));
  };

  const isLoading = isSubmitting || storeLoading || isCheckingRiotId;

  const modalTitle = () => {
    switch (step) {
      case 1:
        return "Riot 계정 추가 (1/3)";
      case 2:
        return "최고 티어 입력 (2/3)";
      case 3:
        return "역할 및 챔피언 선택 (3/3)";
      default:
        return "Riot 계정 추가";
    }
  };

  const modalDescription = () => {
    switch (step) {
      case 1:
        return "소환사 이름과 태그라인을 입력하여 Riot 계정을 연동합니다.";
      case 2:
        return "과거 시즌에 달성한 최고 티어가 있으면 입력해주세요.";
      case 3:
        return "주로 플레이하는 역할과 선호 챔피언을 선택해주세요.";
      default:
        return "";
    }
  };

  const stepHint = () => {
    switch (step) {
      case 1:
        return "롤 클라이언트의 Riot ID를 그대로 붙여 넣으면 됩니다. 예: Hide on bush#KR1";
      case 2:
        return "입력은 선택 사항입니다. 등록 후 계정 수정에서도 추가할 수 있습니다.";
      case 3:
        return "역할과 선호 챔피언은 게임 팀 배정과 밸런싱에 사용됩니다. 처음 한 번만 설정하면 됩니다.";
      default:
        return "";
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={handleClose} title={modalTitle()} size="lg">
      {localError && (
        <div className="mb-4 p-3 bg-accent-danger/10 border border-accent-danger rounded-lg flex items-center gap-2">
          <AlertCircle className="w-5 h-5 text-accent-danger" />
          <p className="text-sm text-accent-danger whitespace-pre-line">
            {localError}
          </p>
        </div>
      )}

      <p className="text-text-secondary mb-4">{modalDescription()}</p>

      <div className="mb-4 flex items-start gap-2 rounded-lg border border-accent-primary/25 bg-accent-primary/10 p-3">
        <Info className="mt-0.5 h-4 w-4 flex-shrink-0 text-accent-primary" />
        <p className="text-sm leading-5 text-text-secondary">{stepHint()}</p>
      </div>

      {/* 1단계에서 조회로 확인된 계정 — 어떤 계정으로 등록되는지 끝까지 보이게 */}
      {step !== 1 && confirmedSummoner && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg bg-accent-success/[0.08] px-3 py-2 text-sm">
          <span className="whitespace-nowrap text-xs text-accent-success">
            확인된 계정
          </span>
          <span className="min-w-0 break-keep font-semibold text-text-primary">
            {confirmedSummoner.gameName}#{confirmedSummoner.tagLine}
          </span>
          {confirmedSummoner.summonerLevel != null && (
            <span className="whitespace-nowrap text-xs text-text-tertiary">
              Lv.{confirmedSummoner.summonerLevel}
            </span>
          )}
        </div>
      )}

      {step === 1 && (
        <div className="space-y-4">
          <div>
            <div className="mb-1 flex items-center gap-1.5">
              <Label htmlFor="riotId" className="text-text-primary">
                Riot ID
              </Label>
              <InlineHelp text="롤 클라이언트 프로필에 보이는 '이름#태그'입니다. KR 서버 계정의 태그는 보통 KR1 형태입니다." />
            </div>
            <Input
              id="riotId"
              value={riotIdInput}
              onChange={(e) => setRiotIdInput(e.target.value)}
              onKeyDown={(e) => {
                // 한글 조합 중 Enter 는 글자 확정이라 넘기지 않는다
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  if (riotIdInput.trim() && !isLoading) {
                    void handleSummonerSubmit();
                  }
                }
              }}
              placeholder="예: Hide on bush#KR1"
              className="mt-1"
              autoComplete="off"
              spellCheck={false}
              disabled={isLoading}
            />
          </div>
        </div>
      )}

      {step === 3 && (
        <div className="space-y-4">
          {/* ── 역할 선택: 버튼 그룹 ── */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <div className="mb-1.5 flex items-center gap-1.5">
                <Label className="text-xs text-text-tertiary">주 역할</Label>
                <InlineHelp text="가장 자주 하거나 가장 자신 있는 포지션입니다. 팀 배정에서 우선 참고합니다." />
              </div>
              <div className="flex gap-1.5">
                {ROLES.map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => {
                      setMainRole(r);
                      updateExpandedForRoles(r, subRole);
                    }}
                    className={`flex-1 py-1.5 rounded-lg text-xs font-bold transition-all ${
                      mainRole === r
                        ? "bg-accent-primary text-accent-on shadow-sm"
                        : "bg-bg-tertiary text-text-secondary hover:text-text-primary"
                    }`}
                  >
                    {r}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <div className="mb-1.5 flex items-center gap-1.5">
                <Label className="text-xs text-text-tertiary">부 역할</Label>
                <InlineHelp text="주 역할을 못 가는 경우 참고할 대체 포지션입니다." />
              </div>
              <div className="flex gap-1.5">
                {ROLES.map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => {
                      setSubRole(r);
                      updateExpandedForRoles(mainRole, r);
                    }}
                    className={`flex-1 py-1.5 rounded-lg text-xs font-bold transition-all ${
                      subRole === r
                        ? "bg-violet-600 text-white shadow-sm"
                        : "bg-bg-tertiary text-text-secondary hover:text-text-primary"
                    }`}
                  >
                    {r}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {mainRole === subRole && (
            <p className="text-xs text-accent-danger">
              주 역할과 부 역할은 달라야 합니다.
            </p>
          )}

          <div className="rounded-lg bg-bg-tertiary/70 px-3 py-2 text-xs leading-5 text-text-secondary">
            주 역할과 부 역할은 각각 선호 챔피언을 최소 3개 선택해야 합니다.
            최근에 자주 쓰는 챔피언 위주로 골라도 됩니다.
          </div>

          {/* ── 아코디언 섹션: 주/부 역할 펼침, 나머지 접힘 ── */}
          <div className="space-y-2 max-h-[50vh] overflow-y-auto pr-1">
            {/* 주 역할 섹션 — 자동포커스 대상 */}
            <RoleAccordionSection
              role={mainRole}
              label="주 역할"
              isExpanded={openSection === mainRole}
              onToggle={() => toggleSection(mainRole)}
              isRequired
              autoFocusSearch
              champions={champions}
              championsLoading={championsLoading}
              selectedChampions={championsByRole[mainRole]}
              onSelectionChange={(keys) =>
                handleChampionSelectionChange(mainRole, keys)
              }
            />
            {/* 주 역할 완료 버튼 */}
            {openSection === mainRole && mainRoleSatisfied && (
              <button
                type="button"
                onClick={() => setOpenSection(subRole)}
                className="w-full flex items-center justify-center gap-2 py-2 text-sm font-semibold text-accent-on bg-accent-primary hover:bg-accent-hover rounded-lg transition-colors"
              >
                주 역할 완료 — 부 역할 선택하기
                <ArrowRight className="w-4 h-4" />
              </button>
            )}

            {/* 부 역할 섹션 */}
            {mainRole !== subRole && (
              <RoleAccordionSection
                role={subRole}
                label="부 역할"
                isExpanded={openSection === subRole}
                onToggle={() => toggleSection(subRole)}
                isRequired
                champions={champions}
                championsLoading={championsLoading}
                selectedChampions={championsByRole[subRole]}
                onSelectionChange={(keys) =>
                  handleChampionSelectionChange(subRole, keys)
                }
              />
            )}
            {/* 부 역할 완료 버튼 */}
            {openSection === subRole && subRoleSatisfied && (
              <button
                type="button"
                onClick={() => setOpenSection(null)}
                className="w-full flex items-center justify-center gap-2 py-2 text-sm font-semibold text-accent-on bg-accent-primary hover:bg-accent-hover rounded-lg transition-colors"
              >
                부 역할 완료
                <ArrowRight className="w-4 h-4" />
              </button>
            )}

            {/* 나머지 역할 — 선택 사항, 접힌 상태 */}
            {ROLES.filter((r) => r !== mainRole && r !== subRole).map(
              (role) => (
                <RoleAccordionSection
                  key={role}
                  role={role}
                  label="기타"
                  isExpanded={openSection === role}
                  onToggle={() => toggleSection(role)}
                  isRequired={false}
                  champions={champions}
                  championsLoading={championsLoading}
                  selectedChampions={championsByRole[role]}
                  onSelectionChange={(keys) =>
                    handleChampionSelectionChange(role, keys)
                  }
                />
              ),
            )}
          </div>
        </div>
      )}

      {step === 2 && (
        <div className="max-h-[58vh] space-y-4 overflow-y-auto pr-1">
          <PeakTierSelector
            peakTier={peakTier}
            peakRank={peakRank}
            onTierChange={setPeakTier}
            onRankChange={setPeakRank}
            peakLp={peakLp}
            onLpChange={setPeakLp}
            disabled={isLoading}
          />
          <LineTierSelector
            value={roleTiers}
            onChange={setRoleTiers}
            disabled={isLoading}
          />
        </div>
      )}

      <div className="flex justify-end gap-3 pt-4">
        {(step === 2 || step === 3) && (
          <Button variant="outline" onClick={handleGoBack} disabled={isLoading}>
            뒤로
          </Button>
        )}
        <Button
          variant="outline"
          onClick={step === 3 ? handleClose : onClose}
          disabled={isLoading}
        >
          <X className="w-4 h-4 mr-2" />
          취소
        </Button>
        {step === 1 && (
          <Button
            onClick={handleSummonerSubmit}
            disabled={!riotIdInput.trim() || isLoading}
          >
            {isLoading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {isCheckingRiotId ? "확인 중" : "다음"}
          </Button>
        )}
        {step === 2 && (
          <Button onClick={handleGoToRoleSelection} disabled={isLoading}>
            다음
          </Button>
        )}
        {step === 3 && (
          <Button onClick={handleRoleSubmit} disabled={isLoading || !canSubmit}>
            {isLoading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            계정 등록
          </Button>
        )}
      </div>
    </Modal>
  );
}

function InlineHelp({ text }: { text: string }) {
  return (
    <span className="group relative inline-flex">
      <button
        type="button"
        className="inline-flex h-4 w-4 items-center justify-center rounded-full text-text-tertiary transition-colors hover:text-text-primary focus:outline-none focus:ring-2 focus:ring-accent-primary/40"
        aria-label={text}
        title={text}
      >
        <Info className="h-3.5 w-3.5" />
      </button>
      <span className="pointer-events-none absolute left-1/2 top-6 z-20 hidden w-56 -translate-x-1/2 rounded-lg border border-bg-tertiary bg-bg-elevated px-3 py-2 text-xs leading-5 text-text-secondary shadow-xl group-hover:block group-focus-within:block">
        {text}
      </span>
    </span>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// RoleAccordionSection — 역할별 아코디언 섹션
// ─────────────────────────────────────────────────────────────────────────────

const POSITION_LABEL: Record<string, string> = {
  TOP: "탑",
  JUNGLE: "정글",
  MID: "미드",
  ADC: "원딜",
  SUPPORT: "서폿",
};

function RoleAccordionSection({
  role,
  label,
  isExpanded,
  onToggle,
  isRequired,
  autoFocusSearch = false,
  champions,
  championsLoading,
  selectedChampions,
  onSelectionChange,
  onComplete,
}: {
  role: string;
  label: string;
  isExpanded: boolean;
  onToggle: () => void;
  isRequired: boolean;
  /** 검색창 자동포커스 — 주 역할 섹션에만 true */
  autoFocusSearch?: boolean;
  champions: Champion[];
  championsLoading: boolean;
  selectedChampions: string[];
  onSelectionChange: (keys: string[]) => void;
  /** 3개 이상 선택 완료 후 다음 섹션으로 이동 */
  onComplete?: () => void;
}) {
  const count = selectedChampions.length;
  const isSatisfied = count >= 3;

  return (
    <div
      className={`rounded-xl border transition-colors ${
        isExpanded
          ? "border-bg-elevated bg-bg-secondary/50"
          : "border-bg-tertiary"
      }`}
    >
      {/* 아코디언 헤더 */}
      <button
        type="button"
        onClick={onToggle}
        className="flex items-center gap-2.5 w-full px-4 py-3 text-left"
      >
        {/* 포지션 아이콘 */}
        <Image
          src={getRoleIcon(role) || ""}
          alt={role}
          width={20}
          height={20}
          className="opacity-80"
          unoptimized
        />

        {/* 역할 이름 + 라벨 */}
        <span className="text-sm font-bold text-text-primary">
          {POSITION_LABEL[role] || role}
        </span>
        <span
          className={`text-[10px] px-1.5 py-0.5 rounded-full font-medium ${
            isRequired
              ? "text-accent-primary bg-accent-primary/10"
              : "text-text-muted bg-bg-tertiary"
          }`}
        >
          {label}
        </span>

        {/* 선택 상태 뱃지 */}
        {count > 0 && (
          <span
            className={`text-xs font-bold px-1.5 py-0.5 rounded-full ${
              isSatisfied
                ? "text-accent-success bg-accent-success/10"
                : "text-accent-warning bg-accent-warning/10"
            }`}
          >
            {count}/{isRequired ? "3+" : "5"}
          </span>
        )}

        {/* 필수 미충족 경고 점 */}
        {isRequired && !isSatisfied && (
          <span className="w-2 h-2 rounded-full bg-accent-warning animate-pulse" />
        )}

        {/* 화살표 */}
        <ChevronDown
          className={`w-4 h-4 text-text-muted ml-auto transition-transform duration-200 ${
            isExpanded ? "rotate-180" : ""
          }`}
        />
      </button>

      {/* 아코디언 본문 — 펼침 시 */}
      {isExpanded && (
        <div className="px-4 pb-4">
          {championsLoading ? (
            <div className="flex justify-center py-6">
              <Loader2 className="animate-spin text-text-tertiary" />
            </div>
          ) : (
            <>
              <p className="mb-3 text-xs leading-5 text-text-tertiary">
                {isRequired
                  ? "필수 역할은 최소 3개를 선택해야 등록할 수 있습니다."
                  : "기타 역할은 선택 사항입니다. 가능한 챔피언이 있으면 추가해도 됩니다."}
              </p>
              <ChampionSelector
                allChampions={champions}
                selectedChampions={selectedChampions}
                onSelectionChange={onSelectionChange}
                maxSelection={5}
                minSelection={isRequired ? 3 : 1}
                isExpanded={isExpanded}
                autoFocus={autoFocusSearch}
                role={role}
              />
            </>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * 열 때마다 새로 만든다 — 지난번 입력값·단계·오류가 남지 않게(useOpenCount key).
 * 닫을 때는 그대로 두어 닫힘 애니메이션이 산다.
 */
export function AddAccountModal(props: AddAccountModalProps) {
  const openCount = useOpenCount(props.isOpen);
  return <AddAccountModalInner key={openCount} {...props} />;
}
