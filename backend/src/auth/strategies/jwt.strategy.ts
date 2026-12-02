import { Injectable, Optional, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { User } from '../../users/entities/user.entity';
import { RedisService } from '../../redis/redis.service';

export interface JwtPayload {
  sub: string;
  email: string;
  role: string;
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(
    private readonly configService: ConfigService,
    @InjectRepository(User)
    private readonly usersRepository: Repository<User>,
    @Optional() private readonly redisService?: RedisService,
  ) {
    const accessSecret = configService.get<string>('JWT_ACCESS_SECRET');
    if (!accessSecret) {
      throw new Error('FATAL: JWT_ACCESS_SECRET is not set in environment. Server cannot start safely.');
    }
    super({
      // Enforce Authorization: Bearer tokens only — eliminates cross-site cookie CSRF
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: accessSecret,
    });
  }

  async validate(payload: JwtPayload): Promise<Partial<User>> {
    const cacheKey = `user:auth:${payload.sub}`;
    const cached = await this.redisService?.getJson<Partial<User>>(cacheKey);
    if (cached) {
      if (!cached.is_active) {
        throw new UnauthorizedException('User session is invalid or user is deactivated.');
      }
      return cached;
    }

    const user = await this.usersRepository.findOne({
      where: { id: payload.sub },
    });

    if (!user || !user.is_active) {
      throw new UnauthorizedException('User session is invalid or user is deactivated.');
    }

    const { password_hash: _pw, ...safeUser } = user;
    await this.redisService?.setJson(cacheKey, safeUser, 60);
    return safeUser;
  }
}

