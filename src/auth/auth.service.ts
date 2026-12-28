import {
  ConflictException,
  HttpException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import { readJson, writeJson } from '../storage/json-file';
import { hashPassword, verifyPassword } from './password';

interface Owner {
  username: string;
  passwordHash: string;
}
const OWNER_FILE = 'owner.json';
const SESSIONS_FILE = 'sessions.json';
export const SESSION_MS = 7 * 86_400_000;
const WINDOW_MS = 15 * 60_000;
const MAX_FAILURES = 5;

const digest = (token: string) =>
  createHash('sha256').update(token).digest('hex');

/** One owner, no sign-up. Only hashes are saved, never the password or the session token. */
@Injectable()
export class AuthService {
  private owner = readJson<Owner | null>(OWNER_FILE, null);
  private sessions = readJson<Record<string, number>>(SESSIONS_FILE, {});
  private failures: number[] = [];
  private creating = false;

  get username(): string | null {
    return this.owner?.username ?? null;
  }

  /** Works once, on a new installation. */
  async createOwner(username: string, password: string): Promise<string> {
    if (this.owner || this.creating)
      throw new ConflictException('The login already exists');
    this.creating = true;
    try {
      this.owner = { username, passwordHash: await hashPassword(password) };
      writeJson(OWNER_FILE, this.owner);
    } finally {
      this.creating = false;
    }
    return this.startSession();
  }

  async login(username: string, password: string): Promise<string> {
    const now = Date.now();
    this.failures = this.failures.filter((t) => now - t < WINDOW_MS);
    if (this.failures.length >= MAX_FAILURES)
      throw new HttpException('Too many tries. Wait 15 minutes.', 429);
    // Count the try before checking it, so parallel guesses are limited too.
    this.failures.push(now);
    if (!this.owner) throw new UnauthorizedException('Create your login first');
    const passwordOk = await verifyPassword(password, this.owner.passwordHash);
    if (!passwordOk || username !== this.owner.username)
      throw new UnauthorizedException('Wrong username or password');
    this.failures = [];
    return this.startSession();
  }

  private startSession(): string {
    const now = Date.now();
    const token = randomBytes(32).toString('hex');
    this.sessions = Object.fromEntries(
      Object.entries(this.sessions).filter(([, end]) => end > now),
    );
    this.sessions[digest(token)] = now + SESSION_MS;
    writeJson(SESSIONS_FILE, this.sessions);
    return token;
  }

  isValid(token: unknown): boolean {
    return (
      typeof token === 'string' &&
      (this.sessions[digest(token)] ?? 0) > Date.now()
    );
  }

  logout(token: unknown): void {
    if (typeof token !== 'string') return;
    delete this.sessions[digest(token)];
    writeJson(SESSIONS_FILE, this.sessions);
  }
}
