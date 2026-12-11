import { Router, type Request } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { currentUserId } from '../auth/middleware.js';
import { ask, deleteConversation, getConversation, listConversations } from '../chat/service.js';
import { config } from '../config.js';
import type { LlmClient } from '../rag/llm.js';
import { notFound } from '../lib/errors.js';
import { isUuid, parse } from '../lib/validate.js';

const askSchema = z.object({
  conversationId: z.uuid().optional(),
  question: z.string().trim().min(2, 'Type a question.').max(2000, 'Questions are limited to 2000 characters.'),
});

function conversationId(req: Request): string {
  const id = req.params.id;
  if (!isUuid(id)) throw notFound('Conversation');
  return id;
}

export function chatRouter(llm: LlmClient): Router {
  const router = Router();

  // Protects the free-tier LLM quota from a single user.
  const askLimiter = rateLimit({
    windowMs: 60_000,
    limit: config.NODE_ENV === 'test' ? 1000 : 15,
    keyGenerator: (req) => req.auth?.userId ?? 'anonymous',
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: { code: 'rate_limited', message: 'You are asking questions too quickly. Please wait a moment.' } },
  });

  router.post('/ask', askLimiter, async (req, res) => {
    const input = parse(askSchema, req.body);
    res.json(await ask(currentUserId(req), llm, input));
  });

  router.get('/conversations', async (req, res) => {
    res.json({ conversations: await listConversations(currentUserId(req)) });
  });

  router.get('/conversations/:id', async (req, res) => {
    res.json(await getConversation(currentUserId(req), conversationId(req)));
  });

  router.delete('/conversations/:id', async (req, res) => {
    await deleteConversation(currentUserId(req), conversationId(req));
    res.status(204).end();
  });

  return router;
}
