import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import {
  BadRequestException,
  ConflictException,
  UnauthorizedException,
} from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import * as crypto from 'crypto';
import { AuthService } from './auth.service';
import { User, UserRole } from '../users/entities/user.entity';
import { RefreshToken } from './entities/refresh-token.entity';
import { verifySignedGuestId } from './utils/guest-session.util';

describe('AuthService', () => {
  let service: AuthService;
  let mockUsersRepo: any;
  let mockRefreshTokensRepo: any;
  let mockJwtService: any;
  let mockConfigService: any;

  beforeEach(async () => {
    mockUsersRepo = {
      findOne: jest.fn(),
      create: jest.fn((dto) => dto),
      save: jest.fn((entity) =>
        Promise.resolve({
          id: '123e4567-e89b-12d3-a456-426614174000',
          created_at: new Date(),
          updated_at: new Date(),
          role: UserRole.USER,
          is_active: true,
          ...entity,
        }),
      ),
    };

    mockRefreshTokensRepo = {
      create: jest.fn((dto) => dto),
      save: jest.fn().mockResolvedValue(true),
      find: jest.fn(),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      delete: jest.fn().mockResolvedValue({ affected: 0 }),
    };

    let signCounter = 0;
    mockJwtService = {
      signAsync: jest.fn().mockImplementation(async (payload: any) => {
        signCounter += 1;
        // Simulate realistic JWTs sharing identical first 72+ bytes for the same user UUID
        const prefix =
          'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.' +
          Buffer.from(JSON.stringify({ sub: payload.sub })).toString('base64url');
        return `${prefix}.sig_${signCounter}_${payload.jti || 'access'}`;
      }),
      verify: jest.fn(),
    };

    mockConfigService = {
      get: jest.fn((key: string, defaultValue?: string) => {
        if (key === 'JWT_ACCESS_SECRET') return 'test-access-secret-value';
        if (key === 'JWT_REFRESH_SECRET') return 'test-refresh-secret-value';
        return defaultValue;
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        {
          provide: getRepositoryToken(User),
          useValue: mockUsersRepo,
        },
        {
          provide: getRepositoryToken(RefreshToken),
          useValue: mockRefreshTokensRepo,
        },
        {
          provide: JwtService,
          useValue: mockJwtService,
        },
        {
          provide: ConfigService,
          useValue: mockConfigService,
        },
      ],
    }).compile();

    service = module.get<AuthService>(AuthService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('register', () => {
    it('should register a new user and return tokens', async () => {
      mockUsersRepo.findOne.mockResolvedValue(null);

      const res = await service.register({
        name: 'Gaurav',
        email: 'gaurav@example.com',
        password: 'Password123!',
      });

      expect(res.user.email).toBe('gaurav@example.com');
      expect(res.accessToken).toBeDefined();
      expect(res.refreshToken).toBeDefined();
      expect(mockUsersRepo.save).toHaveBeenCalled();
      expect(mockRefreshTokensRepo.save).toHaveBeenCalled();
      // Stored refresh token hash must be SHA-256 (64 hex chars), never bcrypt ($2b$)
      const savedToken = mockRefreshTokensRepo.create.mock.calls[0][0].token_hash;
      expect(savedToken).toMatch(/^[a-f0-9]{64}$/);
    });

    it('should throw ConflictException if email is already taken', async () => {
      mockUsersRepo.findOne.mockResolvedValue({ id: 'existing-id' });

      await expect(
        service.register({
          name: 'Gaurav',
          email: 'gaurav@example.com',
          password: 'Password123!',
        }),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('login', () => {
    it('should login user and return tokens on valid password', async () => {
      const hashedPassword = await bcrypt.hash('secretPass', 10);
      mockUsersRepo.findOne.mockResolvedValue({
        id: '123e4567-e89b-12d3-a456-426614174000',
        email: 'test@example.com',
        password_hash: hashedPassword,
        is_active: true,
        role: UserRole.USER,
      });

      const res = await service.login({
        email: 'test@example.com',
        password: 'secretPass',
      });

      expect(res.user.email).toBe('test@example.com');
      expect(res.accessToken).toBeDefined();
    });

    it('should throw UnauthorizedException on wrong password', async () => {
      const hashedPassword = await bcrypt.hash('realPassword', 10);
      mockUsersRepo.findOne.mockResolvedValue({
        id: 'user-1',
        email: 'test@example.com',
        password_hash: hashedPassword,
        is_active: true,
      });

      await expect(
        service.login({
          email: 'test@example.com',
          password: 'wrongPassword',
        }),
      ).rejects.toThrow(UnauthorizedException);
    });
  });

  describe('refreshTokens', () => {
    it('should rotate valid refresh token and reject reuse of old token sharing >72-byte prefix', async () => {
      const userId = '123e4567-e89b-12d3-a456-426614174000';
      const user = {
        id: userId,
        email: 'test@example.com',
        role: UserRole.USER,
        is_active: true,
      };
      mockUsersRepo.findOne.mockResolvedValue(user);

      // Simulate two distinct JWTs for the same user (identical first 72+ bytes)
      const sharedPrefix =
        'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.' +
        Buffer.from(JSON.stringify({ sub: userId })).toString('base64url');
      const oldToken = `${sharedPrefix}.old_sig_1`;
      const newActiveToken = `${sharedPrefix}.new_sig_2`;
      const activeHash = crypto.createHash('sha256').update(newActiveToken).digest('hex');

      mockJwtService.verify.mockReturnValue({ sub: userId, email: user.email, role: user.role });
      mockRefreshTokensRepo.find.mockResolvedValue([
        {
          id: 'rt-active',
          user_id: userId,
          token_hash: activeHash,
          expires_at: new Date(Date.now() + 60_000),
          is_revoked: false,
        },
      ]);

      // Old token MUST NOT match active token's hash even though first 72 bytes match
      await expect(service.refreshTokens({ refreshToken: oldToken })).rejects.toThrow(
        UnauthorizedException,
      );
      expect(mockRefreshTokensRepo.update).toHaveBeenCalledWith(
        { user_id: userId },
        { is_revoked: true },
      );

      // Valid active token MUST rotate cleanly
      const rotated = await service.refreshTokens({ refreshToken: newActiveToken });
      expect(rotated.accessToken).toBeDefined();
      expect(rotated.refreshToken).toBeDefined();
    });
  });

  describe('guest sessions & avatar magic bytes', () => {
    it('should issue verifiable signed guest IDs and reject tampered ones', () => {
      const { guestId } = service.issueGuestSession();
      expect(verifySignedGuestId(guestId, mockConfigService)).toBe(guestId);

      const tampered = guestId.slice(0, -1) + (guestId.endsWith('0') ? '1' : '0');
      expect(verifySignedGuestId(tampered, mockConfigService)).toBeNull();
      expect(verifySignedGuestId('guest_unsigned_123456', mockConfigService)).toBeNull();
    });

    it('should reject spoofed non-image file buffers on uploadProfilePicture', async () => {
      const fakePng = Buffer.from('<script>alert(1)</script>not-a-png');
      await expect(
        service.updateProfilePicture('user-1', fakePng, 'image/png'),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('logout', () => {
    it('should revoke user refresh tokens', async () => {
      const res = await service.logout('user-1');
      expect(res.success).toBe(true);
      expect(mockRefreshTokensRepo.update).toHaveBeenCalledWith(
        { user_id: 'user-1', is_revoked: false },
        { is_revoked: true },
      );
    });
  });
});
