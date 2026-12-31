const DEFAULT_URL = 'http://127.0.0.1:4000/api';
const TIMEOUT_MS = 30_000;

/**
 * What the chat may do. read: look at everything. open: also decide for an open bot. blind: only decide for a blind
 * bot, with no tool to look up what happened.
 */
const MODES = ['read', 'open', 'blind'] as const;
export type Mode = (typeof MODES)[number];

export interface PaperDecision {
  id: string;
  action: 'TAKE' | 'SKIP';
  reason: string;
  agent?: string;
}
export type Params = Record<string, string | number | undefined>;

/** Talks to the running VoltTrade backend. It reads, and the only thing it can write is a paper decision. */
export class VoltTradeApi {
  constructor(
    private readonly baseUrl: string,
    private readonly token?: string,
  ) {}

  /** Returns null when the backend has nothing to say. */
  async get(path: string, params: Params = {}): Promise<unknown> {
    const query = new URLSearchParams();
    for (const [name, value] of Object.entries(params))
      if (value !== undefined) query.set(name, String(value));
    return this.send('GET', path + (query.size ? `?${query}` : ''));
  }

  /** The path is fixed here, and there is no general way to write, so no other route can be reached. */
  submitDecision(accountId: number, decision: PaperDecision): Promise<unknown> {
    return this.send('POST', `/bot/accounts/${accountId}/decisions`, decision);
  }

  private async send(
    method: string,
    path: string,
    body?: object,
  ): Promise<unknown> {
    let response: Response;
    try {
      response = await fetch(this.baseUrl + path, {
        method,
        headers: {
          ...(this.token && { Cookie: `vt_session=${this.token}` }),
          ...(body && { 'Content-Type': 'application/json' }),
        },
        ...(body && { body: JSON.stringify(body) }),
        // The cookie must not travel to another address.
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new Error(
        `VoltTrade is not running at ${this.baseUrl}, or did not answer. Start it, then try again.`,
      );
    }
    if (response.status === 401)
      throw new Error(
        'VoltTrade needs a login. The session cookie is missing, wrong, or older than 7 days. Set a new VOLTTRADE_SESSION_COOKIE and restart the MCP server. MCP_README.md says how.',
      );
    const answer = readJson(await response.text());
    if (!response.ok) throw new Error(messageOf(answer, response.status));
    return answer;
  }
}

export function modeFromEnv(env: NodeJS.ProcessEnv): Mode {
  const wanted = env.VOLTTRADE_MCP_MODE?.trim().toLowerCase() || 'read';
  const mode = MODES.find((m) => m === wanted);
  if (!mode) throw new Error('VOLTTRADE_MCP_MODE must be read, open, or blind');
  return mode;
}

/** Throws if a setting could send the cookie away from this PC. */
export function apiFromEnv(env: NodeJS.ProcessEnv): VoltTradeApi {
  const address = env.VOLTTRADE_API_URL?.trim() || DEFAULT_URL;
  const url = URL.canParse(address) ? new URL(address) : null;
  const isThisPc =
    url?.protocol === 'http:' &&
    ['127.0.0.1', 'localhost'].includes(url.hostname) &&
    !url.username &&
    !url.password;
  if (!isThisPc)
    throw new Error(
      `VOLTTRADE_API_URL must be an address on this PC, such as ${DEFAULT_URL}`,
    );
  const token = env.VOLTTRADE_SESSION_COOKIE?.trim().replace(
    /^vt_session=/,
    '',
  );
  if (token && !/^[0-9a-f]{64}$/.test(token))
    throw new Error(
      'VOLTTRADE_SESSION_COOKIE is not a VoltTrade session cookie. It has 64 letters and digits.',
    );
  return new VoltTradeApi(address.replace(/\/+$/, ''), token || undefined);
}

function readJson(text: string): unknown {
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

function messageOf(body: unknown, status: number): string {
  const message = (body as { message?: string | string[] } | null)?.message;
  if (Array.isArray(message)) return message.join('. ');
  return message ?? `VoltTrade answered with an error (HTTP ${status})`;
}
