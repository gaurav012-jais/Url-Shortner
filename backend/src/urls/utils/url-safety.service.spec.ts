import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { UrlSafetyService } from './url-safety.service';

describe('UrlSafetyService', () => {
  let service: UrlSafetyService;

  beforeEach(() => {
    const mockConfig = {
      get: jest.fn((key: string, defaultValue?: string) => {
        if (key === 'BLOCKED_DOMAINS') return 'evil.example.org';
        return defaultValue;
      }),
    } as unknown as ConfigService;
    service = new UrlSafetyService(mockConfig);
  });

  it('allows normal safe HTTPS URLs', async () => {
    await expect(service.assertSafeDestination('https://github.com/nestjs/nest')).resolves.toBeUndefined();
  });

  it('blocks URLs with embedded userinfo credentials (phishing vector)', async () => {
    await expect(
      service.assertSafeDestination('https://accounts.google.com@evil.com/login'),
    ).rejects.toThrow(BadRequestException);
  });

  it('blocks domains on default and configured blocklists', async () => {
    await expect(
      service.assertSafeDestination('https://testsafebrowsing.appspot.com/s/phishing.html'),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.assertSafeDestination('https://evil.example.org/steal'),
    ).rejects.toThrow(BadRequestException);
  });
});
