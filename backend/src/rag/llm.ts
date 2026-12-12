import { config } from '../config.js';
import { AppError, serviceUnavailable } from '../lib/errors.js';
import { logger } from '../lib/logger.js';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/** The only capability the RAG pipeline needs from a model: messages in, JSON text out. */
export interface LlmClient {
  completeJson(messages: ChatMessage[]): Promise<string>;
}

/**
 * Client for any OpenAI-compatible /chat/completions endpoint: Groq (default,
 * free tier), Ollama (fully local), OpenRouter, etc. No tools or functions are
 * ever passed to the model, so nothing in a document can trigger an action.
 */
export class OpenAiCompatibleClient implements LlmClient {
  constructor(
    private readonly baseUrl = config.LLM_BASE_URL,
    private readonly apiKey = config.LLM_API_KEY,
    private readonly model = config.LLM_MODEL,
  ) {}

  async completeJson(messages: ChatMessage[]): Promise<string> {
    const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1|host\.docker\.internal|ollama)(:|\/)/.test(this.baseUrl);
    if (!this.apiKey && !isLocal) {
      throw serviceUnavailable('The AI model is not configured (LLM_API_KEY is missing). See the README.');
    }
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {}),
        },
        body: JSON.stringify({
          model: this.model,
          messages,
          temperature: 0,
          max_tokens: 1500,
          response_format: { type: 'json_object' },
        }),
        signal: AbortSignal.timeout(config.LLM_TIMEOUT_MS),
      });
    } catch (err) {
      logger.warn({ err: (err as Error).message }, 'LLM request failed');
      throw serviceUnavailable('The AI model could not be reached. Please try again.');
    }

    if (response.status === 429) {
      throw new AppError(503, 'rate_limited', "The AI provider's free-tier rate limit was reached. Wait a minute and try again.");
    }
    if (!response.ok) {
      // Log only the status, the URL called and the provider's error code/type.
      // Never the message body: it can echo the prompt, which contains document text.
      const errorBody = (await response.json().catch(() => null)) as { error?: { code?: unknown; type?: unknown } } | null;
      logger.warn(
        {
          status: response.status,
          url: `${this.baseUrl.replace(/\/$/, '')}/chat/completions`,
          model: this.model,
          providerCode: typeof errorBody?.error?.code === 'string' ? errorBody.error.code : undefined,
          providerType: typeof errorBody?.error?.type === 'string' ? errorBody.error.type : undefined,
        },
        'LLM provider returned an error',
      );
      throw new AppError(502, 'llm_error', 'The AI model returned an error. Please try again.');
    }
    const body = (await response.json()) as { choices?: { message?: { content?: string } }[] };
    const content = body.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || !content.trim()) {
      throw new AppError(502, 'llm_error', 'The AI model returned an empty response.');
    }
    return content;
  }
}