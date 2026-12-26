import {
  Controller,
  Get,
  Patch,
  Put,
  Post,
  Delete,
  Body,
  UseGuards,
  Param,
  ParseEnumPipe,
  UseInterceptors,
  UploadedFile,
  BadRequestException,
  HttpCode,
  HttpStatus,
  Query,
  Logger,
} from "@nestjs/common";
import { GameTitle } from "@nexus/database";
import { FileInterceptor } from "@nestjs/platform-express";
import { Throttle } from "@nestjs/throttler";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { UserService } from "./user.service";
import { UserSettingsService } from "./user-settings.service";
import { StreamerService } from "../streamer/streamer.service";
import {
  UpdateSettingsDto,
  UpdateProfileDto,
  UpsertStreamerProfileDto,
  UpdateStreamerGamesDto,
  UpsertStreamerLinkDto,
  SubmitAppealDto,
} from "./dto";
import { UploadService } from "../upload/upload.service";
import { StreamerPlatform } from "@nexus/database";

@Controller("users")
@UseGuards(JwtAuthGuard)
export class UserController {
  constructor(
    private readonly userService: UserService,
    private readonly userSettingsService: UserSettingsService,
    private readonly uploadService: UploadService,
    private readonly streamerService: StreamerService,
  ) {}

  private readonly logger = new Logger(UserController.name);

  // ========================================
  // 정적 경로 먼저 (동적 :id 경로보다 앞에)
  // ========================================

  @Get("me")
  @Throttle({ default: { limit: 30, ttl: 60000 } }) // 분당 30회
  async getMyProfile(
    @CurrentUser("sub") userId: string,
    @CurrentUser("role") role: string,
  ) {
    return this.userService.getProfile(userId, userId, role);
  }

  @Get("stats")
  @Throttle({ default: { limit: 30, ttl: 60000 } }) // 분당 30회
  async getMyStats(@CurrentUser("sub") userId: string) {
    return this.userService.getUserStats(userId, userId);
  }

  @Get("settings")
  @Throttle({ default: { limit: 30, ttl: 60000 } }) // 분당 30회
  async getSettings(@CurrentUser("sub") userId: string) {
    return this.userSettingsService.getSettings(userId);
  }

  @Patch("me")
  async updateProfile(
    @CurrentUser("sub") userId: string,
    @Body() data: UpdateProfileDto,
  ) {
    return this.userService.updateProfile(userId, data);
  }

  @Patch("settings")
  async updateSettings(
    @CurrentUser("sub") userId: string,
    @Body() data: UpdateSettingsDto,
  ) {
    return this.userSettingsService.updateSettings(userId, data);
  }

  @Get("me/streamer-profiles")
  async getMyStreamerProfiles(@CurrentUser("sub") userId: string) {
    return this.userService.getStreamerProfiles(userId);
  }

  @Put("me/streamer-profile")
  async upsertMyStreamerProfile(
    @CurrentUser("sub") userId: string,
    @Body() data: UpsertStreamerProfileDto,
  ) {
    const profile = await this.userService.upsertStreamerProfile(userId, data);

    // 숲(SOOP)은 등록하면 바로 인증된 것으로 처리한다(운영자 결정 2026-12-24).
    // 숲은 OAuth 연동이 없어 소개글에 코드를 넣거나 관리자가 하나씩 켜 줘야 했다.
    // 소유 확인 없이 붙는 표시라는 점은 감수한다 — 같은 채널을 다른 계정이 이미
    // 인증했으면 setVerified 가 막고, 그때는 등록만 된 상태(인증 전)로 남긴다.
    if (profile.platform === StreamerPlatform.SOOP && !profile.verifiedAt) {
      try {
        return await this.streamerService.setVerified(profile.id, true);
      } catch (error) {
        this.logger.warn(
          `숲 자동 인증 실패 (${userId}): ${(error as Error).message}`,
        );
      }
    }
    return profile;
  }

  @Patch("me/streamer-profile/:platform/games")
  async updateMyStreamerGames(
    @CurrentUser("sub") userId: string,
    @Param("platform", new ParseEnumPipe(StreamerPlatform))
    platform: StreamerPlatform,
    @Body() data: UpdateStreamerGamesDto,
  ) {
    return this.userService.updateStreamerGames(userId, platform, data.games);
  }

  @Delete("me/streamer-profile/:platform")
  async deleteMyStreamerProfile(
    @CurrentUser("sub") userId: string,
    @Param("platform") platform: StreamerPlatform,
  ) {
    return this.userService.deleteStreamerProfile(userId, platform);
  }

  @Get("me/streamer-links")
  async getMyStreamerLinks(@CurrentUser("sub") userId: string) {
    return this.userService.getStreamerLinks(userId);
  }

  @Post("me/streamer-links")
  async createMyStreamerLink(
    @CurrentUser("sub") userId: string,
    @Body() data: UpsertStreamerLinkDto,
  ) {
    return this.userService.createStreamerLink(userId, data);
  }

  @Patch("me/streamer-links/:linkId")
  async updateMyStreamerLink(
    @CurrentUser("sub") userId: string,
    @Param("linkId") linkId: string,
    @Body() data: UpsertStreamerLinkDto,
  ) {
    return this.userService.updateStreamerLink(userId, linkId, data);
  }

  @Delete("me/streamer-links/:linkId")
  async deleteMyStreamerLink(
    @CurrentUser("sub") userId: string,
    @Param("linkId") linkId: string,
  ) {
    return this.userService.deleteStreamerLink(userId, linkId);
  }

