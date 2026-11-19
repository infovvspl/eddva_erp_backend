import { createHash, timingSafeEqual } from 'crypto';

/** Parent payment-link tokens: 32 random bytes (base64url, 43 characters); only the SHA-256 is stored. */
export const hashPaymentToken = (token: string) =>
  createHash('sha256').update(token, 'utf8').digest('hex');

export function paymentTokenMatches(
  token: string,
  storedHash: string | null | undefined,
): boolean {
  if (
    !storedHash ||
    !/^[0-9a-f]{64}$/.test(storedHash) ||
    !/^[A-Za-z0-9_-]{43}$/.test(token)
  )
    return false;
  const a = Buffer.from(hashPaymentToken(token), 'hex');
  const b = Buffer.from(storedHash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

export function paymentLinkDays(
  raw: string | undefined = process.env.ADMISSION_PAYMENT_LINK_DAYS,
): number {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 365 ? n : 30;
}
