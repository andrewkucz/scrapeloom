/**
 * A small OpenRouter chat-completions client (the OpenAI-compatible API),
 * with tool calling. Configured by `OPENROUTER_API_KEY` and `OPENROUTER_MODEL`;
 * AI features are off when either is missing.
 *
 * https://openrouter.ai/docs/api/reference/overview
 */

/** `OPENROUTER_BASE_URL` points it elsewhere (a gateway, a test double). */
const ENDPOINT = `${(process.env.OPENROUTER_BASE_URL ?? "https://openrouter.ai/api/v1").replace(/\/$/, "")}/chat/completions`;
/** Retries after 429/502/503, waiting at most this long each time. */
const MAX_RETRIES = 2;
const MAX_RETRY_WAIT_MS = 20_000;

export interface OpenRouterConfig {
  apiKey: string;
  model: string;
  maxTokens: number;
}

/** The configuration from the environment, or null when AI is not set up. */
export function openRouterConfig(): OpenRouterConfig | null {
  const apiKey = process.env.OPENROUTER_API_KEY?.trim();
  const model = process.env.OPENROUTER_MODEL?.trim();
  if (!apiKey || !model) return null;
  const maxTokens = Number(process.env.OPENROUTER_MAX_TOKENS);
  return {
    apiKey,
    model,
    maxTokens: Number.isInteger(maxTokens) && maxTokens > 0 ? maxTokens : 16_000,
  };
}

export interface TextPart {
  type: "text";
  text: string;
  /** Marks a cache breakpoint (Anthropic models; others cache prefixes on their own). */
  cache_control?: { type: "ephemeral" };
}

export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export type ChatMessage =
  | { role: "system"; content: string | TextPart[] }
  | { role: "user"; content: string | TextPart[] }
  | {
      role: "assistant";
      content: string | null;
      tool_calls?: ToolCall[];
      /** Echoed back as received, so reasoning models keep their thread across tool calls. */
      reasoning_details?: unknown;
    }
  | { role: "tool"; tool_call_id: string; content: string };

export interface ToolSpec {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface ChatUsage {
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  /** In credits (US dollars), as OpenRouter bills it. */
  cost: number;
}

export interface ChatResponse {
  message: Extract<ChatMessage, { role: "assistant" }>;
  finishReason: string | null;
  usage: ChatUsage;
  /** The model that answered (may differ from the one asked for, with routing). */
  model: string;
}

export type OpenRouterErrorCode =
  | "NOT_CONFIGURED"
  | "NO_CREDITS"
  | "RATE_LIMITED"
  | "UNAVAILABLE"
  | "BAD_REQUEST"
  | "AUTH"
  | "MODEL_ERROR";

export class OpenRouterError extends Error {
  readonly code: OpenRouterErrorCode;
  readonly status: number | undefined;
  constructor(code: OpenRouterErrorCode, message: string, status?: number) {
    super(message);
    this.name = "OpenRouterError";
    this.code = code;
    this.status = status;
  }
}

function codeFor(status: number): OpenRouterErrorCode {
  if (status === 401 || status === 403) return "AUTH";
  if (status === 402) return "NO_CREDITS";
  if (status === 429) return "RATE_LIMITED";
  if (status === 400 || status === 404 || status === 422) return "BAD_REQUEST";
  if (status >= 500) return "UNAVAILABLE";
  return "MODEL_ERROR";
}

const MESSAGES: Partial<Record<OpenRouterErrorCode, string>> = {
  AUTH: "OpenRouter rejected the API key (OPENROUTER_API_KEY).",
  NO_CREDITS: "The OpenRouter account is out of credits.",
  RATE_LIMITED: "OpenRouter is rate limiting requests. Try again in a minute.",
  UNAVAILABLE: "The model is unavailable right now. Try again shortly.",
};

interface RawError {
  code?: number | string;
  message?: string;
  metadata?: unknown;
}

function toError(status: number, error: RawError | undefined): OpenRouterError {
  const code = codeFor(typeof error?.code === "number" ? error.code : status);
  const known = MESSAGES[code];
  const detail = error?.message?.trim();
  const message = known
    ? `${known}${detail ? ` (${detail})` : ""}`
    : `The model request failed${detail ? `: ${detail}` : "."}`;
  return new OpenRouterError(code, message, status);
}

function retryWait(response: Response, attempt: number): number {
  const header = Number(response.headers.get("retry-after"));
  const wait = Number.isFinite(header) && header > 0 ? header * 1000 : 1000 * 2 ** attempt;
  return Math.min(wait, MAX_RETRY_WAIT_MS);
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });

