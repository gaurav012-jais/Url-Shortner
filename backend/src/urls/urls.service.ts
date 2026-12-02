import {
  Injectable,
  NotFoundException,
  ConflictException,
  GoneException,
  BadRequestException,
  ForbiddenException,
  Logger,
  Optional,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, IsNull, Not } from 'typeorm';
import { ConfigService } from '@nestjs/config';
import { customAlphabet } from 'nanoid';
import * as QRCode from 'qrcode';
import * as bcrypt from 'bcrypt';
import { Url } from './entities/url.entity';
import { User } from '../users/entities/user.entity';
import { CreateUrlDto } from './dto/create-url.dto';
import { UpdateUrlDto } from './dto/update-url.dto';
import { BulkCreateUrlDto } from './dto/bulk-create-url.dto';
import { UrlResponseDto } from './dto/url-response.dto';
import { fetchUrlMetadata, isBlockedHostname } from './utils/metadata-fetcher.util';
import { UrlSafetyService } from './utils/url-safety.service';
import { verifySignedGuestId } from '../auth/utils/guest-session.util';
import { isPaidPlanActive, getEffectivePlan } from '../users/utils/plan.util';
import { RedisService } from '../redis/redis.service';

// 62 alphanumeric characters (Base62)
const BASE62_ALPHABET =
  '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
const generateBase62 = customAlphabet(BASE62_ALPHABET, 7);

import { SystemSetting } from '../admin/entities/system-setting.entity';

const RESERVED_SLUGS = new Set([
  'api',
  'admin',
  'login',
  'register',
  'auth',
  'dashboard',
  'preview',
  'health',
  'settings',
  'profile',
  'subscription',
  'urls',
  'users',
  'redirect',
  'help',
  'about',
  'terms',
  'privacy',
  'static',
  'public',
  'assets',
  'favicon.ico',
  'robots.txt',
  'sitemap.xml',
]);

@Injectable()
export class UrlsService implements OnModuleInit, OnModuleDestroy {
  private readonly baseUrl: string;
  private readonly logger = new Logger(UrlsService.name);
  private cleanupTimer: NodeJS.Timeout | null = null;

  constructor(
    @InjectRepository(Url)
    private readonly urlsRepository: Repository<Url>,
    @InjectRepository(SystemSetting)
    private readonly settingsRepo: Repository<SystemSetting>,
    @InjectRepository(User)
    private readonly usersRepo: Repository<User>,
    private readonly configService: ConfigService,
    @Optional() private readonly urlSafetyService?: UrlSafetyService,
    @Optional() private readonly redisService?: RedisService,
  ) {
    this.baseUrl =
      this.configService.get<string>('BASE_URL') || 'http://localhost:5000';
  }

  async onModuleInit() {
    // Run cleanup on server startup after a small delay
    setTimeout(() => this.cleanupOldGuestLinks(), 5000);

    // Schedule cleanup to run every 6 hours
    this.cleanupTimer = setInterval(() => {
      this.cleanupOldGuestLinks();
    }, 6 * 60 * 60 * 1000);
  }

