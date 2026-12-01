import { Injectable, NotFoundException, ForbiddenException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, SelectQueryBuilder } from 'typeorm';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import { Click } from './entities/click.entity';
import { Url } from '../urls/entities/url.entity';
import { verifySignedGuestId } from '../auth/utils/guest-session.util';

type TimeRange = '24h' | '7d' | '30d';

@Injectable()
export class AnalyticsService {
  private readonly baseUrl: string;

  constructor(
    @InjectRepository(Click)
    private readonly clicksRepository: Repository<Click>,
    @InjectRepository(Url)
    private readonly urlsRepository: Repository<Url>,
    private readonly configService: ConfigService,
  ) {
    this.baseUrl = this.configService.get<string>('BASE_URL', 'http://localhost:5000');
  }

  private getIpAnonymizationKey(): Buffer | null {
    const dedicatedSalt = this.configService.get<string>('ANALYTICS_IP_SALT');
    if (dedicatedSalt && dedicatedSalt.trim().length > 0) {
      return crypto.createHash('sha256').update(dedicatedSalt.trim()).digest();
    }

    const accessSecret = this.configService.get<string>('JWT_ACCESS_SECRET');
    if (accessSecret && accessSecret.trim().length > 0) {
      return crypto
        .createHmac('sha256', accessSecret.trim())
        .update('zelnk-analytics-ip-salt-v1')
        .digest();
    }

    if (this.configService.get<string>('NODE_ENV') === 'production') {
      return null;
    }

    return crypto.createHash('sha256').update('zelnk_dev_only_ip_salt').digest();
  }

  private normalizeRange(range?: string): TimeRange {
    const clean = (range || '7d').trim().toLowerCase();
    if (clean === '24h') return '24h';
    if (clean === '30d') return '30d';
    return '7d';
  }

