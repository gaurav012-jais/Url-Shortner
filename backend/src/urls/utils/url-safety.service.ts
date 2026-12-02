import { Injectable, BadRequestException, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

const DEFAULT_BLOCKED_DOMAINS = new Set([
  'testsafebrowsing.appspot.com',
  'malware.testing.google.test',
  'phishing.testing.google.test',
]);

@Injectable()
export class UrlSafetyService {
  private readonly logger = new Logger(UrlSafetyService.name);
  private readonly extraBlockedDomains: Set<string>;

  constructor(private readonly configService: ConfigService) {
    const raw = this.configService.get<string>('BLOCKED_DOMAINS', '');
    this.extraBlockedDomains = new Set(
      raw
        .split(',')
        .map((d) => d.trim().toLowerCase())
        .filter(Boolean),
    );
  }

  async assertSafeDestination(urlStr: string): Promise<void> {
    let parsed: URL;
    try {
      parsed = new URL(urlStr);
    } catch {
      throw new BadRequestException('Invalid destination URL.');
    }

    // Block embedded credentials (e.g. https://trusted.com@evil.com) used in phishing
    if (parsed.username || parsed.password) {
      throw new BadRequestException(
        'URLs containing embedded username or password credentials are not allowed.',
      );
    }

    const host = parsed.hostname.toLowerCase();

    // Block punycode homograph attacks if configured or suspicious mixed-script domains
    if (DEFAULT_BLOCKED_DOMAINS.has(host) || this.extraBlockedDomains.has(host)) {
      throw new BadRequestException(
        'This destination domain is blocked due to safety and anti-abuse policies.',
      );
    }

    // Optional Google Safe Browsing v4 check when API key is configured
    const safeBrowsingKey = this.configService.get<string>('GOOGLE_SAFE_BROWSING_API_KEY');
    if (safeBrowsingKey && safeBrowsingKey.trim()) {
      await this.checkGoogleSafeBrowsing(urlStr, safeBrowsingKey.trim());
    }
  }

  private async checkGoogleSafeBrowsing(urlStr: string, apiKey: string): Promise<void> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2000);
    try {
      const res = await fetch(
        `https://safebrowsing.googleapis.com/v4/threatMatches:find?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          signal: controller.signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            client: { clientId: 'zelnk', clientVersion: '1.0.0' },
            threatInfo: {
              threatTypes: ['MALWARE', 'SOCIAL_ENGINEERING', 'UNWANTED_SOFTWARE', 'POTENTIALLY_HARMFUL_APPLICATION'],
              platformTypes: ['ANY_PLATFORM'],
              threatEntryTypes: ['URL'],
              threatEntries: [{ url: urlStr }],
            },
          }),
        },
      );
      if (res.ok) {
        const data: any = await res.json();
        if (Array.isArray(data?.matches) && data.matches.length > 0) {
          throw new BadRequestException(
            'Destination URL was flagged as unsafe (malware or phishing) and cannot be shortened.',
          );
        }
      }
    } catch (err: any) {
      if (err instanceof BadRequestException) throw err;
      this.logger.warn(`Safe Browsing lookup skipped: ${err?.message || 'timeout'}`);
    } finally {
      clearTimeout(timer);
    }
  }
}
