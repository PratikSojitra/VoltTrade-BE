import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { readJson, writeJson } from '../storage/json-file';
import {
  Connection,
  createClient,
  LlmClient,
  LlmResult,
  ProviderKind,
} from './llm.client';
import { SYSTEM_PROMPT } from './prompt';
import { SAMPLE_INPUT } from './sample-input';
import { appSecret, decrypt, encrypt } from './secret-box';

interface Provider {
  id: number;
  name: string;
  kind: ProviderKind;
  baseUrl?: string;
  encryptedKey?: string;
  keyLast4?: string;
  /** What the owner's plan allows. The bots keep below it. */
  callsPerMinute?: number;
}
export type ProviderView = Omit<Provider, 'encryptedKey'>;

const FILE = 'ai-providers.json';
/** Models that cannot answer a chat question. */
const NOT_CHAT =
  /embed|tts|image|imagen|veo|audio|live|realtime|transcri|whisper|moderation|dall|sora|aqa|robotics/i;

const view = ({ encryptedKey, ...rest }: Provider): ProviderView => rest;

@Injectable()
export class ProvidersService {
  private providers = readJson<Provider[]>(FILE, []);
  /** Successful tests since the app started, as "provider|model". */
  private readonly tested = new Set<string>();

  list(): ProviderView[] {
    return this.providers.map(view);
  }

  view(id: number): ProviderView {
    return view(this.get(id));
  }

  get(id: number): Provider {
    const provider = this.providers.find((p) => p.id === id);
    if (!provider)
      throw new NotFoundException('That AI provider does not exist');
    return provider;
  }

  add(input: {
    name: string;
    kind: ProviderKind;
    baseUrl?: string;
    apiKey?: string;
  }): ProviderView {
    if (
      this.providers.some(
        (p) => p.name.toLowerCase() === input.name.toLowerCase(),
      )
    )
      throw new ConflictException(
        `"${input.name}" already exists. Change its key instead.`,
      );
    const provider: Provider = {
      id: Math.max(0, ...this.providers.map((p) => p.id)) + 1,
      name: input.name,
      kind: input.kind,
      baseUrl: checkUrl(input.kind, input.baseUrl),
    };
    setKey(provider, input.apiKey);
    this.providers.push(provider);
    this.save();
    return view(provider);
  }

  /** null takes the limit away. */
  setLimit(id: number, callsPerMinute: number | null): ProviderView {
    const provider = this.get(id);
    if (callsPerMinute === null) delete provider.callsPerMinute;
    else provider.callsPerMinute = callsPerMinute;
    this.save();
    return view(provider);
  }

  setKey(id: number, apiKey: string): ProviderView {
    const provider = this.get(id);
    setKey(provider, apiKey);
    this.forgetTests(id);
    this.save();
    return view(provider);
  }

  remove(id: number): void {
    this.get(id);
    this.providers = this.providers.filter((p) => p.id !== id);
    this.forgetTests(id);
    this.save();
  }

  async models(id: number): Promise<string[]> {
    try {
      const ids = await this.client(id).listModels();
      return ids.filter((m) => !NOT_CHAT.test(m)).sort();
    } catch (error) {
      const { apiKey } = this.connection(id);
      const message = error instanceof Error ? error.message : 'Unknown error';
      throw new BadRequestException(
        `Could not load models: ${apiKey ? message.replaceAll(apiKey, '[key]') : message}`,
      );
    }
  }

  async test(id: number, model: string): Promise<LlmResult> {
    const result = await this.client(id).decide(
      model,
      SYSTEM_PROMPT,
      SAMPLE_INPUT,
    );
    if (result.ok) this.tested.add(`${id}|${model}`);
    return result;
  }

  wasTested(id: number, model: string): boolean {
    return this.tested.has(`${id}|${model}`);
  }

  client(id: number): LlmClient {
    return createClient(this.connection(id));
  }

  private connection(id: number): Connection {
    const { name, kind, baseUrl, encryptedKey } = this.get(id);
    if (!encryptedKey) return { kind, baseUrl };
    const secret = appSecret();
    try {
      return { kind, baseUrl, apiKey: decrypt(encryptedKey, secret) };
    } catch {
      throw new BadRequestException(
        `The saved key of ${name} cannot be read, because the app's secret has changed. Use "Change key" in Settings to enter it again.`,
      );
    }
  }

  private forgetTests(id: number): void {
    for (const key of this.tested)
      if (key.startsWith(`${id}|`)) this.tested.delete(key);
  }

  private save(): void {
    writeJson(FILE, this.providers);
  }
}

function setKey(provider: Provider, apiKey?: string): void {
  const key = apiKey?.trim();
  const isLocal =
    provider.baseUrl !== undefined && isLocalUrl(new URL(provider.baseUrl));
  if (!key && !isLocal)
    throw new BadRequestException('An API key is needed for this provider');
  provider.encryptedKey = key ? encrypt(key, appSecret()) : undefined;
  provider.keyLast4 = key?.slice(-4);
}

const isLocalUrl = (url: URL): boolean =>
  ['localhost', '127.0.0.1'].includes(url.hostname);

/** The key is sent to this address, so it must be encrypted (https) or stay on this PC. */
export function checkUrl(
  kind: ProviderKind,
  baseUrl?: string,
): string | undefined {
  if (!baseUrl) {
    if (kind === 'ANTHROPIC') return undefined;
    throw new BadRequestException('A base URL is needed for this provider');
  }
  const url = URL.canParse(baseUrl) ? new URL(baseUrl) : null;
  const allowed =
    url &&
    !url.username &&
    (url.protocol === 'https:' ||
      (url.protocol === 'http:' && isLocalUrl(url)));
  if (!allowed)
    throw new BadRequestException(
      'The address must start with https://, or http://localhost',
    );
  return baseUrl;
}
