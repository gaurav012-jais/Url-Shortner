import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

interface MemoryEntry {
  value: string;
  expiresAt: number;
}

interface MemoryCounter {
  count: number;
  expiresAt: number;
}

@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  private client: Redis | null = null;
  private connected = false;
  private readonly configured: boolean;
  private readonly memoryCache = new Map<string, MemoryEntry>();
  private readonly memoryCounters = new Map<string, MemoryCounter>();

  constructor(private readonly configService: ConfigService) {
    const redisUrl = this.configService.get<string>('REDIS_URL');
    const redisHost = this.configService.get<string>('REDIS_HOST');
    this.configured = Boolean(
      (redisUrl && redisUrl.trim()) || (redisHost && redisHost.trim()),
    );
  }

  async onModuleInit() {
    if (!this.configured) {
      this.logger.log('Redis not configured — running with in-memory cache/throttler fallback.');
      return;
    }

    const redisUrl = this.configService.get<string>('REDIS_URL')?.trim();
    const host = this.configService.get<string>('REDIS_HOST', 'localhost').trim();
    const port = parseInt(this.configService.get<string>('REDIS_PORT', '6385'), 10);
    const password = this.configService.get<string>('REDIS_PASSWORD')?.trim() || undefined;

    const options = {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      retryStrategy: (times: number) => Math.min(times * 500, 5000),
    };

    this.client = redisUrl
      ? new Redis(redisUrl, options)
      : new Redis({ host, port, password, ...options });

    this.client.on('ready', () => {
      this.connected = true;
      this.logger.log('Redis cache & rate-limit store connected.');
    });

    this.client.on('close', () => {
      this.connected = false;
    });

    this.client.on('error', (err) => {
      this.connected = false;
      this.logger.warn(`Redis connection warning (falling back to memory): ${err.message}`);
    });

    try {
      await this.client.connect();
    } catch {
      this.connected = false;
    }
  }

  async onModuleDestroy() {
    if (this.client) {
      try {
        await this.client.quit();
      } catch {
        this.client.disconnect();
      }
    }
  }

  isConfigured(): boolean {
    return this.configured;
  }

  isConnected(): boolean {
    return this.connected && this.client?.status === 'ready';
  }

  async getJson<T>(key: string): Promise<T | null> {
    if (this.isConnected() && this.client) {
      try {
        const raw = await this.client.get(key);
        return raw ? (JSON.parse(raw) as T) : null;
      } catch {
        // Fall through to memory
      }
    }

    const mem = this.memoryCache.get(key);
    if (!mem) return null;
    if (Date.now() > mem.expiresAt) {
      this.memoryCache.delete(key);
      return null;
    }
    try {
      return JSON.parse(mem.value) as T;
    } catch {
      return null;
    }
  }

  async setJson(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    const serialized = JSON.stringify(value);
    if (this.isConnected() && this.client) {
      try {
        await this.client.set(key, serialized, 'EX', Math.max(1, ttlSeconds));
        return;
      } catch {
        // Fall through to memory
      }
    }

    if (this.memoryCache.size > 5000) {
      const now = Date.now();
      for (const [k, v] of this.memoryCache.entries()) {
        if (now > v.expiresAt) this.memoryCache.delete(k);
      }
    }
    this.memoryCache.set(key, {
      value: serialized,
      expiresAt: Date.now() + Math.max(1, ttlSeconds) * 1000,
    });
  }

  async del(key: string): Promise<void> {
    this.memoryCache.delete(key);
    if (this.isConnected() && this.client) {
      try {
        await this.client.del(key);
      } catch {
        // Ignore
      }
    }
  }

  async incrementWindow(
    key: string,
    ttlMs: number,
  ): Promise<{ totalHits: number; timeToExpireMs: number }> {
    const safeTtlMs = Math.max(1000, ttlMs);

    if (this.isConnected() && this.client) {
      try {
        const count = await this.client.incr(key);
        let pttl = await this.client.pttl(key);
        if (count === 1 || pttl < 0) {
          await this.client.pexpire(key, safeTtlMs);
          pttl = safeTtlMs;
        }
        return { totalHits: count, timeToExpireMs: Math.max(1, pttl) };
      } catch {
        // Fall through to memory
      }
    }

    const now = Date.now();
    const existing = this.memoryCounters.get(key);
    if (!existing || now >= existing.expiresAt) {
      this.memoryCounters.set(key, { count: 1, expiresAt: now + safeTtlMs });
      if (this.memoryCounters.size > 10000) {
        for (const [k, v] of this.memoryCounters.entries()) {
          if (now >= v.expiresAt) this.memoryCounters.delete(k);
        }
      }
      return { totalHits: 1, timeToExpireMs: safeTtlMs };
    }

    existing.count += 1;
    return {
      totalHits: existing.count,
      timeToExpireMs: Math.max(1, existing.expiresAt - now),
    };
  }
}
