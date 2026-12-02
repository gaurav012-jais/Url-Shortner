import {
  Injectable,
  ConflictException,
  UnauthorizedException,
  NotFoundException,
  BadRequestException,
  Logger,
  Optional,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, LessThan } from 'typeorm';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcrypt';
import * as crypto from 'crypto';
import { User, UserRole } from '../users/entities/user.entity';
import { RefreshToken } from './entities/refresh-token.entity';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { RefreshTokenDto } from './dto/refresh-token.dto';
import { ChangePasswordDto } from './dto/change-password.dto';
import { ForgotPasswordDto } from './dto/forgot-password.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { DeleteAccountDto } from './dto/delete-account.dto';
import { JwtPayload } from './strategies/jwt.strategy';
import {
  uploadToCloudinary,
  configureCloudinary,
  deleteCloudinaryAvatar,
} from '../users/utils/cloudinary.util';
import { issueSignedGuestId } from './utils/guest-session.util';
import { RedisService } from '../redis/redis.service';

const DUMMY_BCRYPT_HASH =
  '$2b$10$CwTycUXWue0Thq9StjUM0uJ8h7b6eY2G6P7hY7u2rU6b8x8q0F8W2';

@Injectable()
export class AuthService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AuthService.name);
  private cleanupTimer: NodeJS.Timeout | null = null;
  private readonly failedLoginAttempts = new Map<string, { count: number; lockedUntil: number }>();
  private readonly LOGIN_MAX_ATTEMPTS = 5;
  private readonly LOGIN_LOCKOUT_MS = 15 * 60 * 1000;

  constructor(
    @InjectRepository(User)
    private readonly usersRepository: Repository<User>,
    @InjectRepository(RefreshToken)
    private readonly refreshTokensRepository: Repository<RefreshToken>,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    @Optional() private readonly redisService?: RedisService,
  ) {
    // Configure Cloudinary for profile picture uploads
    const cloudName = this.configService.get<string>('CLOUDINARY_CLOUD_NAME');
    const apiKey = this.configService.get<string>('CLOUDINARY_API_KEY');
    const apiSecret = this.configService.get<string>('CLOUDINARY_API_SECRET');
    if (cloudName && apiKey && apiSecret) {
      configureCloudinary(cloudName, apiKey, apiSecret);
    }
  }

  onModuleInit() {
    this.cleanupTimer = setInterval(() => {
      this.cleanupExpiredTokens().catch(() => {});
    }, 6 * 60 * 60 * 1000);
  }

  onModuleDestroy() {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
    }
  }

  private async cleanupExpiredTokens(): Promise<void> {
    if (typeof this.refreshTokensRepository.delete !== 'function') return;
    try {
      await this.refreshTokensRepository.delete({
        expires_at: LessThan(new Date()),
      });
    } catch {
      // Non-fatal cleanup error
    }
  }

  private hashRefreshToken(token: string): string {
    return crypto.createHash('sha256').update(token).digest('hex');
  }

  private tokensMatch(rawToken: string, storedHash: string): boolean {
    if (!storedHash || storedHash.startsWith('$2')) {
      return false;
    }
    const candidateHash = this.hashRefreshToken(rawToken);
    const a = Buffer.from(candidateHash, 'utf8');
    const b = Buffer.from(storedHash, 'utf8');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  private isValidImageMagicBytes(buffer: Buffer, mimetype: string): boolean {
    if (!buffer || buffer.length < 12) return false;
    switch (mimetype) {
      case 'image/jpeg':
        return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
      case 'image/png':
        return buffer
          .subarray(0, 8)
          .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
      case 'image/gif': {
        const header = buffer.subarray(0, 6).toString('ascii');
        return header === 'GIF87a' || header === 'GIF89a';
      }
      case 'image/webp':
        return (
          buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
          buffer.subarray(8, 12).toString('ascii') === 'WEBP'
        );
      default:
        return false;
    }
  }

  issueGuestSession(): { guestId: string } {
    return { guestId: issueSignedGuestId(this.configService) };
  }

  async register(registerDto: RegisterDto) {
    const { name, email, password } = registerDto;
    const normalizedEmail = email.toLowerCase().trim();

    const existingUser = await this.usersRepository.findOne({
      where: { email: normalizedEmail },
    });

    if (existingUser) {
      throw new ConflictException('An account with this email address already exists.');
    }

    const saltRounds = 10;
    const password_hash = await bcrypt.hash(password, saltRounds);

    const user = this.usersRepository.create({
      name: name.trim(),
      email: normalizedEmail,
      password_hash,
      role: UserRole.USER,
      is_active: true,
    });

    const savedUser = await this.usersRepository.save(user);
    const tokens = await this.generateTokens(savedUser);

    return {
      user: this.sanitizeUser(savedUser),
      ...tokens,
    };
  }

  async login(loginDto: LoginDto) {
    const { email, password } = loginDto;
    const normalizedEmail = email.toLowerCase().trim();

    const lockEntry = this.failedLoginAttempts.get(normalizedEmail);
    if (lockEntry && lockEntry.lockedUntil > Date.now()) {
      const waitMins = Math.max(1, Math.ceil((lockEntry.lockedUntil - Date.now()) / 60000));
      throw new UnauthorizedException(
        `Too many failed login attempts. Try again in ${waitMins} minute(s).`,
      );
    }

    const user = await this.usersRepository.findOne({
      where: { email: normalizedEmail },
    });

    // Constant-time bcrypt check even when user does not exist to prevent timing enumeration
    const hashToCompare = user?.password_hash || DUMMY_BCRYPT_HASH;
    const isPasswordValid = await bcrypt.compare(password, hashToCompare);

    if (!user || !isPasswordValid) {
      const current = this.failedLoginAttempts.get(normalizedEmail) || { count: 0, lockedUntil: 0 };
      const nextCount = (current.lockedUntil && current.lockedUntil <= Date.now() ? 0 : current.count) + 1;
      this.failedLoginAttempts.set(normalizedEmail, {
        count: nextCount,
        lockedUntil: nextCount >= this.LOGIN_MAX_ATTEMPTS ? Date.now() + this.LOGIN_LOCKOUT_MS : 0,
      });
      throw new UnauthorizedException('Invalid email or password.');
    }

    if (!user.is_active) {
      throw new UnauthorizedException('Your account has been deactivated. Please contact support.');
    }

    this.failedLoginAttempts.delete(normalizedEmail);
    const tokens = await this.generateTokens(user);

    return {
      user: this.sanitizeUser(user),
      ...tokens,
    };
  }

  async refreshTokens(refreshTokenDto: RefreshTokenDto) {
    const { refreshToken } = refreshTokenDto;

    try {
      const refreshSecret = this.configService.get<string>('JWT_REFRESH_SECRET');
      if (!refreshSecret) {
        throw new Error('FATAL: JWT_REFRESH_SECRET is not set in environment.');
      }

      const payload = this.jwtService.verify<JwtPayload>(refreshToken, {
        secret: refreshSecret,
      });

      // Find token record in DB
      const user = await this.usersRepository.findOne({
        where: { id: payload.sub },
      });

      if (!user || !user.is_active) {
        throw new UnauthorizedException('User account no longer active.');
      }

      // Find active refresh token in database
      const storedTokens = await this.refreshTokensRepository.find({
        where: { user_id: user.id, is_revoked: false },
      });

      const matchedTokenRecord =
        storedTokens.find((record) => this.tokensMatch(refreshToken, record.token_hash)) ||
        null;

      if (!matchedTokenRecord || new Date() > matchedTokenRecord.expires_at) {
        // Potential token reuse attack: revoke all tokens for this user
        await this.refreshTokensRepository.update(
          { user_id: user.id },
          { is_revoked: true },
        );
        throw new UnauthorizedException('Invalid, expired or reused refresh token.');
      }

      // Revoke the old token (Single-Use Token Rotation)
      matchedTokenRecord.is_revoked = true;
      await this.refreshTokensRepository.save(matchedTokenRecord);

      // Prune expired tokens for this user asynchronously
      this.cleanupExpiredTokens().catch(() => {});

      // Generate new token pair
      const newTokens = await this.generateTokens(user);

      return {
        user: this.sanitizeUser(user),
        ...newTokens,
      };
    } catch {
      throw new UnauthorizedException('Invalid or expired refresh token.');
    }
  }

  async logout(userId: string, refreshToken?: string) {
    if (refreshToken) {
      const tokenHash = this.hashRefreshToken(refreshToken);
      await this.refreshTokensRepository.update(
        { user_id: userId, token_hash: tokenHash, is_revoked: false },
        { is_revoked: true },
      );
      return { success: true, message: 'Logged out of current session.' };
    }

    await this.refreshTokensRepository.update(
      { user_id: userId, is_revoked: false },
      { is_revoked: true },
    );
    await this.redisService?.del(`user:auth:${userId}`);
    return { success: true, message: 'Logged out of all sessions.' };
  }

  async changePassword(userId: string, dto: ChangePasswordDto) {
    const user = await this.usersRepository.findOne({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found.');

    const valid = await bcrypt.compare(dto.currentPassword, user.password_hash);
    if (!valid) {
      throw new UnauthorizedException('Current password is incorrect.');
    }

    user.password_hash = await bcrypt.hash(dto.newPassword, 10);
    await this.usersRepository.save(user);
    await this.refreshTokensRepository.update(
      { user_id: userId, is_revoked: false },
      { is_revoked: true },
    );
    await this.redisService?.del(`user:auth:${userId}`);
    return { success: true, message: 'Password updated successfully. Please sign in again.' };
  }

  async forgotPassword(dto: ForgotPasswordDto) {
    const normalizedEmail = dto.email.toLowerCase().trim();
    const user = await this.usersRepository.findOne({ where: { email: normalizedEmail } });

    if (user && user.is_active) {
      const accessSecret = this.configService.get<string>('JWT_ACCESS_SECRET');
      if (accessSecret) {
        // Bind reset token to current password hash fingerprint so it is strictly single-use
        const pwFingerprint = crypto
          .createHash('sha256')
          .update(user.password_hash)
          .digest('hex')
          .slice(0, 16);

        const resetToken = await this.jwtService.signAsync(
          { sub: user.id, purpose: 'password_reset', fp: pwFingerprint },
          { secret: accessSecret, expiresIn: '15m' },
        );

        const resendApiKey = this.configService.get<string>('RESEND_API_KEY');
        const frontendUrl =
          this.configService.get<string>('FRONTEND_URL')?.split(',')[0]?.trim() ||
          'http://localhost:3000';
        const resetUrl = `${frontendUrl}/?resetToken=${encodeURIComponent(resetToken)}`;

        if (resendApiKey) {
          try {
            await fetch('https://api.resend.com/emails', {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${resendApiKey}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                from: this.configService.get<string>('EMAIL_FROM', 'ZeLnk <noreply@zelnk.app>'),
                to: [user.email],
                subject: 'Reset your ZeLnk password',
                html: `<p>Click below to reset your password (valid for 15 minutes):</p><p><a href="${resetUrl}">Reset Password</a></p>`,
              }),
            });
          } catch (err: any) {
            this.logger.warn(`Failed to send reset email: ${err?.message}`);
          }
        } else if (this.configService.get<string>('NODE_ENV') !== 'production') {
          this.logger.log(`[DEV] Password reset token for ${user.email}: ${resetToken}`);
        }
      }
    }

    // Always return identical generic message to prevent email enumeration
    return {
      success: true,
      message: 'If an account with that email exists, password reset instructions have been sent.',
    };
  }

  async resetPassword(dto: ResetPasswordDto) {
    const accessSecret = this.configService.get<string>('JWT_ACCESS_SECRET');
    if (!accessSecret) {
      throw new BadRequestException('Password reset is unavailable.');
    }

    let payload: any;
    try {
      payload = this.jwtService.verify(dto.token, { secret: accessSecret });
    } catch {
      throw new UnauthorizedException('Invalid or expired password reset token.');
    }

    if (payload?.purpose !== 'password_reset' || !payload?.sub || !payload?.fp) {
      throw new UnauthorizedException('Invalid password reset token.');
    }

    const user = await this.usersRepository.findOne({ where: { id: payload.sub } });
    if (!user || !user.is_active) {
      throw new UnauthorizedException('User account is invalid or deactivated.');
    }

    const currentFp = crypto
      .createHash('sha256')
      .update(user.password_hash)
      .digest('hex')
      .slice(0, 16);

    if (currentFp !== payload.fp) {
      throw new UnauthorizedException('This password reset token has already been used.');
    }

    user.password_hash = await bcrypt.hash(dto.newPassword, 10);
    await this.usersRepository.save(user);
    await this.refreshTokensRepository.update(
      { user_id: user.id, is_revoked: false },
      { is_revoked: true },
    );
    await this.redisService?.del(`user:auth:${user.id}`);

    return { success: true, message: 'Password has been reset successfully. You can now sign in.' };
  }

  async deleteAccount(userId: string, dto: DeleteAccountDto) {
    const user = await this.usersRepository.findOne({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found.');

    const valid = await bcrypt.compare(dto.password, user.password_hash);
    if (!valid) {
      throw new UnauthorizedException('Incorrect password. Account deletion aborted.');
    }

    await deleteCloudinaryAvatar(userId);
    await this.usersRepository.delete({ id: userId });
    await this.redisService?.del(`user:auth:${userId}`);
    return { success: true, message: 'Your account and sessions have been permanently deleted.' };
  }

  async getProfile(userId: string) {
    const user = await this.usersRepository.findOne({
      where: { id: userId },
    });

    if (!user) {
      throw new NotFoundException('User profile not found.');
    }

    return this.sanitizeUser(user);
  }

  private async generateTokens(user: User) {
    const accessPayload: JwtPayload = {
      sub: user.id,
      email: user.email,
      role: user.role,
    };

    const refreshPayload = {
      ...accessPayload,
      jti: crypto.randomUUID(),
    };

    const accessSecret = this.configService.get<string>('JWT_ACCESS_SECRET');
    if (!accessSecret) {
      throw new Error('FATAL: JWT_ACCESS_SECRET is not set in environment.');
    }
    const refreshSecret = this.configService.get<string>('JWT_REFRESH_SECRET');
    if (!refreshSecret) {
      throw new Error('FATAL: JWT_REFRESH_SECRET is not set in environment.');
    }

    const [accessToken, refreshToken] = await Promise.all([
      this.jwtService.signAsync(accessPayload, {
        secret: accessSecret,
        expiresIn: this.configService.get<string>('JWT_ACCESS_EXPIRATION', '15m'),
      }),
      this.jwtService.signAsync(refreshPayload, {
        secret: refreshSecret,
        expiresIn: this.configService.get<string>('JWT_REFRESH_EXPIRATION', '7d'),
      }),
    ]);

    // Store full SHA-256 digest (bcrypt truncates JWTs at 72 bytes, breaking rotation checks)
    const tokenHash = this.hashRefreshToken(refreshToken);
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + 7);

    const refreshTokenEntity = this.refreshTokensRepository.create({
      user_id: user.id,
      token_hash: tokenHash,
      expires_at: expiresAt,
      is_revoked: false,
    });

    await this.refreshTokensRepository.save(refreshTokenEntity);

    return {
      accessToken,
      refreshToken,
    };
  }

  private sanitizeUser(user: User) {
    const { password_hash, ...safeUser } = user;
    return safeUser;
  }

  /**
   * Upload a new profile picture to Cloudinary and save the URL to the user record.
   * Security:
   *  - File MIME type must be image/* (enforced by Multer filter + server-side check)
   *  - File size max 2MB (enforced by Multer limits)
   *  - Cloudinary transforms the image to 256x256 face-crop to strip EXIF/metadata
   */
  async updateProfilePicture(
    userId: string,
    fileBuffer: Buffer,
    mimetype: string,
  ): Promise<{ profile_picture_url: string }> {
    // Server-side MIME + magic-byte validation (defense in depth)
    const allowedMimeTypes = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
    if (!allowedMimeTypes.includes(mimetype) || !this.isValidImageMagicBytes(fileBuffer, mimetype)) {
      throw new BadRequestException('Invalid image file. Only genuine JPEG, PNG, GIF, and WebP images are allowed.');
    }

    const cloudName = this.configService.get<string>('CLOUDINARY_CLOUD_NAME');
    const apiKey = this.configService.get<string>('CLOUDINARY_API_KEY');
    const apiSecret = this.configService.get<string>('CLOUDINARY_API_SECRET');
    const cloudinaryUrl = this.configService.get<string>('CLOUDINARY_URL');

    if (!cloudinaryUrl && (!cloudName || !apiKey || !apiSecret)) {
      throw new BadRequestException(
        'Profile picture upload is currently unavailable.',
      );
    }

    // Configure Cloudinary for this request (idempotent)
    configureCloudinary(cloudName, apiKey, apiSecret, cloudinaryUrl);

    const user = await this.usersRepository.findOne({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found.');

    let url: string;
    try {
      url = await uploadToCloudinary(fileBuffer, userId);
    } catch (err: any) {
      const msg = err?.message || err?.error?.message || 'Cloudinary upload failed';
      this.logger.error(`Cloudinary upload failed for user ${userId}: ${msg}`);
      throw new BadRequestException('Failed to upload profile picture. Please try again later.');
    }

    user.profile_picture_url = url;
    await this.usersRepository.save(user);
    await this.redisService?.del(`user:auth:${userId}`);

    return { profile_picture_url: url };
  }
}