  onModuleDestroy() {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
    }
  }

  async cleanupOldGuestLinks(): Promise<number> {
    try {
      // Retention policy: Clean up guest links that expired more than 7 days ago
      const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
      const result = await this.urlsRepository
        .createQueryBuilder()
        .delete()
        .from(Url)
        .where('user_id IS NULL AND expires_at < :sevenDaysAgo', { sevenDaysAgo })
        .execute();

      if (result.affected && result.affected > 0) {
        this.logger.log(`🧹 Auto-cleanup: Removed ${result.affected} expired guest URLs older than 7 days.`);
      }
      return result.affected || 0;
    } catch (err: any) {
      this.logger.error('Failed to run guest URL cleanup:', err?.message);
      return 0;
    }
  }

  async create(
    createUrlDto: CreateUrlDto,
    userId?: string,
    guestId?: string,
  ): Promise<UrlResponseDto> {
    const {
      original_url,
      custom_alias,
      title,
      expires_at,
      max_clicks,
      domain,
      tags,
      password,
      fetch_metadata,
    } = createUrlDto;

    const verifiedGuestId = userId ? null : verifySignedGuestId(guestId, this.configService);

    let shortCode: string;
    let isCustom = false;

    // Load current system settings to enforce tier policies
    const settingsRows = await this.settingsRepo.find({
      order: { updated_at: 'DESC' },
      take: 1,
    });
    const settings = settingsRows[0] || null;

    if (settings?.maintenance_mode) {
      throw new BadRequestException(
        'Platform is in maintenance mode. Link creation is temporarily suspended.',
      );
    }

    await this.assertValidDestination(original_url);

    if (userId && expires_at) {
      const parsedExpiry = new Date(expires_at);
      if (Number.isNaN(parsedExpiry.getTime()) || parsedExpiry <= new Date()) {
        throw new BadRequestException('Expiration date must be a valid future timestamp.');
      }
    }

    const creatorUser = userId
      ? await this.usersRepo.findOne({ where: { id: userId } })
      : null;

    if (!userId && custom_alias && settings && !settings.allow_custom_alias_free) {
      throw new BadRequestException(
        'Custom vanity aliases require a registered account. Please sign in to choose custom aliases.',
      );
    }

    if (!userId && password && settings && !settings.allow_guest_passwords) {
      throw new BadRequestException(
        'Passcode protection requires a registered account. Please sign in or register to protect links with a passcode.',
      );
    }

    if (userId && password) {
      if (!isPaidPlanActive(creatorUser)) {
        const passwordLinksCount = await this.urlsRepository.count({
          where: { user_id: userId, password_hash: Not(IsNull()) },
        });
        const maxPasswordLinks = settings?.free_user_max_password_links ?? 5;
        if (passwordLinksCount >= maxPasswordLinks) {
          throw new BadRequestException(
            `Free Starter plan allows up to ${maxPasswordLinks} password-protected links. You currently have ${passwordLinksCount}. Upgrade to Pro for unlimited passcode locks.`,
          );
        }
      }
    }

    // Restrict custom branded domains to active Pro/Enterprise/Admin
    const defaultHost = (() => {
      try {
        return new URL(this.baseUrl).host.toLowerCase();
      } catch {
        return 'localhost:5000';
      }
    })();
    const cleanDomain = domain ? domain.trim().toLowerCase().replace(/^https?:\/\//i, '').replace(/\/+$/, '') : null;
    const isCustomBrandedDomain = !!(
      cleanDomain &&
      cleanDomain !== defaultHost &&
      cleanDomain !== 'localhost:5000' &&
      cleanDomain !== 'localhost' &&
      cleanDomain !== 'zelnk.onrender.com' &&
      cleanDomain !== 'zelnk-backend.onrender.com'
    );

    if (isCustomBrandedDomain) {
      if (!userId || !isPaidPlanActive(creatorUser)) {
        throw new ForbiddenException('Custom branded domains require an active Pro or Enterprise subscription.');
      }
    }

    if (custom_alias) {
      const normalizedAlias = custom_alias.trim();

      if (RESERVED_SLUGS.has(normalizedAlias.toLowerCase())) {
        throw new BadRequestException(
          `The alias "${normalizedAlias}" is a reserved system keyword. Please choose another.`,
        );
      }

      const existing = await this.urlsRepository.findOne({
        where: { short_code: normalizedAlias },
      });

      if (existing) {
        throw new ConflictException(
          `The custom alias "${normalizedAlias}" is already taken. Please choose another.`,
        );
      }

      shortCode = normalizedAlias;
      isCustom = true;
    } else {
      // Generate unique Base62 short code with collision handling
      let attempts = 0;
      const maxAttempts = 10;
      let generatedCode = '';

      while (attempts < maxAttempts) {
        generatedCode = generateBase62();
        if (RESERVED_SLUGS.has(generatedCode.toLowerCase())) {
          attempts++;
          continue;
        }

        const existing = await this.urlsRepository.findOne({
          where: { short_code: generatedCode },
        });

        if (!existing) {
          break;
        }
        attempts++;
      }

      if (attempts >= maxAttempts) {
        throw new ConflictException(
          'Failed to generate unique short code. Please try again.',
        );
      }

      shortCode = generatedCode;
    }

    // Non-blocking background metadata fetch so POST /api/urls never stalls on slow external sites
    let finalTitle = title ? title.trim() : null;
    const finalFavicon: string | null = null;

    // Expiration Logic:
    // Guest users (no userId): controlled by system settings (default: 15 minutes)
    // Authenticated users: permanent by default (expires_at is null), or user-defined custom expires_at
    const guestMinutes = settings?.guest_expiration_minutes || 15;
    let finalExpiresAt: Date | null = null;
    if (!userId) {
      finalExpiresAt = new Date(Date.now() + guestMinutes * 60 * 1000);
    } else {
      finalExpiresAt = expires_at ? new Date(expires_at) : null;
    }

    // Optional password protection hash
    let passwordHash: string | null = null;
    if (password && password.trim().length > 0) {
      passwordHash = await bcrypt.hash(password.trim(), 10);
    }

    const url = this.urlsRepository.create({
      original_url,
      short_code: shortCode,
      domain: isCustomBrandedDomain ? cleanDomain : null,
      tags: tags && tags.length ? tags : null,
      user_id: userId || null,
      guest_id: verifiedGuestId,
      is_custom_alias: isCustom,
      title: finalTitle,
      favicon: finalFavicon,
      is_active: true,
      max_clicks: max_clicks || null,
      expires_at: finalExpiresAt,
      clicks_count: 0,
      password_hash: passwordHash,
      failed_password_attempts: 0,
    });

    try {
      const savedUrl = await this.urlsRepository.save(url);
      if (fetch_metadata !== false) {
        this.populateMetadataAsync(savedUrl.id, original_url, !finalTitle).catch(() => {});
      }
      return this.toResponseDto(savedUrl, true);
    } catch (err: any) {
      if (err?.code === '23505') {
        throw new ConflictException(
          `The short code "${shortCode}" is already taken. Please try another.`,
        );
      }
      throw err;
    }
  }

  private async populateMetadataAsync(
    urlId: string,
    targetUrl: string,
    updateTitle: boolean,
  ): Promise<void> {
    try {
      const metadata = await fetchUrlMetadata(targetUrl);
      const patch: Partial<Url> = {};
      if (updateTitle && metadata.title) patch.title = metadata.title;
      if (metadata.favicon) patch.favicon = metadata.favicon;
      if (Object.keys(patch).length > 0) {
        await this.urlsRepository.update({ id: urlId }, patch);
      }
    } catch {
      // Non-fatal background metadata scrape failure
    }
  }

  async createBulk(
    bulkDto: BulkCreateUrlDto,
    userId?: string,
    guestId?: string,
  ): Promise<{
    created: UrlResponseDto[];
    failed: { original_url: string; reason: string }[];
    total: number;
    success_count: number;
    failure_count: number;
  }> {
    // Enforce active subscription plan limits for bulk operations
    let maxAllowed = 10; // Default limit for Guest and Free Starter
    if (userId) {
      const user = await this.usersRepo.findOne({ where: { id: userId } });
      const effectivePlan = getEffectivePlan(user);
      if (effectivePlan === 'enterprise') {
        maxAllowed = 500;
      } else if (effectivePlan === 'pro') {
        maxAllowed = 100;
      }
    }

    if (bulkDto.urls.length > maxAllowed) {
      throw new BadRequestException(
        `Your current plan allows bulk shortening of up to ${maxAllowed} URLs at a time. Upgrade your plan to shorten larger batches.`,
      );
    }

    const created: UrlResponseDto[] = [];
    const failed: { original_url: string; reason: string }[] = [];

    // Process in bounded chunks to avoid long sequential blocking
    const CHUNK_SIZE = 5;
    for (let i = 0; i < bulkDto.urls.length; i += CHUNK_SIZE) {
      const chunk = bulkDto.urls.slice(i, i + CHUNK_SIZE);
      const results = await Promise.allSettled(
        chunk.map((item) => this.create(item, userId, guestId)),
      );
      results.forEach((res, idx) => {
        const item = chunk[idx];
        if (res.status === 'fulfilled') {
          created.push(res.value);
        } else {
          failed.push({
            original_url: item.original_url,
            reason: res.reason?.message || 'Failed to shorten URL',
          });
        }
      });
    }

    return {
      created,
      failed,
      total: bulkDto.urls.length,
      success_count: created.length,
      failure_count: failed.length,
    };
  }

  async findByCode(shortCode: string, increment = true): Promise<Url> {
    const cacheKey = `url:code:${shortCode}`;
    let url: Url | null = null;

    if (!increment && this.redisService) {
      const cached = await this.redisService.getJson<Url>(cacheKey);
      if (cached) {
        url = {
          ...cached,
          expires_at: cached.expires_at ? new Date(cached.expires_at) : null,
          user: cached.user
            ? ({
                ...cached.user,
                plan_expires_at: cached.user.plan_expires_at
                  ? new Date(cached.user.plan_expires_at)
                  : null,
              } as User)
            : null,
        } as Url;
      }
    }

    if (!url) {
      url = await this.urlsRepository.findOne({
        where: { short_code: shortCode },
        relations: ['user'],
      });

      // Cache unlimited, non-password/password metadata for 60s when read-only redirect lookup
      if (url && !increment && this.redisService && url.max_clicks === null) {
        const safeCached = {
          ...url,
          user: url.user
            ? {
                id: url.user.id,
                role: url.user.role,
                plan: url.user.plan,
                plan_expires_at: url.user.plan_expires_at,
              }
            : null,
        };
        await this.redisService.setJson(cacheKey, safeCached, 60);
      }
    }

    if (!url) {
      throw new NotFoundException(
        `Short URL with code "${shortCode}" does not exist.`,
      );
    }

    if (!url.is_active) {
      throw new GoneException('This short URL has been disabled by the owner.');
    }

    if (url.expires_at && new Date() > url.expires_at) {
      throw new GoneException(
        url.user_id
          ? 'This short URL has expired.'
          : 'This short link was created in Guest Mode and expired after 15 minutes. Please sign in to create permanent links.',
      );
    }

    if (url.max_clicks !== null && url.clicks_count >= url.max_clicks) {
      throw new GoneException(
        'This short URL has reached its maximum allowed click limit.',
      );
    }

    if (increment) {
      // Increment click count atomically
      await this.urlsRepository.increment({ id: url.id }, 'clicks_count', 1);
      url.clicks_count += 1;
    }

    return url;
  }

  async incrementClicks(urlId: string): Promise<void> {
    await this.urlsRepository.increment({ id: urlId }, 'clicks_count', 1);
  }

  /**
   * Atomically increments clicks_count ONLY if the URL is still active,
   * unexpired, and below both its per-URL max_clicks and global free-tier limit.
   * Prevents concurrent request race conditions on click quotas.
   */
  async consumeClick(urlId: string, freeTierLimit: number | null = null): Promise<boolean> {
    const qb = this.urlsRepository
      .createQueryBuilder()
      .update(Url)
      .set({ clicks_count: () => '"clicks_count" + 1' })
      .where('id = :id', { id: urlId })
      .andWhere('is_active = true')
      .andWhere('(expires_at IS NULL OR expires_at > :now)', { now: new Date() })
      .andWhere('(max_clicks IS NULL OR clicks_count < max_clicks)');

    if (freeTierLimit !== null && freeTierLimit > 0) {
      qb.andWhere('clicks_count < :freeTierLimit', { freeTierLimit });
    }

    const result = await qb.execute();
    return (result.affected || 0) > 0;
  }

  async getPreview(shortCode: string): Promise<UrlResponseDto> {
    const url = await this.urlsRepository.findOne({
      where: { short_code: shortCode },
    });

    if (!url) {
      throw new NotFoundException(
        `Short URL with code "${shortCode}" does not exist.`,
      );
    }

    const dto = await this.toResponseDto(url, false);

    // Security Guard: Never expose destination URL or metadata on password-protected links
    if (url.password_hash) {
      return {
        ...dto,
        original_url: '',
        title: null,
        favicon: null,
        tags: [],
      };
    }

    return dto;
  }

  async findAll(
    page = 1,
    limit = 20,
    userId?: string,
    userRole?: string,
    guestId?: string,
  ): Promise<{ data: UrlResponseDto[]; total: number; page: number; limit: number }> {
    const verifiedGuestId = verifySignedGuestId(guestId, this.configService);
    const where: any = {};
    if (userRole === 'admin') {
      // Admin sees all links
    } else if (userId) {
      where.user_id = userId;
    } else if (verifiedGuestId) {
      where.user_id = IsNull();
      where.guest_id = verifiedGuestId;
    } else {
      // No user and no valid signed guest session token: return empty for privacy
      where.id = '00000000-0000-0000-0000-000000000000';
    }

    const [urls, total] = await this.urlsRepository.findAndCount({
      where,
      order: { created_at: 'DESC' },
      skip: (page - 1) * limit,
      take: limit,
    });

    const data = await Promise.all(
      urls.map((url) => this.toResponseDto(url, false)),
    );

    return { data, total, page, limit };
  }

  async findOne(
    id: string,
    userId?: string,
    userRole?: string,
    guestId?: string,
  ): Promise<UrlResponseDto> {
    const verifiedGuestId = verifySignedGuestId(guestId, this.configService);
    const url = await this.urlsRepository.findOne({ where: { id } });
    if (!url) {
      throw new NotFoundException(`URL with ID "${id}" not found.`);
    }

    if (userRole !== 'admin') {
      const isOwner = url.user_id
        ? url.user_id === userId
        : Boolean(url.guest_id && verifiedGuestId && url.guest_id === verifiedGuestId);
      if (!isOwner) {
        throw new ForbiddenException('You do not have permission to access this URL.');
      }
    }

    return this.toResponseDto(url, false);
  }

  private async assertValidDestination(originalUrl: string): Promise<void> {
    try {
      const parsedOriginal = new URL(originalUrl);
      const originalHost = parsedOriginal.host.toLowerCase();
      const originalHostname = parsedOriginal.hostname.toLowerCase();
      let baseHost = 'localhost:5000';
      try {
        baseHost = new URL(this.baseUrl).host.toLowerCase();
      } catch {}

      const blockedSelfHosts = [
        baseHost,
        'localhost:5000',
        'localhost:3000',
        'localhost:5173',
        '127.0.0.1:5000',
        '127.0.0.1:3000',
        '127.0.0.1:5173',
        'zelnk.onrender.com',
        'zelnk-backend.onrender.com',
      ];

      if (blockedSelfHosts.includes(originalHost)) {
        throw new BadRequestException(
          'Cannot shorten URLs that point back to this URL shortener (redirect loop protection).',
        );
      }

      if (isBlockedHostname(originalHostname)) {
        throw new BadRequestException(
          'Cannot shorten URLs pointing to private, loopback, or internal network addresses.',
        );
      }
    } catch (err: any) {
      if (err instanceof BadRequestException) throw err;
    }

    if (this.urlSafetyService) {
      await this.urlSafetyService.assertSafeDestination(originalUrl);
    }
  }

  async update(
    id: string,
    updateDto: UpdateUrlDto,
    userId?: string,
    userRole?: string,
    guestId?: string,
  ): Promise<UrlResponseDto> {
    const verifiedGuestId = verifySignedGuestId(guestId, this.configService);
    const url = await this.urlsRepository.findOne({ where: { id } });
    if (!url) {
      throw new NotFoundException(`URL with ID "${id}" not found.`);
    }

    if (userRole !== 'admin') {
      const isOwner = url.user_id
        ? url.user_id === userId
        : Boolean(url.guest_id && verifiedGuestId && url.guest_id === verifiedGuestId);
      if (!isOwner) {
        throw new ForbiddenException('You do not have permission to edit this URL.');
      }
    }

    if (updateDto.original_url !== undefined) {
      await this.assertValidDestination(updateDto.original_url);
      url.original_url = updateDto.original_url;
    }

    if (updateDto.title !== undefined) {
      url.title = updateDto.title ? updateDto.title.trim() : null;
    }

    if (updateDto.tags !== undefined) {
      url.tags = updateDto.tags.length > 0 ? updateDto.tags : null;
    }

    if (updateDto.expires_at !== undefined) {
      if (updateDto.expires_at === null) {
        if (!url.user_id && userRole !== 'admin') {
          throw new ForbiddenException('Guest links cannot be made permanent without signing in.');
        }
        url.expires_at = null;
      } else {
        const parsed = new Date(updateDto.expires_at);
        if (Number.isNaN(parsed.getTime()) || parsed <= new Date()) {
          throw new BadRequestException('Expiration date must be a valid future timestamp.');
        }
        url.expires_at = parsed;
      }
    }

    if (updateDto.max_clicks !== undefined) {
      url.max_clicks = updateDto.max_clicks;
    }

    if (updateDto.remove_password) {
      url.password_hash = null;
      url.failed_password_attempts = 0;
    } else if (updateDto.password && updateDto.password.trim().length > 0) {
      url.password_hash = await bcrypt.hash(updateDto.password.trim(), 10);
      url.failed_password_attempts = 0;
    }

    const saved = await this.urlsRepository.save(url);
    await this.redisService?.del(`url:code:${url.short_code}`);
    return this.toResponseDto(saved, false);
  }

  async toggleActive(
    id: string,
    userId?: string,
    userRole?: string,
    guestId?: string,
  ): Promise<UrlResponseDto> {
    const verifiedGuestId = verifySignedGuestId(guestId, this.configService);
    const url = await this.urlsRepository.findOne({ where: { id } });
    if (!url) {
      throw new NotFoundException(`URL with ID "${id}" not found.`);
    }

    if (userRole !== 'admin') {
      const isOwner = url.user_id
        ? url.user_id === userId
        : Boolean(url.guest_id && verifiedGuestId && url.guest_id === verifiedGuestId);
      if (!isOwner) {
        throw new ForbiddenException('You do not have permission to modify this URL.');
      }
    }

    url.is_active = !url.is_active;
    if (url.is_active) {
      url.failed_password_attempts = 0;
    }
    const updated = await this.urlsRepository.save(url);
    await this.redisService?.del(`url:code:${url.short_code}`);
    return this.toResponseDto(updated, false);
  }

  async recordFailedPasswordAttempt(urlId: string): Promise<{
    failedAttempts: number;
    isBlocked: boolean;
    remainingAttempts: number;
  }> {
    const url = await this.urlsRepository.findOne({ where: { id: urlId } });
    if (!url) {
      return { failedAttempts: 0, isBlocked: false, remainingAttempts: 10 };
    }

    const newAttempts = (url.failed_password_attempts || 0) + 1;

    // Do NOT disable the URL globally (prevents DoS attacks by anonymous strangers on other users' links).
    // IP-level brute-force throttling is enforced in RedirectsController.
    await this.urlsRepository.update(
      { id: urlId },
      {
        failed_password_attempts: newAttempts,
      },
    );

    return {
      failedAttempts: newAttempts,
      isBlocked: false,
      remainingAttempts: Math.max(0, 10 - (newAttempts % 10)),
    };
  }

  async resetFailedPasswordAttempts(urlId: string): Promise<void> {
    await this.urlsRepository.update(
      { id: urlId },
      { failed_password_attempts: 0 },
    );
  }

  async remove(
    id: string,
    userId?: string,
    userRole?: string,
    guestId?: string,
  ): Promise<{ success: boolean; message: string }> {
    const verifiedGuestId = verifySignedGuestId(guestId, this.configService);
    const url = await this.urlsRepository.findOne({ where: { id } });
    if (!url) {
      throw new NotFoundException(`URL with ID "${id}" not found.`);
    }

    if (userRole !== 'admin') {
      const isOwner = url.user_id
        ? url.user_id === userId
        : Boolean(url.guest_id && verifiedGuestId && url.guest_id === verifiedGuestId);
      if (!isOwner) {
        throw new ForbiddenException('You do not have permission to delete this URL.');
      }
    }

    const result = await this.urlsRepository.delete(id);
    if (result.affected === 0) {
      throw new NotFoundException(`URL with ID "${id}" not found.`);
    }
    await this.redisService?.del(`url:code:${url.short_code}`);
    return { success: true, message: 'URL deleted successfully.' };
  }

  async claimGuestUrls(
    guestId: string,
    userId: string,
  ): Promise<{ claimed: number }> {
    const verifiedGuestId = verifySignedGuestId(guestId, this.configService);
    if (!verifiedGuestId || !userId) return { claimed: 0 };

    // When a guest registers or logs in, claim the verified guest links AND upgrade them to permanent
    const result = await this.urlsRepository
      .createQueryBuilder()
      .update(Url)
      .set({ user_id: userId, guest_id: null, expires_at: null })
      .where('guest_id = :guestId AND user_id IS NULL', { guestId: verifiedGuestId })
      .execute();

    if (result.affected && result.affected > 0) {
      this.logger.log(`Transferred and converted ${result.affected} guest links to permanent user links for "${userId}"`);
    }

    return { claimed: result.affected || 0 };
  }

  async generateQrCode(shortUrl: string): Promise<string> {
    try {
      return await QRCode.toDataURL(shortUrl, {
        errorCorrectionLevel: 'M',
        margin: 2,
        width: 300,
        color: {
          dark: '#000000',
          light: '#ffffff',
        },
      });
    } catch {
      return '';
    }
  }

  private async toResponseDto(
    url: Url,
    includeQr = false,
  ): Promise<UrlResponseDto> {
    let baseUrlToUse = this.baseUrl;
    if (url.domain) {
      const cleanDomain = url.domain.trim().replace(/[\r\n\t]/g, '');
      try {
        const parsed = cleanDomain.startsWith('http://') || cleanDomain.startsWith('https://')
          ? new URL(cleanDomain)
          : new URL(`https://${cleanDomain}`);
        if (['http:', 'https:'].includes(parsed.protocol)) {
          baseUrlToUse = `${parsed.protocol}//${parsed.host}`;
        }
      } catch {
        baseUrlToUse = this.baseUrl;
      }
    }
    const short_url = `${baseUrlToUse}/${url.short_code}`;
    const is_expired =
      (url.expires_at !== null && new Date() > url.expires_at) ||
      (url.max_clicks !== null && url.clicks_count >= url.max_clicks);

    let qr_code: string | undefined;
    if (includeQr) {
      qr_code = await this.generateQrCode(short_url);
    }

    return {
      id: url.id,
      original_url: url.original_url,
      short_code: url.short_code,
      domain: url.domain,
      tags: url.tags || [],
      short_url,
      title: url.title,
      favicon: url.favicon,
      is_custom_alias: url.is_custom_alias,
      is_active: url.is_active,
      clicks_count: url.clicks_count,
      max_clicks: url.max_clicks,
      expires_at: url.expires_at,
      is_expired,
      has_password: Boolean(url.password_hash),
      failed_password_attempts: url.failed_password_attempts || 0,
      qr_code,
      created_at: url.created_at,
      updated_at: url.updated_at,
    };
  }
}

