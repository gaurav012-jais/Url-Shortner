import { Injectable } from '@nestjs/common';
import { ThrottlerStorage } from '@nestjs/throttler';
import { RedisService } from './redis.service';

@Injectable()
export class RedisThrottlerStorage implements ThrottlerStorage {
  constructor(private readonly redisService: RedisService) {}

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): Promise<{
    totalHits: number;
    timeToExpire: number;
    isBlocked: boolean;
    timeToBlockExpire: number;
  }> {
    const namespacedKey = `throttle:${throttlerName}:${key}`;
    const blockKey = `throttle:block:${throttlerName}:${key}`;

    const blocked = await this.redisService.getJson<{ until: number }>(blockKey);
    if (blocked && blocked.until > Date.now()) {
      return {
        totalHits: limit + 1,
        timeToExpire: Math.ceil((blocked.until - Date.now()) / 1000),
        isBlocked: true,
        timeToBlockExpire: Math.ceil((blocked.until - Date.now()) / 1000),
      };
    }

    const { totalHits, timeToExpireMs } = await this.redisService.incrementWindow(
      namespacedKey,
      ttl,
    );

    const isBlocked = totalHits > limit && blockDuration > 0;
    if (isBlocked) {
      await this.redisService.setJson(
        blockKey,
        { until: Date.now() + blockDuration },
        Math.ceil(blockDuration / 1000),
      );
    }

    return {
      totalHits,
      timeToExpire: Math.ceil(timeToExpireMs / 1000),
      isBlocked,
      timeToBlockExpire: isBlocked ? Math.ceil(blockDuration / 1000) : 0,
    };
  }
}
