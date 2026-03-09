import crypto from 'node:crypto';

const CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function generateCode(length = 6): string {
  let result = '';
  const bytes = crypto.randomBytes(length);
  for (const byte of bytes) {
    result += CHARS[byte % CHARS.length];
  }
  return result;
}
