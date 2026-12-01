import * as crypto from 'crypto';
import { ConfigService } from '@nestjs/config';

const GUEST_ID_REGEX = /^guest_([a-f0-9]{20})_([a-f0-9]{24})$/;

function getGuestSigningKey(configService: ConfigService): Buffer {
  const dedicated = configService.get<string>('GUEST_SESSION_SECRET');
  if (dedicated && dedicated.trim().length > 0) {
    return crypto.createHash('sha256').update(dedicated.trim()).digest();
  }

  const accessSecret = configService.get<string>('JWT_ACCESS_SECRET');
  if (!accessSecret) {
    throw new Error('FATAL: Neither GUEST_SESSION_SECRET nor JWT_ACCESS_SECRET is configured.');
  }

  return crypto
    .createHmac('sha256', accessSecret)
    .update('zelnk-guest-session-key-v1')
    .digest();
}

export function issueSignedGuestId(configService: ConfigService): string {
  const nonce = crypto.randomBytes(10).toString('hex'); // 20 hex chars
  const key = getGuestSigningKey(configService);
  const sig = crypto
    .createHmac('sha256', key)
    .update(`guest_${nonce}`)
    .digest('hex')
    .slice(0, 24);
  return `guest_${nonce}_${sig}`;
}

export function verifySignedGuestId(
  guestId: string | undefined | null,
  configService: ConfigService,
): string | null {
  if (!guestId || typeof guestId !== 'string') return null;
  const trimmed = guestId.trim();
  const match = trimmed.match(GUEST_ID_REGEX);
  if (!match) return null;

  const [, nonce, providedSig] = match;
  try {
    const key = getGuestSigningKey(configService);
    const expectedSig = crypto
      .createHmac('sha256', key)
      .update(`guest_${nonce}`)
      .digest('hex')
      .slice(0, 24);

    const a = Buffer.from(providedSig, 'utf8');
    const b = Buffer.from(expectedSig, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return null;
    }
    return trimmed;
  } catch {
    return null;
  }
}
