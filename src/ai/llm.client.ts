import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import OpenAI from 'openai';
import { zodResponseFormat } from 'openai/helpers/zod';
import { z } from 'zod';

const Answer = z.object({
  action: z.enum(['TAKE', 'SKIP']),
  confidence: z.number(),
  reason: z.string(),
});
export type AiDecision = z.infer<typeof Answer>;

/**
 * CONFIG: wrong key or model, needs the owner. UNAVAILABLE: busy or offline, try later.
 * REFUSED and BAD_ANSWER: the AI replied, but not with a usable decision.
 */
export type FailureKind = 'CONFIG' | 'UNAVAILABLE' | 'REFUSED' | 'BAD_ANSWER';
export interface Failure {
  ok: false;
  kind: FailureKind;
  message: string;
  /** Turned away before the AI did any work, so it does not count as a call. */
  isRateLimit?: true;
  /** The limit is one per day, so the next minutes will not help. */
  isDailyLimit?: true;
}
/** Any answer that follows a schema. */
export type Reply<T> =
  | { ok: true; value: T; tokensIn: number; tokensOut: number }
  | Failure;
export type LlmResult =
  | { ok: true; decision: AiDecision; tokensIn: number; tokensOut: number }
  | Failure;

export abstract class LlmClient {
  abstract listModels(): Promise<string[]>;
  abstract ask<T>(
    model: string,
    system: string,
    input: object,
    schema: z.ZodType<T>,
  ): Promise<Reply<T>>;

  async decide(
    model: string,
    system: string,
    input: object,
  ): Promise<LlmResult> {
    const reply = await this.ask(model, system, input, Answer);
    return reply.ok ? checkDecision(reply) : reply;
  }
}

export type ProviderKind = 'ANTHROPIC' | 'OPENAI_COMPATIBLE';
export interface Connection {
  kind: ProviderKind;
  baseUrl?: string;
  apiKey?: string;
}

const TIMEOUT_MS = 120_000;
const MAX_REASON = 300;

const failure = (kind: FailureKind, message: string): Failure => ({
  ok: false,
  kind,
  message,
});

/** Never trust the provider's own checks alone. */
function readAnswer<T>(
  schema: z.ZodType<T>,
  text: string | null,
  tokensIn: number,
  tokensOut: number,
): Reply<T> {
  const parsed = schema.safeParse(parseJson(text));
  return parsed.success
    ? { ok: true, value: parsed.data, tokensIn, tokensOut }
    : failure('BAD_ANSWER', 'The AI did not answer in the expected form');
}

export function checkDecision({
  value,
  tokensIn,
  tokensOut,
}: {
  value: AiDecision;
  tokensIn: number;
  tokensOut: number;
}): LlmResult {
  const { action, confidence, reason } = value;
  if (!(confidence >= 0 && confidence <= 100))
    return failure('BAD_ANSWER', 'The AI gave a confidence outside 0 to 100');
  return {
    ok: true,
    decision: { action, confidence, reason: reason.slice(0, MAX_REASON) },
    tokensIn,
    tokensOut,
  };
}

/** Removes the key, in case a provider repeats it in an error. */
export const clean = (message: string, apiKey?: string): string =>
  (apiKey ? message.replaceAll(apiKey, '[key]') : message).slice(0, 300);

/** Such as "requests per day (RPD)", or "GenerateRequestsPerDay" in Gemini's details. */
const DAILY_LIMIT = /per.?day|daily|\b[RT]PD\b/i;

/** `details` is the whole error: the message alone may not say which limit it was. */
function httpFailure(
  status: number | undefined,
  message: string,
  details: unknown,
): Failure {
  // Gemini answers 400, not 401, for a bad key.
  if (
    status === 401 ||
    status === 403 ||
    (status === 400 && /api.?key/i.test(message))
  )
    return failure('CONFIG', `The API key was rejected: ${message}`);
  if (status === 404)
    return failure('CONFIG', `The model was not found: ${message}`);
  if (status === 429) {
    const isDaily = DAILY_LIMIT.test(message + JSON.stringify(details ?? ''));
    return {
      ...failure(
        'UNAVAILABLE',
        `${isDaily ? 'Daily limit' : 'Rate limit or quota'} reached: ${message}`,
      ),
      isRateLimit: true,
      ...(isDaily && { isDailyLimit: true }),
    };
  }
  if (status === undefined || status >= 500)
    return failure('UNAVAILABLE', `The AI service did not answer: ${message}`);
  return failure('CONFIG', message);
}

/** Models that answered only without a schema, as "address|model", since the app started. */
const withoutSchema = new Set<string>();

