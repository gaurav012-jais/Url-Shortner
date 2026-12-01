import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { ConfigService } from '@nestjs/config';
import {
  ConflictException,
  GoneException,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { UrlsService } from './urls.service';
import { Url } from './entities/url.entity';
import { User } from '../users/entities/user.entity';
import { SystemSetting } from '../admin/entities/system-setting.entity';
import { issueSignedGuestId } from '../auth/utils/guest-session.util';

describe('UrlsService', () => {
  let service: UrlsService;
  let mockRepository: any;
  let mockSettingsRepository: any;
  let mockConfigService: any;
  let mockQueryBuilder: any;

  beforeEach(async () => {
    mockQueryBuilder = {
      update: jest.fn().mockReturnThis(),
      set: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      execute: jest.fn().mockResolvedValue({ affected: 1 }),
    };

    mockRepository = {
      findOne: jest.fn(),
      find: jest.fn().mockResolvedValue([]),
      findAndCount: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn((dto) => dto),
      save: jest.fn((entity) =>
        Promise.resolve({
          id: 'mock-uuid-123',
          created_at: new Date(),
          updated_at: new Date(),
          clicks_count: 0,
          ...entity,
        }),
      ),
      increment: jest.fn().mockResolvedValue(true),
      delete: jest.fn().mockResolvedValue({ affected: 1 }),
      query: jest.fn().mockResolvedValue([]),
      createQueryBuilder: jest.fn(() => mockQueryBuilder),
    };

    mockSettingsRepository = {
      find: jest.fn().mockResolvedValue([
        {
          allow_custom_alias_free: true,
          allow_guest_passwords: true,
          guest_expiration_minutes: 15,
          maintenance_mode: false,
        },
      ]),
      findOne: jest.fn().mockResolvedValue(null),
    };

    mockConfigService = {
      get: jest.fn((key: string, defaultValue?: string) => {
        if (key === 'BASE_URL') return 'http://localhost:5000';
        if (key === 'JWT_ACCESS_SECRET') return 'test-access-secret-value';
        return defaultValue;
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UrlsService,
        {
          provide: getRepositoryToken(Url),
          useValue: mockRepository,
        },
        {
          provide: getRepositoryToken(SystemSetting),
          useValue: mockSettingsRepository,
        },
        {
          provide: getRepositoryToken(User),
          useValue: {
            findOne: jest.fn().mockResolvedValue(null),
          },
        },
        {
          provide: ConfigService,
          useValue: mockConfigService,
        },
      ],
    }).compile();

    service = module.get<UrlsService>(UrlsService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('create', () => {
    it('should create a shortened URL with generated Base62 code', async () => {
      mockRepository.findOne.mockResolvedValue(null);

      const result = await service.create({
        original_url: 'https://github.com/facebook/react',
        fetch_metadata: false,
      });

      expect(result).toBeDefined();
      expect(result.original_url).toBe('https://github.com/facebook/react');
      expect(result.short_code).toBeDefined();
      expect(result.short_url).toContain('http://localhost:5000/');
      expect(mockRepository.save).toHaveBeenCalled();
    });

    it('should throw ConflictException if custom alias is already taken', async () => {
      mockRepository.findOne.mockResolvedValue({ id: 'existing-id', short_code: 'my-alias' });

      await expect(
        service.create({
          original_url: 'https://google.com',
          custom_alias: 'my-alias',
          fetch_metadata: false,
        }),
      ).rejects.toThrow(ConflictException);
    });

    it('should throw BadRequestException if alias is a reserved keyword', async () => {
      await expect(
        service.create({
          original_url: 'https://google.com',
          custom_alias: 'admin',
          fetch_metadata: false,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should block private, loopback, and cloud metadata destination URLs', async () => {
      await expect(
        service.create({
          original_url: 'http://127.0.0.1:8080/internal',
          fetch_metadata: false,
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.create({
          original_url: 'http://169.254.169.254/latest/meta-data/',
          fetch_metadata: false,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should reject past expiration timestamps for authenticated users', async () => {
      await expect(
        service.create(
          {
            original_url: 'https://example.com',
            expires_at: new Date(Date.now() - 60_000).toISOString(),
            fetch_metadata: false,
          },
          'user-123',
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('getPreview', () => {
    it('should redact original_url and title for password-protected links', async () => {
      mockRepository.findOne.mockResolvedValue({
        id: 'url-secret-1',
        short_code: 'secret1',
        original_url: 'https://internal.example.com/secret-token',
        title: 'Secret Doc',
        favicon: 'https://internal.example.com/favicon.ico',
        tags: ['confidential'],
        is_custom_alias: true,
        is_active: true,
        clicks_count: 3,
        max_clicks: null,
        expires_at: null,
        password_hash: '$2b$10$hashed',
        failed_password_attempts: 0,
        created_at: new Date(),
        updated_at: new Date(),
      });

      const preview = await service.getPreview('secret1');
      expect(preview.has_password).toBe(true);
      expect(preview.original_url).toBe('');
      expect(preview.title).toBeNull();
      expect(preview.favicon).toBeNull();
      expect(preview.tags).toEqual([]);
    });

    it('should return original_url for unprotected links', async () => {
      mockRepository.findOne.mockResolvedValue({
        id: 'url-public-1',
        short_code: 'public1',
        original_url: 'https://example.com/docs',
        title: 'Public Docs',
        favicon: null,
        tags: ['docs'],
        is_custom_alias: true,
        is_active: true,
        clicks_count: 1,
        max_clicks: null,
        expires_at: null,
        password_hash: null,
        failed_password_attempts: 0,
        created_at: new Date(),
        updated_at: new Date(),
      });

      const preview = await service.getPreview('public1');
      expect(preview.has_password).toBe(false);
      expect(preview.original_url).toBe('https://example.com/docs');
    });
  });

  describe('claimGuestUrls & consumeClick', () => {
    it('should reject unsigned or forged guestId values', async () => {
      const result = await service.claimGuestUrls('guest_forged_12345678', 'user-1');
      expect(result.claimed).toBe(0);
      expect(mockRepository.createQueryBuilder).not.toHaveBeenCalled();
    });

    it('should accept properly signed guestId values', async () => {
      const validGuestId = issueSignedGuestId(mockConfigService);
      const result = await service.claimGuestUrls(validGuestId, 'user-1');
      expect(result.claimed).toBe(1);
      expect(mockRepository.createQueryBuilder).toHaveBeenCalled();
    });

    it('should return false from consumeClick when atomic quota update affects 0 rows', async () => {
      mockQueryBuilder.execute.mockResolvedValueOnce({ affected: 0 });
      const ok = await service.consumeClick('url-1', 100);
      expect(ok).toBe(false);
    });
  });

  describe('findByCode', () => {
    it('should return the URL and increment clicks count if valid and active', async () => {
      const mockUrl: Partial<Url> = {
        id: '123',
        original_url: 'https://google.com',
        short_code: 'goo123',
        is_active: true,
        expires_at: null,
        max_clicks: null,
        clicks_count: 5,
      };

      mockRepository.findOne.mockResolvedValue(mockUrl);

      const result = await service.findByCode('goo123');
      expect(result.original_url).toBe('https://google.com');
      expect(mockRepository.increment).toHaveBeenCalledWith({ id: '123' }, 'clicks_count', 1);
    });

    it('should throw NotFoundException if short code does not exist', async () => {
      mockRepository.findOne.mockResolvedValue(null);
      await expect(service.findByCode('nonexistent')).rejects.toThrow(NotFoundException);
    });

    it('should throw GoneException if URL is disabled', async () => {
      mockRepository.findOne.mockResolvedValue({
        id: '123',
        short_code: 'disabled123',
        is_active: false,
      });

      await expect(service.findByCode('disabled123')).rejects.toThrow(GoneException);
    });

    it('should throw GoneException if URL has expired by date', async () => {
      const pastDate = new Date(Date.now() - 100000);
      mockRepository.findOne.mockResolvedValue({
        id: '123',
        short_code: 'expired123',
        is_active: true,
        expires_at: pastDate,
      });

      await expect(service.findByCode('expired123')).rejects.toThrow(GoneException);
    });

    it('should throw GoneException if max click limit is reached', async () => {
      mockRepository.findOne.mockResolvedValue({
        id: '123',
        short_code: 'clicklimited',
        is_active: true,
        max_clicks: 10,
        clicks_count: 10,
      });

      await expect(service.findByCode('clicklimited')).rejects.toThrow(GoneException);
    });
  });
});