  private buildTimeBuckets(range: TimeRange): {
    since: Date;
    truncUnit: 'hour' | 'day';
    buckets: { key: string; date: string; clicks: number }[];
  } {
    const now = new Date();
    const buckets: { key: string; date: string; clicks: number }[] = [];

    if (range === '24h') {
      const since = new Date(now.getTime() - 23 * 60 * 60 * 1000);
      since.setUTCMinutes(0, 0, 0);
      for (let i = 0; i < 24; i++) {
        const d = new Date(since.getTime() + i * 60 * 60 * 1000);
        const key = d.toISOString().slice(0, 13); // YYYY-MM-DDTHH
        const label = `${String(d.getUTCHours()).padStart(2, '0')}:00`;
        buckets.push({ key, date: label, clicks: 0 });
      }
      return { since, truncUnit: 'hour', buckets };
    }

    const days = range === '30d' ? 30 : 7;
    const since = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - (days - 1)),
    );
    for (let i = 0; i < days; i++) {
      const d = new Date(since.getTime() + i * 24 * 60 * 60 * 1000);
      const key = d.toISOString().slice(0, 10); // YYYY-MM-DD
      const label = d.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        timeZone: 'UTC',
      });
      buckets.push({ key, date: label, clicks: 0 });
    }
    return { since, truncUnit: 'day', buckets };
  }

  private applyOwnerScope(
    qb: SelectQueryBuilder<any>,
    alias: string,
    userId?: string,
    userRole?: string,
    verifiedGuestId?: string | null,
  ) {
    if (userRole === 'admin') {
      return;
    }
    if (userId) {
      qb.andWhere(`${alias}.user_id = :userId`, { userId });
      return;
    }
    if (verifiedGuestId) {
      qb.andWhere(`${alias}.user_id IS NULL AND ${alias}.guest_id = :guestId`, {
        guestId: verifiedGuestId,
      });
      return;
    }
    qb.andWhere('1 = 0');
  }

  async recordClick(
    urlId: string,
    details: {
      ip?: string;
      userAgent?: string;
      referrer?: string;
    },
  ): Promise<void> {
    try {
      const ua = details.userAgent || '';
      const ref = details.referrer || '';
      const ip = details.ip || '';

      // Parse Device Type
      let device_type = 'desktop';
      if (/tablet|ipad|playbook|silk/i.test(ua)) {
        device_type = 'tablet';
      } else if (/mobile|iphone|ipod|android|blackberry|opera mini|iemobile/i.test(ua)) {
        device_type = 'mobile';
      }

      // Parse Browser
      let browser = 'Other';
      if (/edg(?:a|ios)?\//i.test(ua)) {
        browser = 'Edge';
      } else if (/opr\/|opera/i.test(ua)) {
        browser = 'Opera';
      } else if (/chrome|crios/i.test(ua) && !/brave/i.test(ua)) {
        browser = 'Chrome';
      } else if (/safari/i.test(ua) && !/chrome|crios/i.test(ua)) {
        browser = 'Safari';
      } else if (/firefox|fxios/i.test(ua)) {
        browser = 'Firefox';
      }

      // Parse OS
      let os = 'Other';
      if (/windows/i.test(ua)) {
        os = 'Windows';
      } else if (/iphone|ipad|ipod/i.test(ua)) {
        os = 'iOS';
      } else if (/macintosh|mac os x/i.test(ua)) {
        os = 'macOS';
      } else if (/android/i.test(ua)) {
        os = 'Android';
      } else if (/linux/i.test(ua)) {
        os = 'Linux';
      }

      // Parse Referrer
      let referrerClean = 'Direct / Bookmarks';
      if (ref && ref.trim()) {
        try {
          const parsedRef = new URL(ref);
          referrerClean = parsedRef.hostname.replace('www.', '');
        } catch {
          referrerClean = ref.substring(0, 50);
        }
      }

      const ipKey = this.getIpAnonymizationKey();
      const ip_hash =
        ip && ipKey
          ? crypto.createHmac('sha256', ipKey).update(ip).digest('hex').substring(0, 32)
          : null;

      const click = this.clicksRepository.create({
        url_id: urlId,
        ip_hash,
        device_type,
        browser,
        os,
        referrer: referrerClean,
      });

      await this.clicksRepository.save(click);
    } catch {
      // Background click recording should never throw or break redirection
    }
  }

  async getOverview(
    userId?: string,
    userRole?: string,
    range?: string,
    guestId?: string,
  ) {
    const normalizedRange = this.normalizeRange(range);
    const { since, truncUnit, buckets } = this.buildTimeBuckets(normalizedRange);
    const verifiedGuestId = userId ? null : verifySignedGuestId(guestId, this.configService);

    const deviceDistribution = [
      { name: 'Desktop', value: 0 },
      { name: 'Mobile', value: 0 },
      { name: 'Tablet', value: 0 },
    ];

    const browserDistribution = [
      { name: 'Chrome', value: 0 },
      { name: 'Safari', value: 0 },
      { name: 'Firefox', value: 0 },
      { name: 'Edge', value: 0 },
      { name: 'Other', value: 0 },
    ];

    // Data Privacy Guard: Unauthenticated visitors without a valid signed guest session see zeroed stats
    if (!userId && userRole !== 'admin' && !verifiedGuestId) {
      return {
        totalLinks: 0,
        totalClicks: 0,
        activeLinks: 0,
        clickVolumeTrend: buckets.map(({ date, clicks }) => ({ date, clicks })),
        deviceDistribution,
        browserDistribution,
        topLinks: [],
      };
    }

    const now = new Date();
    const summaryQb = this.urlsRepository
      .createQueryBuilder('u')
      .select('COUNT(*)', 'totalLinks')
      .addSelect('COALESCE(SUM(u.clicks_count), 0)', 'totalClicks')
      .addSelect(
        `COALESCE(SUM(CASE WHEN u.is_active = true AND (u.expires_at IS NULL OR u.expires_at > :now) AND (u.max_clicks IS NULL OR u.clicks_count < u.max_clicks) THEN 1 ELSE 0 END), 0)`,
        'activeLinks',
      )
      .setParameter('now', now);
    this.applyOwnerScope(summaryQb, 'u', userId, userRole, verifiedGuestId);

    const topLinksQb = this.urlsRepository
      .createQueryBuilder('u')
      .orderBy('u.clicks_count', 'DESC')
      .take(5);
    this.applyOwnerScope(topLinksQb, 'u', userId, userRole, verifiedGuestId);

    const bucketExpr =
      truncUnit === 'hour'
        ? `TO_CHAR(DATE_TRUNC('hour', click.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24')`
        : `TO_CHAR(DATE_TRUNC('day', click.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD')`;

    const trendQb = this.clicksRepository
      .createQueryBuilder('click')
      .innerJoin('click.url', 'u')
      .select(bucketExpr, 'bucket')
      .addSelect('COUNT(*)', 'count')
      .where('click.created_at >= :since', { since })
      .groupBy('bucket');
    this.applyOwnerScope(trendQb, 'u', userId, userRole, verifiedGuestId);

    const deviceQb = this.clicksRepository
      .createQueryBuilder('click')
      .innerJoin('click.url', 'u')
      .select('LOWER(click.device_type)', 'name')
      .addSelect('COUNT(*)', 'count')
      .where('click.created_at >= :since', { since })
      .groupBy('LOWER(click.device_type)');
    this.applyOwnerScope(deviceQb, 'u', userId, userRole, verifiedGuestId);

    const browserQb = this.clicksRepository
      .createQueryBuilder('click')
      .innerJoin('click.url', 'u')
      .select('LOWER(click.browser)', 'name')
      .addSelect('COUNT(*)', 'count')
      .where('click.created_at >= :since', { since })
      .groupBy('LOWER(click.browser)');
    this.applyOwnerScope(browserQb, 'u', userId, userRole, verifiedGuestId);

    const [summaryRow, topLinks, trendRows, deviceRows, browserRows] = await Promise.all([
      summaryQb.getRawOne(),
      topLinksQb.getMany(),
      trendQb.getRawMany(),
      deviceQb.getRawMany(),
      browserQb.getRawMany(),
    ]);

    const bucketMap = new Map(buckets.map((b) => [b.key, b]));
    for (const row of trendRows) {
      const target = bucketMap.get(row.bucket);
      if (target) {
        target.clicks = parseInt(row.count, 10) || 0;
      }
    }

    for (const row of deviceRows) {
      const devItem = deviceDistribution.find((d) => d.name.toLowerCase() === row.name);
      if (devItem) devItem.value = parseInt(row.count, 10) || 0;
    }

    for (const row of browserRows) {
      const brItem = browserDistribution.find((b) => b.name.toLowerCase() === row.name);
      if (brItem) {
        brItem.value = parseInt(row.count, 10) || 0;
      } else {
        const otherItem = browserDistribution.find((b) => b.name === 'Other');
        if (otherItem) otherItem.value += parseInt(row.count, 10) || 0;
      }
    }

    return {
      totalLinks: parseInt(summaryRow?.totalLinks || '0', 10),
      totalClicks: parseInt(summaryRow?.totalClicks || '0', 10),
      activeLinks: parseInt(summaryRow?.activeLinks || '0', 10),
      clickVolumeTrend: buckets.map(({ date, clicks }) => ({ date, clicks })),
      deviceDistribution,
      browserDistribution,
      topLinks,
    };
  }

  async getUrlAnalytics(
    urlId: string,
    userId?: string,
    userRole?: string,
    guestId?: string,
  ) {
    const url = await this.urlsRepository.findOne({ where: { id: urlId } });
    if (!url) {
      throw new NotFoundException(`URL with ID "${urlId}" not found`);
    }

    const verifiedGuestId = userId ? null : verifySignedGuestId(guestId, this.configService);

    // Ownership check: Admin sees all; registered owner or matching signed guest session sees their own
    if (userRole !== 'admin') {
      const isOwner = url.user_id
        ? Boolean(userId && url.user_id === userId)
        : Boolean(url.guest_id && verifiedGuestId && url.guest_id === verifiedGuestId);
      if (!isOwner) {
        throw new ForbiddenException('You do not have access to analytics for this route');
      }
    }

    const isExpired =
      (url.expires_at !== null && new Date() > url.expires_at) ||
      (url.max_clicks !== null && url.clicks_count >= url.max_clicks);

    const { since, buckets } = this.buildTimeBuckets('7d');

    const [
      clickStatsRow,
      trendRows,
      deviceRows,
      browserRows,
      osRows,
      referrerRows,
      recentClicksEntities,
    ] = await Promise.all([
      this.clicksRepository
        .createQueryBuilder('c')
        .select('COUNT(*)', 'recorded')
        .addSelect('COUNT(DISTINCT c.ip_hash)', 'uniqueClicks')
        .where('c.url_id = :urlId', { urlId })
        .getRawOne(),
      this.clicksRepository
        .createQueryBuilder('c')
        .select(`TO_CHAR(DATE_TRUNC('day', c.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD')`, 'bucket')
        .addSelect('COUNT(*)', 'count')
        .where('c.url_id = :urlId AND c.created_at >= :since', { urlId, since })
        .groupBy('bucket')
        .getRawMany(),
      this.clicksRepository
        .createQueryBuilder('c')
        .select('LOWER(c.device_type)', 'name')
        .addSelect('COUNT(*)', 'count')
        .where('c.url_id = :urlId', { urlId })
        .groupBy('LOWER(c.device_type)')
        .getRawMany(),
      this.clicksRepository
        .createQueryBuilder('c')
        .select('c.browser', 'name')
        .addSelect('COUNT(*)', 'count')
        .where('c.url_id = :urlId', { urlId })
        .groupBy('c.browser')
        .getRawMany(),
      this.clicksRepository
        .createQueryBuilder('c')
        .select('c.os', 'name')
        .addSelect('COUNT(*)', 'count')
        .where('c.url_id = :urlId', { urlId })
        .groupBy('c.os')
        .getRawMany(),
      this.clicksRepository
        .createQueryBuilder('c')
        .select('c.referrer', 'referrer')
        .addSelect('COUNT(*)', 'count')
        .where('c.url_id = :urlId', { urlId })
        .groupBy('c.referrer')
        .orderBy('count', 'DESC')
        .limit(10)
        .getRawMany(),
      this.clicksRepository.find({
        where: { url_id: urlId },
        order: { created_at: 'DESC' },
        take: 25,
      }),
    ]);

    const bucketMap = new Map(buckets.map((b) => [b.key, b]));
    for (const row of trendRows) {
      const target = bucketMap.get(row.bucket);
      if (target) {
        target.clicks = parseInt(row.count, 10) || 0;
      }
    }

    const deviceCounts: Record<string, number> = { Desktop: 0, Mobile: 0, Tablet: 0 };
    for (const row of deviceRows) {
      const raw = row.name || 'desktop';
      const formatted = raw.charAt(0).toUpperCase() + raw.slice(1).toLowerCase();
      deviceCounts[formatted] = (deviceCounts[formatted] || 0) + (parseInt(row.count, 10) || 0);
    }

    const deviceDistribution = Object.keys(deviceCounts).map((k) => ({
      name: k,
      value: deviceCounts[k],
    }));

    const browserDistribution = browserRows.map((r) => ({
      name: r.name || 'Other',
      value: parseInt(r.count, 10) || 0,
    }));

    const osDistribution = osRows.map((r) => ({
      name: r.name || 'Other',
      value: parseInt(r.count, 10) || 0,
    }));

    const clicksRecorded = parseInt(clickStatsRow?.recorded || '0', 10);
    const uniqueClicks = parseInt(clickStatsRow?.uniqueClicks || '0', 10);
    const denom = clicksRecorded || 1;

    const referrers = referrerRows.map((r) => {
      const count = parseInt(r.count, 10) || 0;
      return {
        referrer: r.referrer || 'Direct / Bookmarks',
        count,
        percentage: Math.round((count / denom) * 100),
      };
    });

    const recentClicks = recentClicksEntities.map((c) => ({
      id: c.id,
      clicked_at: c.created_at,
      device_type: c.device_type,
      browser: c.browser,
      os: c.os,
      referrer: c.referrer,
    }));

    let baseUrlToUse = this.baseUrl;
    if (url.domain) {
      const cleanDomain = url.domain.trim();
      baseUrlToUse = cleanDomain.startsWith('http')
        ? cleanDomain
        : `https://${cleanDomain}`;
    }

    return {
      url: {
        id: url.id,
        short_code: url.short_code,
        short_url: `${baseUrlToUse}/${url.short_code}`,
        original_url: url.original_url,
        title: url.title,
        favicon: url.favicon,
        tags: url.tags,
        clicks_count: url.clicks_count,
        is_active: url.is_active,
        is_expired: isExpired,
        created_at: url.created_at,
        expires_at: url.expires_at,
        max_clicks: url.max_clicks,
      },
      stats: {
        totalClicks: url.clicks_count,
        uniqueClicks,
        clicksRecorded,
      },
      trend: buckets.map(({ date, clicks }) => ({ date, clicks })),
      deviceDistribution,
      browserDistribution,
      osDistribution,
      referrers,
      recentClicks,
    };
  }
}