const usesCacheControl = (model: string) => /^anthropic\/|claude/i.test(model);

/** Marks the last text part of the first system message as a cache breakpoint. */
function withCacheBreakpoint(messages: ChatMessage[]): ChatMessage[] {
  const index = messages.findIndex((message) => message.role === "system");
  if (index === -1) return messages;
  const system = messages[index] as Extract<ChatMessage, { role: "system" }>;
  const parts: TextPart[] =
    typeof system.content === "string" ? [{ type: "text", text: system.content }] : system.content;
  const marked = parts.map((part, i) =>
    i === parts.length - 1 ? { ...part, cache_control: { type: "ephemeral" as const } } : part,
  );
  return messages.map((message, i) =>
    i === index ? { role: "system", content: marked } : message,
  );
}

export async function chat(
  config: OpenRouterConfig,
  {
    messages,
    tools = [],
    responseFormat,
    signal,
  }: {
    messages: ChatMessage[];
    /** None: a plain completion (with `responseFormat`, a JSON answer). */
    tools?: ToolSpec[];
    /** A strict JSON Schema the answer must match (`{name, schema}`). */
    responseFormat?: { name: string; schema: Record<string, unknown> };
    signal: AbortSignal;
  },
): Promise<ChatResponse> {
  const body = JSON.stringify({
    model: config.model,
    messages: usesCacheControl(config.model) ? withCacheBreakpoint(messages) : messages,
    ...(tools.length ? { tools, tool_choice: "auto", parallel_tool_calls: true } : {}),
    ...(responseFormat
      ? {
          response_format: {
            type: "json_schema",
            json_schema: { name: responseFormat.name, strict: true, schema: responseFormat.schema },
          },
        }
      : {}),
    max_completion_tokens: config.maxTokens,
    // Only providers that support every parameter sent (tools and JSON schemas, above all).
    provider: { require_parameters: true },
  });

  for (let attempt = 0; ; attempt++) {
    let response: Response;
    try {
      response = await fetch(ENDPOINT, {
        method: "POST",
        headers: {
          authorization: `Bearer ${config.apiKey}`,
          "content-type": "application/json",
          "x-openrouter-title": "Scrape Weaver",
        },
        body,
        signal,
      });
    } catch (error) {
      signal.throwIfAborted();
      if (attempt < MAX_RETRIES) {
        await sleep(1000 * 2 ** attempt, signal);
        continue;
      }
      throw new OpenRouterError(
        "UNAVAILABLE",
        `Could not reach OpenRouter: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    const text = await response.text();
    let payload: {
      error?: RawError;
      model?: string;
      choices?: {
        finish_reason?: string | null;
        error?: RawError;
        message?: {
          content?: string | null;
          tool_calls?: ToolCall[];
          reasoning_details?: unknown;
        };
      }[];
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        cost?: number;
        prompt_tokens_details?: { cached_tokens?: number };
      };
    } = {};
    try {
      payload = JSON.parse(text) as typeof payload;
    } catch {
      // Not JSON: an HTML error page from a proxy, say.
    }

    if (!response.ok) {
      if ([429, 502, 503].includes(response.status) && attempt < MAX_RETRIES) {
        await sleep(retryWait(response, attempt), signal);
        continue;
      }
      throw toError(response.status, payload.error ?? { message: text.slice(0, 200) });
    }

    // Errors can arrive with a 200, at the top level or in the choice.
    const choice = payload.choices?.[0];
    const error = payload.error ?? choice?.error;
    if (error || !choice) {
      const status = typeof error?.code === "number" ? error.code : 502;
      if ([429, 502, 503].includes(status) && attempt < MAX_RETRIES) {
        await sleep(1000 * 2 ** attempt, signal);
        continue;
      }
      throw toError(status, error ?? { message: "The response had no choices." });
    }

    const usage = payload.usage ?? {};
    return {
      message: {
        role: "assistant",
        content: choice.message?.content ?? null,
        ...(choice.message?.tool_calls?.length ? { tool_calls: choice.message.tool_calls } : {}),
        ...(choice.message?.reasoning_details
          ? { reasoning_details: choice.message.reasoning_details }
          : {}),
      },
      finishReason: choice.finish_reason ?? null,
      usage: {
        promptTokens: usage.prompt_tokens ?? 0,
        completionTokens: usage.completion_tokens ?? 0,
        cachedTokens: usage.prompt_tokens_details?.cached_tokens ?? 0,
        cost: usage.cost ?? 0,
      },
      model: payload.model ?? config.model,
    };
  }
}