  @Post("me/streamer-links/:linkId/image")
  @UseInterceptors(FileInterceptor("image"))
  async uploadMyStreamerLinkImage(
    @CurrentUser("sub") userId: string,
    @Param("linkId") linkId: string,
    @UploadedFile() file: Express.Multer.File,
  ) {
    if (!file) {
      throw new BadRequestException("파일이 업로드되지 않았습니다.");
    }

    const imageUrl = await this.uploadService.uploadImage(file, {
      directory: "streamer-links",
      maxWidth: 512,
      maxHeight: 512,
      quality: 82,
    });
    return this.userService.updateStreamerLinkImage(userId, linkId, imageUrl);
  }

  /**
   * POST /users/me/avatar/sync-discord
   * 연결된 Discord 계정의 현재 프로필 사진으로 아바타를 강제 동기화한다.
   */
  @Post("me/avatar/sync-discord")
  async syncDiscordAvatar(@CurrentUser("sub") userId: string) {
    return this.userService.syncDiscordAvatar(userId);
  }

  @Post("me/avatar")
  @UseInterceptors(FileInterceptor("avatar"))
  async uploadAvatar(
    @CurrentUser("sub") userId: string,
    @UploadedFile() file: Express.Multer.File,
  ) {
    if (!file) {
      throw new BadRequestException("파일이 업로드되지 않았습니다.");
    }

    const oldAvatarUrl = await this.userService.getAvatarUrl(userId);
    if (oldAvatarUrl && this.uploadService.isManagedUrl(oldAvatarUrl)) {
      await this.uploadService.deleteFile(oldAvatarUrl);
    }

    const avatarUrl = await this.uploadService.uploadImage(file, {
      directory: "avatars",
      maxWidth: 512,
      maxHeight: 512,
      quality: 84,
      fit: "cover",
    });
    await this.userService.updateAvatar(userId, avatarUrl);

    return { avatarUrl };
  }

  @Post("me/profile-banner")
  @UseInterceptors(FileInterceptor("banner"))
  async uploadProfileBanner(
    @CurrentUser("sub") userId: string,
    @UploadedFile() file: Express.Multer.File,
  ) {
    if (!file) {
      throw new BadRequestException("파일이 업로드되지 않았습니다.");
    }

    const oldBannerUrl = await this.userService.getProfileBannerUrl(userId);
    if (oldBannerUrl && this.uploadService.isManagedUrl(oldBannerUrl)) {
      await this.uploadService.deleteFile(oldBannerUrl);
    }

    const profileBannerUrl = await this.uploadService.uploadImage(file, {
      directory: "profile-banners",
      maxWidth: 2000,
      maxHeight: 800,
      quality: 82,
    });
    await this.userService.updateProfileBanner(userId, profileBannerUrl);

    return { profileBannerUrl };
  }

  /**
   * DELETE /users/me
   * 회원 탈퇴: 현재 로그인한 유저의 계정을 삭제한다.
   * - 성공 시 204 No Content 반환
   * - ChatMessage/DirectMessage는 익명으로 보존 (onDelete: SetNull)
   */
  @Delete("me")
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteAccount(@CurrentUser("sub") userId: string): Promise<void> {
    await this.userService.deleteAccount(userId);
  }

  /**
   * POST /users/me/appeals
   * 이의신청 제출: 밴/임시제재 상태인 유저가 이의신청 사유를 제출
   */
  @Post("me/appeals")
  async submitAppeal(
    @CurrentUser("sub") userId: string,
    @Body() body: SubmitAppealDto,
  ) {
    return this.userService.submitAppeal(userId, body.reason);
  }

  /**
   * GET /users/me/appeals/latest
   * 내 가장 최근 이의신청 조회 (설정 페이지 상태 표시용)
   */
  @Get("me/appeals/latest")
  async getMyAppeal(@CurrentUser("sub") userId: string) {
    return this.userService.getMyAppeal(userId);
  }

  // ========================================
  // 동적 경로 (정적 경로 이후)
  // ========================================

  @Get(":id/hover-profile")
  async getHoverProfile(
    @CurrentUser("role") role: string,
    @Param("id") id: string,
    // 보고 있는 화면의 게임. 배그 로비에서 솔로랭크 티어가 뜨면 안 된다.
    @Query("game") game?: string,
  ) {
    return this.userService.getHoverProfile(
      id,
      // 게임을 안 적으면 배그다. 롤을 못 박은 요청만 롤 기록을 본다(롤 화면은 다음 단계에서 지운다)
      game === "LOL" ? GameTitle.LOL : GameTitle.PUBG,
      role,
    );
  }

  /** 프로필 능력치 — 맞라이너 대비 다섯 지표(라인별 점수와 같은 기준) */
  @Get(":id/abilities")
  async getLaneAbilities(
    @CurrentUser("sub") requesterId: string,
    @Param("id") id: string,
  ) {
    return this.userService.getLaneAbilities(id, requesterId);
  }

  @Get(":id/stats")
  async getUserStats(
    @CurrentUser("sub") requesterId: string,
    @Param("id") id: string,
  ) {
    return this.userService.getUserStats(id, requesterId);
  }

  @Get(":id")
  async getProfile(
    @CurrentUser("sub") requesterId: string,
    @CurrentUser("role") role: string,
    @Param("id") id: string,
  ) {
    return this.userService.getProfile(id, requesterId, role);
  }
}
