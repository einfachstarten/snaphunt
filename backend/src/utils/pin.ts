import crypto from 'node:crypto';

// PIN hashing via Node's built-in scrypt — no external dependency.
// Stored format: "salt:hash" (both hex), fits users.pin_hash VARCHAR(128).
const KEYLEN = 32;

export function hashPin(pin: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(pin, salt, KEYLEN).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPin(pin: string, stored: string | null): boolean {
  if (!stored || !stored.includes(':')) return false;
  const [salt, hash] = stored.split(':');
  const expected = Buffer.from(hash, 'hex');
  const candidate = crypto.scryptSync(pin, salt, KEYLEN);
  if (candidate.length !== expected.length) return false;
  return crypto.timingSafeEqual(candidate, expected);
}
