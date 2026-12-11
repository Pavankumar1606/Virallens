import { AppError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import type { Db } from '../db/pool.js';
import type { ChatMessage, LlmClient } from './llm.js';
import { buildMessages, type HistoryTurn, type PromptSource } from './prompt.js';
import { retrieve, type RetrievedChunk } from './retrieval.js';
import { parseModelOutput, validateAnswer, type ValidationResult } from './validate.js';

export interface AnswerResult {
  result: ValidationResult;
  retrieved: RetrievedChunk[];
}

async function countReadyDocuments(db: Db, userId: string): Promise<number> {
  const { rows } = await db.query<{ n: string }>(
    `SELECT count(*) AS n FROM documents WHERE user_id = $1 AND status = 'ready'`,
    [userId],
  );
  return Number(rows[0]!.n);
}

const REFERENCE_WORDS =
  /\b(it|its|it's|they|them|their|that|those|this|these|he|she|him|his|her|same|above|previous|earlier|former|latter|one|ones|also|else|instead|what about|how about)\b/i;

/**
 * Only short questions that refer back to something ("and its price?",
 * "what about the second one?") are searched together with the previous
 * question. A new, self-contained question is searched on its own, so an
 * earlier topic cannot pull unrelated passages past the relevance gate.
 */
export function isFollowUp(question: string): boolean {
  const words = question.trim().split(/\s+/).length;
  return words <= 14 && (REFERENCE_WORDS.test(question) || /^(and|but|or|so)\b/i.test(question.trim()));
}

async function generate(llm: LlmClient, messages: ChatMessage[]) {
  const first = await llm.completeJson(messages);
  const parsed = parseModelOutput(first);
  if (parsed) return parsed;
  logger.warn('model returned invalid JSON; retrying once');
  const retry = await llm.completeJson([
    ...messages,
    { role: 'assistant', content: first.slice(0, 2000) },
    { role: 'user', content: 'That was not valid JSON in the required shape. Reply again with only the JSON object.' },
  ]);
  const reparsed = parseModelOutput(retry);
  if (!reparsed) throw new AppError(502, 'llm_error', 'The AI model did not return a usable answer. Please try again.');
  return reparsed;
}

/**
 * The RAG pipeline for one question:
 * retrieve (owner + active versions only) → relevance gate → grounded prompt
 * → model → deterministic validation. The model is not called at all when
 * no passage passes the relevance gate.
 */
export async function answerQuestion(
  db: Db,
  llm: LlmClient,
  userId: string,
  question: string,
  history: HistoryTurn[],
): Promise<AnswerResult> {
  const readyDocuments = await countReadyDocuments(db, userId);
  if (readyDocuments === 0) {
    return {
      retrieved: [],
      result: { kind: 'abstained', payload: { kind: 'abstained', reason: 'no_documents', missingInformation: null, searchedDocuments: 0 } },
    };
  }

  const previousQuestion = [...history].reverse().find((t) => t.role === 'user')?.content ?? null;
  const retrieved = await retrieve(db, userId, question, isFollowUp(question) ? previousQuestion : null);
  if (!retrieved.length) {
    return {
      retrieved,
      result: {
        kind: 'abstained',
        payload: { kind: 'abstained', reason: 'no_relevant_passages', missingInformation: null, searchedDocuments: readyDocuments },
      },
    };
  }

  const sources: PromptSource[] = retrieved.map((chunk, i) => ({ sourceId: `S${i + 1}`, chunk }));
  const output = await generate(llm, buildMessages(question, sources, history));
  const result = validateAnswer(output, sources, readyDocuments);
  if (result.kind === 'answer' && result.payload.removedClaims > 0) {
    logger.info({ removed: result.payload.removedClaims }, 'validation removed unsupported claims');
  }
  return { result, retrieved };
}
