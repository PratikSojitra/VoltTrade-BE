import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { dirname } from 'path';
import { dataPath } from '../storage/json-file';

/** Encrypts API keys with AES-256-GCM. The box is "<iv>:<tag>:<data>" in hex. */
export function encrypt(plain: string, secretHex: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv(
    'aes-256-gcm',
    Buffer.from(secretHex, 'hex'),
    iv,
  );
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), data]
    .map((b) => b.toString('hex'))
    .join(':');
}

export function decrypt(box: string, secretHex: string): string {
  const [iv, tag, data] = box
    .split(':')
    .map((part) => Buffer.from(part, 'hex'));
  const decipher = createDecipheriv(
    'aes-256-gcm',
    Buffer.from(secretHex, 'hex'),
    iv,
  );
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString(
    'utf8',
  );
}

/** APP_SECRET from .env, or a random one made on first use and kept in the data folder. */
export function appSecret(): string {
  if (process.env.APP_SECRET) {
    if (!/^[0-9a-f]{64}$/i.test(process.env.APP_SECRET))
      throw new Error('APP_SECRET must be 64 hex characters');
    return process.env.APP_SECRET;
  }
  const file = dataPath('app-secret');
  if (!existsSync(file)) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, randomBytes(32).toString('hex'), { mode: 0o600 });
  }
  return readFileSync(file, 'utf8').trim();
}
