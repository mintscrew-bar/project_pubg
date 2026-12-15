import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { PassportStrategy } from "@nestjs/passport";
import { Request } from "express";
import { ExtractJwt, Strategy } from "passport-jwt";
import { AuthService, TokenPayload } from "../auth.service";

@Injectable()
export class JwtRefreshStrategy extends PassportStrategy(
  Strategy,
  "jwt-refresh",
) {
  constructor(configService: ConfigService, authService: AuthService) {
    const extractor = (req: Request) => {
      try {
        return authService.readRefreshTokenCookie(req?.cookies?.refresh_token);
      } catch (_e) {
        return null;
      }
    };

    const secret = configService.get("JWT_REFRESH_SECRET");
    if (!secret) {
      console.warn("JWT_REFRESH_SECRET is not set in config");
    }

    super({
      jwtFromRequest: ExtractJwt.fromExtractors([extractor]),
      secretOrKey: secret,
      // 토큰에 박힌 exp 는 보지 않는다. 로그인 유지 기간의 기준은 세션 행(expiresAt)
      // 하나이고, 들어올 때마다 늘어난다(AuthService.refreshTokens). 토큰의 exp 는
      // 발급 때 굳어 늘릴 수 없어서, 이걸 보면 "로그인한 날부터 7일" 로 되돌아간다.
      // 서명 검사는 그대로다 — 서명이 맞고 살아 있는 세션 행이 있어야 통과한다.
      // 로그아웃·강제 로그아웃은 세션 행을 지우므로 그 즉시 막힌다.
      ignoreExpiration: true,
      passReqToCallback: true,
    });
  }

  async validate(req: Request, payload: TokenPayload) {
    return payload;
  }
}
