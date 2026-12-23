import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Inject,
  Optional,
  OnModuleInit,
  forwardRef,
} from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { RedisService } from "../redis/redis.service";
import { GameTitle, Prisma, RoomStatus, Role, TeamMode } from "@nexus/database";
import { MatchService } from "../match/match.service";
import { getGame } from "@nexus/types";
// 클라이언트와 값이 어긋나지 않도록 공용 패키지에서 가져온다.
import {
  ROLE_SELECTION_TIME_MS,
  ROLE_SELECTION_EXTENSION_MS as EXTENSION_TIME_MS,
  ROLE_SELECTION_MAX_EXTENSIONS_PER_USER as EXTENSION_MAX_PER_USER,
} from "@nexus/types";

export interface RoleSelectionState {
  roomId: string;
  timerEnd: number;
  startedAt: number;
}

export interface RoleSelectionCaptainReadyState {
  readyCaptainIds: string[];
  readyCount: number;
  requiredCount: number;
  allReady: boolean;
}

/** 재시작 복구용으로 Redis 에 저장하는 한 덩어리 (소켓 점검 H3) */
interface PersistedRoleSelection {
  state: RoleSelectionState;
  /** userId → 사용한 연장 횟수 */
  extended: Record<string, number>;
  /** 팀 역할 확정을 누른 팀장 */
  ready: string[];
}

const ROLE_SELECTION_KEY = (roomId: string) => `role-selection:state:${roomId}`;
/** 역할 선택은 수 분이면 끝난다. 2시간이면 연장을 다 써도 충분하고 방치된 키도 곧 사라진다 */
const ROLE_SELECTION_TTL_SECONDS = 2 * 60 * 60;
/**
 * 재시작 직후 복원한 세션의 최소 남은 시간(ms).
 * 배포로 끊긴 동안 마감이 지났어도, 참가자가 막 재접속하는 순간 자동 배정이
 * 돌지 않게 복원 시점부터 이만큼은 보장한다.
 */
const RESTORE_MIN_REMAINING_MS = 15_000;

/**
 * 팀원의 User 에서 밖으로 내보내도 되는 칼럼.
 *
 * 예전에는 `user: true` 로 읽은 방을 그대로 소켓(`role-selection-completed`,
 * `select-role` 응답)과 REST 응답에 실었다. `user: true` 는 User 의 모든 칼럼이라
 * 이메일(평문·암호문·조회 해시), 비밀번호 해시, 방송 토큰 해시, 정지 사유까지
 * 방 전체에 방송됐다. 배그 방도 팀 확정 때 completeRoleSelection 을 타므로
 * 방이 시작될 때마다 나갔다 (2026-12 보안 점검 H1).
 *
 * 이 파일에서 User 를 읽을 때는 `true` 를 쓰지 말고 필요한 칼럼만 고른다.
 * 화면이 쓰는 것은 id·이름·아바타뿐이다.
 */
const PUBLIC_USER_SELECT = {
  id: true,
  username: true,
  avatar: true,
} satisfies Prisma.UserSelect;

/**
 * 방 행에서 비밀번호 해시를 뺀다.
 *
 * `include` 로 읽은 Room 에는 스칼라 칼럼이 전부 들어 있고 그 안에 방 비밀번호
 * 해시(`password`)가 있다. 이 모듈이 돌려주는 방은 소켓·REST 로 그대로 나가므로
 * 반환 직전에 반드시 이 함수를 거친다. 화면은 이 값을 읽지 않는다.
 */
function withoutRoomPassword<T extends { password?: unknown }>(
  room: T,
): Omit<T, "password"> {
  // 밑줄로 시작하는 이름은 "일부러 안 쓴다"는 표시다(eslint varsIgnorePattern).
  const { password: _password, ...rest } = room;
  return rest;
}