class OpenAiCompatibleClient extends LlmClient {
  private readonly client: OpenAI;
  constructor(private readonly connection: Connection) {
    super();
    this.client = new OpenAI({
      apiKey: connection.apiKey || 'not-needed', // Ollama ignores it, but the library wants one
      baseURL: connection.baseUrl,
      timeout: TIMEOUT_MS,
      maxRetries: 1,
      // Do not pick these up from the computer's settings.
      organization: null,
      project: null,
    });
  }

  async listModels(): Promise<string[]> {
    const ids: string[] = [];
    for await (const model of this.client.models.list()) ids.push(model.id);
    return ids;
  }

  async ask<T>(
    model: string,
    system: string,
    input: object,
    schema: z.ZodType<T>,
  ): Promise<Reply<T>> {
    const key = `${this.connection.baseUrl}|${model}`;
    if (!withoutSchema.has(key)) {
      const format = zodResponseFormat(schema, 'answer');
      const first = await this.send(model, system, input, schema, format);
      if (first !== 'schema-rejected') return first;
    }
    const second = await this.send(model, system, input, schema, {
      type: 'json_object',
    });
    if (second === 'schema-rejected')
      return failure('CONFIG', 'This model does not support JSON answers');
    if (second.ok) withoutSchema.add(key);
    return second;
  }

  private async send<T>(
    model: string,
    system: string,
    input: object,
    schema: z.ZodType<T>,
    format: OpenAI.ChatCompletionCreateParams['response_format'],
  ): Promise<Reply<T> | 'schema-rejected'> {
    try {
      const reply = await this.client.chat.completions.create({
        model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: JSON.stringify(input) },
        ],
        response_format: format,
      });
      const choice = reply.choices?.[0];
      if (!choice) return failure('BAD_ANSWER', 'The AI sent an empty answer');
      if (choice.message.refusal || choice.finish_reason === 'content_filter')
        return failure('REFUSED', 'The AI refused to answer');
      if (choice.finish_reason === 'length')
        return failure('BAD_ANSWER', 'The answer was cut off');
      return readAnswer(
        schema,
        choice.message.content,
        reply.usage?.prompt_tokens ?? 0,
        reply.usage?.completion_tokens ?? 0,
      );
    } catch (error) {
      if (!(error instanceof OpenAI.APIError)) throw error;
      const message = clean(error.message, this.connection.apiKey);
      const status = error.status as number | undefined;
      if (status === 400 && /response_format|schema/i.test(message))
        return 'schema-rejected';
      return httpFailure(status, message, error.error);
    }
  }
}

class AnthropicClient extends LlmClient {
  private readonly client: Anthropic;
  constructor(private readonly connection: Connection) {
    super();
    this.client = new Anthropic({
      apiKey: connection.apiKey,
      authToken: null,
      baseURL: connection.baseUrl,
      timeout: TIMEOUT_MS,
      maxRetries: 1,
    });
  }

  async listModels(): Promise<string[]> {
    const ids: string[] = [];
    for await (const model of this.client.models.list()) ids.push(model.id);
    return ids;
  }

  async ask<T>(
    model: string,
    system: string,
    input: object,
    schema: z.ZodType<T>,
  ): Promise<Reply<T>> {
    try {
      // No refusal fallback: another model answering would mix two AIs in one account.
      const reply = await this.client.messages.create({
        model,
        max_tokens: 8000,
        system,
        messages: [{ role: 'user', content: JSON.stringify(input) }],
        output_config: { format: zodOutputFormat(schema) },
      });
      if (reply.stop_reason === 'refusal')
        return failure('REFUSED', 'The AI refused to answer');
      if (reply.stop_reason !== 'end_turn')
        return failure(
          'BAD_ANSWER',
          `The answer stopped early: ${reply.stop_reason}`,
        );
      const text = reply.content
        .map((block) => (block.type === 'text' ? block.text : ''))
        .join('');
      return readAnswer(
        schema,
        text,
        reply.usage.input_tokens,
        reply.usage.output_tokens,
      );
    } catch (error) {
      if (!(error instanceof Anthropic.APIError)) throw error;
      return httpFailure(
        error.status as number | undefined,
        clean(error.message, this.connection.apiKey),
        error.error,
      );
    }
  }
}

function parseJson(text: string | null): unknown {
  try {
    // Some models wrap JSON in a code block.
    return JSON.parse(
      (text ?? '').replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, ''),
    );
  } catch {
    return null;
  }
}

export const createClient = (connection: Connection): LlmClient =>
  connection.kind === 'ANTHROPIC'
    ? new AnthropicClient(connection)
    : new OpenAiCompatibleClient(connection);
