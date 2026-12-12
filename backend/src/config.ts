import { z } from 'zod';

/**
 * All runtime configuration comes from environment variables and is validated
 * once at startup. Nothing secret has a default value.
 */
const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  DATABASE_SSL: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
   /** Origin(s) of the web app for the CSRF origin check; comma-separated if several. */
  FRONTEND_ORIGIN: z.string().min(1).default('http://localhost:3000'),
  SESSION_TTL_HOURS: z.coerce.number().int().positive().default(24 * 7),
  COOKIE_SECURE: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === 'true')),

  // LLM — any OpenAI-compatible chat completions endpoint (Groq, Ollama, OpenRouter...)
  LLM_BASE_URL: z.string().url().default('https://api.groq.com/openai/v1'),
  LLM_API_KEY: z.string().default(''),
  LLM_MODEL: z.string().default('llama-3.3-70b-versatile'),
  LLM_TIMEOUT_MS: z.coerce.number().int().positive().default(60_000),

  // Embeddings — run locally with transformers.js
  EMBEDDING_MODEL: z.string().default('Xenova/all-MiniLM-L6-v2'),
  EMBEDDING_DIM: z.coerce.number().int().positive().default(384),
  /** Optional directory holding pre-downloaded models (offline use). */
  EMBEDDING_LOCAL_MODEL_PATH: z.string().optional(),
  EMBEDDING_CACHE_DIR: z.string().default('.model-cache'),

  // Upload and processing limits
  MAX_UPLOAD_MB: z.coerce.number().positive().default(25),
  MAX_PAGES: z.coerce.number().int().positive().default(500),
  MAX_OCR_PAGES: z.coerce.number().int().positive().default(60),
  MAX_DOCUMENTS_PER_USER: z.coerce.number().int().positive().default(50),
  MAX_STORAGE_MB_PER_USER: z.coerce.number().positive().default(150),
  PROCESSING_TIMEOUT_MS: z.coerce.number().int().positive().default(15 * 60_000),

  // Retrieval tuning
  RETRIEVAL_TOP_K: z.coerce.number().int().positive().default(8),
  RETRIEVAL_MIN_SIMILARITY: z.coerce.number().min(-1).max(1).default(0.3),

  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /** Disable the in-process ingestion worker (tests drive it explicitly). */
  WORKER_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
});

export type Config = z.infer<typeof envSchema>;

function loadConfig(): Config {
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  return parsed.data;
}

export const config: Config = loadConfig();

export const isProduction = config.NODE_ENV === 'production';
export const cookieSecure = config.COOKIE_SECURE ?? isProduction;