@Injectable()
export class RoleSelectionService implements OnModuleInit {
  private readonly logger = new Logger(RoleSelectionService.name);
  private roleSelectionStates = new Map<string, RoleSelectionState>();
  private readyCaptains = new Map<string, Set<string>>();
  // roomId → (userId → 사용한 연장 횟수). 인당 EXTENSION_MAX_PER_USER 회까지 허용한다.
  private extendedUsers = new Map<string, Map<string, number>>();

  constructor(
    private readonly prisma: PrismaService,
    @Inject(forwardRef(() => MatchService))
    private readonly matchService: MatchService,
    @Optional() private readonly redis?: RedisService,
  ) {}

  // ========================================
  // 재시작 복구 (소켓 점검 H3)
  //
  // 상태·준비·연장 횟수가 전부 인메모리 Map 이라 재시작하면 "역할 선택이 진행 중이 아닙니다"
  // 로 막히고 방이 ROLE_SELECTION 에 고정됐다(재시작도 DRAFT_COMPLETED 만 허용).
  // Redis 에 저장하고 부팅 때 복원한다. 타이머(setTimeout)는 게이트웨이가 첫 재접속 때 다시 건다.
  // ========================================

  async onModuleInit() {
    try {
      await this.restoreStates();
    } catch (error) {
      this.logger.warn(
        `역할 선택 상태 복원 실패 (정상 시작으로 계속): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  /** ROLE_SELECTION 방의 상태를 Redis → 메모리로 복원한다 */
  private async restoreStates() {
    const rooms = await this.prisma.room.findMany({
      where: { status: RoomStatus.ROLE_SELECTION },
      select: { id: true },
    });

    let restored = 0;
    for (const { id: roomId } of rooms) {
      const saved = this.redis ? await this.readPersisted(roomId) : null;
      const now = Date.now();
      // 저장본이 없는 방(이 변경 이전에 시작됐거나 키가 만료됨)은 새 타이머로 이어간다.
      // 이미 고른 역할은 DB 에 있으므로 남은 사람만 마감 때 자동 배정되고, 방을 영구히
      // 멈춰 두는 것보다 낫다. 연장 횟수는 알 수 없어 처음부터 센다.
      const state: RoleSelectionState = saved?.state ?? {
        roomId,
        startedAt: now,
        timerEnd: now + ROLE_SELECTION_TIME_MS,
      };
      state.timerEnd = Math.max(state.timerEnd, now + RESTORE_MIN_REMAINING_MS);

      this.roleSelectionStates.set(roomId, state);
      if (saved?.ready.length) {
        this.readyCaptains.set(roomId, new Set(saved.ready));
      }
      if (saved && Object.keys(saved.extended).length > 0) {
        this.extendedUsers.set(roomId, new Map(Object.entries(saved.extended)));
      }
      this.persist(roomId);
      restored++;
      if (!saved) {
        this.logger.warn(`방 ${roomId}: 저장된 상태 없음 — 새 타이머로 이어감`);
      }
    }
    if (restored > 0) {
      this.logger.log(`역할 선택 상태 ${restored}건 복원됨`);
    }
  }

  private async readPersisted(
    roomId: string,
  ): Promise<PersistedRoleSelection | null> {
    const raw = await this.redis!.get(ROLE_SELECTION_KEY(roomId));
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as PersistedRoleSelection;
      if (!parsed?.state || typeof parsed.state.timerEnd !== "number") {
        return null;
      }
      return {
        state: parsed.state,
        extended: parsed.extended ?? {},
        ready: Array.isArray(parsed.ready) ? parsed.ready : [],
      };
    } catch {
      this.logger.warn(`방 ${roomId}: 저장된 역할 선택 상태 손상 — 무시`);
      return null;
    }
  }

  /** 현재 상태·준비·연장 횟수를 Redis 에 저장 (실패해도 진행은 막지 않는다) */
  private persist(roomId: string): void {
    const state = this.roleSelectionStates.get(roomId);
    if (!this.redis || !state) return;
    const payload: PersistedRoleSelection = {
      state,
      extended: Object.fromEntries(this.extendedUsers.get(roomId) ?? []),
      ready: [...(this.readyCaptains.get(roomId) ?? [])],
    };
    this.redis
      .set(
        ROLE_SELECTION_KEY(roomId),
        JSON.stringify(payload),
        ROLE_SELECTION_TTL_SECONDS,
      )
      .catch((error: unknown) =>
        this.logger.warn(
          `역할 선택 상태 저장 실패 (${roomId}): ${
            error instanceof Error ? error.message : String(error)
          }`,
        ),
      );
  }

  /** 메모리와 Redis 에서 방의 역할 선택 상태를 모두 지운다 */
  private forget(roomId: string): void {
    this.roleSelectionStates.delete(roomId);
    this.extendedUsers.delete(roomId);
    this.readyCaptains.delete(roomId);
    this.redis?.del(ROLE_SELECTION_KEY(roomId)).catch(() => undefined);
  }

  /**
   * 역할 동시 선택 충돌(P2034) 발생 시 직렬화 트랜잭션을 재시도한다.
   */
  private async runSerializableTx<T>(
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
    maxRetries = 3,
  ): Promise<T> {
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        return await this.prisma.$transaction(fn, {
          isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        });
      } catch (error: any) {
        if (error?.code === "P2034" && attempt < maxRetries) {
          continue;
        }
        throw error;
      }
    }

    throw new BadRequestException("트랜잭션 재시도 한도를 초과했습니다.");
  }

  // ========================================
  // Role Selection Initialization
  // ========================================

  async startRoleSelection(roomId: string) {
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      include: {
        teams: {
          include: {
            members: {
              // User 전체가 아니라 공개 칼럼만 (PUBLIC_USER_SELECT 설명 참고)
              include: {
                user: { select: PUBLIC_USER_SELECT },
              },
            },
          },
        },
      },
    });

    if (!room) {
      throw new NotFoundException("Room not found");
    }

    // 포지션이 없는 게임에는 역할 선택 단계 자체가 없다(배그).
    // 여기서 막지 않으면 라인 5개짜리 화면이 배그 방에 열린다.
    if (!getGame(room.gameTitle).hasPositions) {
      throw new BadRequestException(
        `${getGame(room.gameTitle).label}에는 역할 선택 단계가 없습니다.`,
      );
    }

    if (room.status !== RoomStatus.DRAFT_COMPLETED) {
      throw new BadRequestException(
        "Room must be in DRAFT_COMPLETED status to start role selection",
      );
    }

    // Update room status
    await this.prisma.room.update({
      where: { id: roomId },
      data: { status: RoomStatus.ROLE_SELECTION },
    });

    // Initialize state
    const now = Date.now();
    const state: RoleSelectionState = {
      roomId,
      timerEnd: now + ROLE_SELECTION_TIME_MS,
      startedAt: now,
    };

    this.roleSelectionStates.set(roomId, state);
    this.readyCaptains.delete(roomId);
    this.persist(roomId);

    return {
      // REST(POST /role-selection/:roomId/start) 응답으로 그대로 나간다.
      room: withoutRoomPassword(room),
      state,
      timeRemaining: ROLE_SELECTION_TIME_MS,
    };
  }

  // ========================================
  // Role Selection
  // ========================================

  async cancelRole(userId: string, roomId: string) {
    const member = await this.prisma.teamMember.findFirst({
      where: { userId, team: { roomId } },
      include: { team: { select: { room: { select: { teamMode: true } } } } },
    });
    if (!member) {
      throw new ForbiddenException("User is not a member of any team");
    }
    if (!member.assignedRole) {
      throw new BadRequestException("선택된 역할이 없습니다.");
    }
    if (member.team.room.teamMode === TeamMode.AUTO_BALANCE) {
      throw new BadRequestException(
        "자동 밸런스로 확정된 역할은 변경할 수 없습니다.",
      );
    }
    await this.prisma.teamMember.update({
      where: { id: member.id },
      data: { assignedRole: null },
    });
    return { memberId: member.id, teamId: member.teamId };
  }

  async selectRole(userId: string, roomId: string, role: Role) {
    return this.runSerializableTx(async (tx) => {
      const room = await tx.room.findUnique({
        where: { id: roomId },
        include: {
          // 누가 어느 팀인지만 확인한다. 이 방은 반환하지 않으므로
          // User 는 읽을 필요가 없다.
          teams: {
            include: {
              members: true,
            },
          },
        },
      });

      if (!room) {
        throw new NotFoundException("Room not found");
      }

      if (room.teamMode === TeamMode.AUTO_BALANCE) {
        throw new BadRequestException(
          "자동 밸런스로 확정된 역할은 변경할 수 없습니다.",
        );
      }

      if (room.status !== RoomStatus.ROLE_SELECTION) {
        throw new BadRequestException("Room is not in role selection phase");
      }

      // Find the user's team
      let userTeam = null;
      let userTeamMember = null;

      for (const team of room.teams) {
        const member = team.members.find(
          (m: (typeof team.members)[number]) => m.userId === userId,
        );
        if (member) {
          userTeam = team;
          userTeamMember = member;
          break;
        }
      }

      if (!userTeam || !userTeamMember) {
        throw new ForbiddenException("User is not a member of any team");
      }

      // Serializable 트랜잭션 안에서 체크+업데이트:
      // 같은 팀에 이미 동일 역할을 가진 다른 멤버가 있으면 count=0 반환.
      // 동시에 같은 역할을 고른 경우 한쪽 트랜잭션은 P2034로 재시도되고,
      // 재시도 시 이미 선점된 역할이므로 count=0이 된다.
      const updateResult = await tx.teamMember.updateMany({
        where: {
          id: userTeamMember.id,
          team: {
            members: {
              none: {
                assignedRole: role,
                id: { not: userTeamMember.id },
              },
            },
          },
        },
        data: { assignedRole: role },
      });

      if (updateResult.count === 0) {
        throw new BadRequestException(
          `Role ${role} is already taken by another team member`,
        );
      }

      // updateMany는 include를 지원하지 않으므로 업데이트 후 재조회
      const updatedMember = await tx.teamMember.findUnique({
        where: { id: userTeamMember.id },
        // 이 member 는 select-role 응답(소켓 ack·REST)으로 나간다. 공개 칼럼만.
        include: { user: { select: PUBLIC_USER_SELECT } },
      });

      if (!updatedMember) {
        throw new NotFoundException("Team member not found after update");
      }

      // Check if all roles are selected against the same serialized snapshot
      const allRolesSelected = await this.checkAllRolesSelected(roomId, tx);

      return {
        member: updatedMember,
        teamId: userTeam.id,
        allRolesSelected,
      };
    });
  }

  // ========================================
  // Completion Check
  // ========================================

  async checkAllRolesSelected(
    roomId: string,
    tx: Prisma.TransactionClient | PrismaService = this.prisma,
  ): Promise<boolean> {
    const room = await tx.room.findUnique({
      where: { id: roomId },
      include: {
        teams: {
          include: {
            members: true,
          },
        },
      },
    });

    if (!room) {
      return false;
    }

    // Check if all team members have selected a role
    for (const team of room.teams) {
      for (const member of team.members) {
        if (!member.assignedRole) {
          return false;
        }
      }
    }

    return true;
  }

  /**
   * Auto-assign roles for all team members based on their preferred positions.
   * Priority: mainRole → subRole → random from remaining roles.
   * Members are shuffled first to ensure fairness when preferences conflict.
   */
  async autoAssignRolesByPreference(roomId: string): Promise<void> {
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      include: {
        teams: {
          include: {
            members: {
              include: {
                user: {
                  include: {
                    riotAccounts: {
                      orderBy: [
                        { isPrimary: "desc" },
                        { verifiedAt: { sort: "desc", nulls: "last" } },
                        { createdAt: "asc" },
                      ],
                      take: 1,
                    },
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!room) return;

    const ALL_ROLES: Role[] = [
      Role.TOP,
      Role.JUNGLE,
      Role.MID,
      Role.ADC,
      Role.SUPPORT,
    ];

    for (const team of room.teams) {
      // Shuffle members for fairness when preferences conflict
      const members = [...team.members];
      for (let i = members.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [members[i], members[j]] = [members[j], members[i]];
      }

      const assignedRoles = new Set<Role>();
      const assignments = new Map<string, Role>(); // memberId → role

      // Pass 1: Assign mainRole where not contested
      for (const member of members) {
        const primaryAccount = member.user.riotAccounts[0];
        const mainRole = primaryAccount?.mainRole as Role | undefined;
        if (mainRole && !assignedRoles.has(mainRole)) {
          assignments.set(member.id, mainRole);
          assignedRoles.add(mainRole);
        }
      }

      // Pass 2: Assign subRole for members who didn't get their mainRole
      for (const member of members) {
        if (assignments.has(member.id)) continue;
        const primaryAccount = member.user.riotAccounts[0];
        const subRole = primaryAccount?.subRole as Role | undefined;
        if (subRole && !assignedRoles.has(subRole)) {
          assignments.set(member.id, subRole);
          assignedRoles.add(subRole);
        }
      }

      // Pass 3: Assign random remaining roles for still-unassigned members
      const remainingRoles = ALL_ROLES.filter((r) => !assignedRoles.has(r));
      for (let i = remainingRoles.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [remainingRoles[i], remainingRoles[j]] = [
          remainingRoles[j],
          remainingRoles[i],
        ];
      }

      let remainingIdx = 0;
      for (const member of members) {
        if (assignments.has(member.id)) continue;
        const role = remainingRoles[remainingIdx++];
        if (role) assignments.set(member.id, role);
      }

      // Persist all assignments
      for (const [memberId, role] of assignments) {
        await this.prisma.teamMember.update({
          where: { id: memberId },
          data: { assignedRole: role },
        });
      }
    }
  }

  async autoAssignRemainingRoles(roomId: string): Promise<void> {
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      include: {
        teams: {
          include: { members: true },
        },
      },
    });

    if (!room) return;
    // 포지션이 없는 게임(배그)에 라인을 배정하면 없는 개념이 데이터에 남는다.
    if (!getGame(room.gameTitle).hasPositions) return;

    const ALL_ROLES: Role[] = [
      Role.TOP,
      Role.JUNGLE,
      Role.MID,
      Role.ADC,
      Role.SUPPORT,
    ];

    for (const team of room.teams) {
      const takenRoles = team.members
        .filter((m: (typeof team.members)[number]) => m.assignedRole)
        .map((m: (typeof team.members)[number]) => m.assignedRole as Role);

      const remainingRoles = ALL_ROLES.filter((r) => !takenRoles.includes(r));

      // Shuffle remaining roles for random assignment
      for (let i = remainingRoles.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [remainingRoles[i], remainingRoles[j]] = [
          remainingRoles[j],
          remainingRoles[i],
        ];
      }

      const unassignedMembers = team.members.filter(
        (m: (typeof team.members)[number]) => !m.assignedRole,
      );

      for (let i = 0; i < unassignedMembers.length; i++) {
        const role = remainingRoles[i];
        if (!role) continue;
        await this.prisma.teamMember.update({
          where: { id: unassignedMembers[i].id },
          data: { assignedRole: role },
        });
      }
    }
  }

  /**
   * 팀 편성 확정.
   *
   * 이름은 "역할 선택 완료"지만 자동 밸런스 확정 경로도 여기로 들어온다.
   * 게임에 따라 하는 일이 갈린다 —
   *   롤: 라인이 전부 정해졌는지 확인하고 대진표를 만든다
   *   배그: 라인이 없고 대진표도 만들지 않는다. 배틀로얄·킬내기는 스크림이,
   *        자유 매치는 방이 알아서 진행을 맡는다
   */
  async completeRoleSelection(roomId: string) {
    const gameOfRoom = await this.prisma.room.findUnique({
      where: { id: roomId },
      select: { gameTitle: true, pubgGameMode: true },
    });
    const game = getGame(gameOfRoom?.gameTitle ?? GameTitle.LOL);

    if (game.hasPositions) {
      const allSelected = await this.checkAllRolesSelected(roomId);
      if (!allSelected) {
        throw new BadRequestException(
          "Not all team members have selected their roles",
        );
      }
    }

    // Get room data first
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      include: {
        teams: {
          include: {
            members: {
              // User 전체가 아니라 공개 칼럼만 (PUBLIC_USER_SELECT 설명 참고)
              include: {
                user: { select: PUBLIC_USER_SELECT },
              },
            },
          },
        },
      },
    });

    if (!room) {
      throw new NotFoundException("Room not found");
    }

    /**
     * 배그 방은 대진표를 만들지 않는다.
     *
     * 대진표는 2~8팀만 만들 수 있는데 배그는 25팀까지 간다. 배틀로얄·킬내기는
     * 라운드 누적(`Scrim`)이 진행을 맡고, 자유 매치는 애초에 결과를 남기지
     * 않는 방이라 만들 대진표가 없다. 모드로 가르면 자유 매치가 롤 경로로
     * 새어 들어가 12팀부터 "Unsupported team count" 로 시작 자체가 막힌다.
     */
    const skipBracket =
      (gameOfRoom?.gameTitle ?? GameTitle.LOL) === GameTitle.PUBG;

    if (skipBracket) {
      await this.prisma.room.update({
        where: { id: roomId },
        data: { status: RoomStatus.IN_PROGRESS },
      });
    } else {
      // Generate bracket (this will also update room status to IN_PROGRESS)
      // If bracket generation fails, we should not proceed to IN_PROGRESS status
      try {
        await this.matchService.generateBracket(room.hostId, roomId);
        // Bracket generation successful - room status is already updated to IN_PROGRESS
      } catch (error: any) {
        // Log error with more details
        console.error("Error generating bracket:", error);

        // If bracket generation fails, throw error instead of silently continuing
        // This prevents room from being in IN_PROGRESS state without a bracket
        throw new BadRequestException(
          `Failed to generate bracket: ${error.message || "Unknown error"}. Please try again or generate bracket manually.`,
        );
      }
    }

    // Fetch updated room (status already updated by generateBracket)
    const updatedRoom = await this.prisma.room.findUnique({
      where: { id: roomId },
      include: {
        teams: {
          include: {
            members: {
              // User 전체가 아니라 공개 칼럼만 (PUBLIC_USER_SELECT 설명 참고)
              include: {
                user: { select: PUBLIC_USER_SELECT },
              },
            },
          },
        },
      },
    });

    if (!updatedRoom) {
      throw new NotFoundException("Room not found after bracket generation");
    }

    // Clean up state
    this.forget(roomId);

    // REST(POST /role-selection/:roomId/complete) 응답으로 그대로 나간다.
    return withoutRoomPassword(updatedRoom);
  }

  // ========================================
  // State Management
  // ========================================

  getRoleSelectionState(roomId: string): RoleSelectionState | undefined {
    return this.roleSelectionStates.get(roomId);
  }

  clearRoleSelectionState(roomId: string): void {
    this.forget(roomId);
  }

  async getCaptainReadyState(
    roomId: string,
  ): Promise<RoleSelectionCaptainReadyState> {
    const teams = await this.prisma.team.findMany({
      where: { roomId },
      select: { captainId: true },
    });
    const captainIds = new Set(teams.map((team) => team.captainId));
    const ready = this.readyCaptains.get(roomId) ?? new Set<string>();

    for (const captainId of ready) {
      if (!captainIds.has(captainId)) ready.delete(captainId);
    }

    if (ready.size > 0) this.readyCaptains.set(roomId, ready);

    return {
      readyCaptainIds: [...ready],
      readyCount: ready.size,
      requiredCount: captainIds.size,
      allReady: captainIds.size > 0 && ready.size === captainIds.size,
    };
  }

  async markCaptainReady(
    userId: string,
    roomId: string,
  ): Promise<RoleSelectionCaptainReadyState> {
    if (!this.roleSelectionStates.has(roomId)) {
      throw new BadRequestException("역할 선택이 진행 중이 아닙니다.");
    }

    const team = await this.prisma.team.findFirst({
      where: { roomId, captainId: userId },
      select: { id: true },
    });
    if (!team) {
      throw new ForbiddenException("팀장만 팀 역할을 확정할 수 있습니다.");
    }

    let ready = this.readyCaptains.get(roomId);
    if (!ready) {
      ready = new Set<string>();
      this.readyCaptains.set(roomId, ready);
    }
    ready.add(userId);
    this.persist(roomId);

    return this.getCaptainReadyState(roomId);
  }

  // 1회당 15초 연장, 인당 EXTENSION_MAX_PER_USER 회까지.
  // 반환값: 새 timerEnd(ms)와 해당 유저의 사용/잔여 횟수
  extendTimer(
    userId: string,
    roomId: string,
  ): { timerEnd: number; usedExtensions: number; remainingExtensions: number } {
    const state = this.roleSelectionStates.get(roomId);
    if (!state) {
      throw new BadRequestException("역할 선택 세션이 없습니다.");
    }

    if (!this.extendedUsers.has(roomId)) {
      this.extendedUsers.set(roomId, new Map());
    }
    const extended = this.extendedUsers.get(roomId)!;
    const used = extended.get(userId) ?? 0;
    if (used >= EXTENSION_MAX_PER_USER) {
      throw new BadRequestException(
        `연장은 인당 ${EXTENSION_MAX_PER_USER}회까지만 가능합니다.`,
      );
    }

    const nextUsed = used + 1;
    extended.set(userId, nextUsed);
    state.timerEnd += EXTENSION_TIME_MS;
    this.persist(roomId);

    return {
      timerEnd: state.timerEnd,
      usedExtensions: nextUsed,
      remainingExtensions: EXTENSION_MAX_PER_USER - nextUsed,
    };
  }

  // 해당 유저가 이 방에서 남은 연장 횟수
  getRemainingExtensions(userId: string, roomId: string): number {
    const used = this.extendedUsers.get(roomId)?.get(userId) ?? 0;
    return Math.max(0, EXTENSION_MAX_PER_USER - used);
  }

  getTimeRemaining(roomId: string): number {
    const state = this.roleSelectionStates.get(roomId);
    if (!state) {
      return 0;
    }

    const now = Date.now();
    const remaining = state.timerEnd - now;
    return Math.max(0, remaining);
  }

  async getRoleSelectionData(roomId: string) {
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      include: {
        teams: {
          include: {
            members: {
              include: {
                user: {
                  select: {
                    id: true,
                    username: true,
                    avatar: true,
                    riotAccounts: {
                      orderBy: [
                        { isPrimary: "desc" },
                        { verifiedAt: { sort: "desc", nulls: "last" } },
                        { createdAt: "asc" },
                      ],
                      take: 1,
                      select: {
                        gameName: true,
                        tagLine: true,
                        tier: true,
                        rank: true,
                        peakTier: true,
                        peakRank: true,
                        mainRole: true,
                        subRole: true,
                        roleTiers: {
                          select: {
                            role: true,
                            tier: true,
                            rank: true,
                            lp: true,
                          },
                        },
                        championPreferences: {
                          select: { role: true, championId: true, order: true },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        discordChannels: true,
      },
    });

    if (!room) {
      throw new NotFoundException("Room not found");
    }

    const state = this.getRoleSelectionState(roomId);
    const timeRemaining = this.getTimeRemaining(roomId);

    return {
      // join-room 응답·role-selection-started·GET /role-selection/:roomId 로
      // 나가는 방이다. User 는 위에서 이미 골라 읽지만 Room 스칼라에는
      // 비밀번호 해시가 섞여 있어 여기서 뺀다.
      room: withoutRoomPassword(room),
      state,
      timerEndAt: state?.timerEnd ?? null,
      timeRemaining,
      captainReady: await this.getCaptainReadyState(roomId),
    };
  }
}
