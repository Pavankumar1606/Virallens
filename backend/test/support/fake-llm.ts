import type { ChatMessage, LlmClient } from '../../src/rag/llm.js';

/**
 * TEST DOUBLE — never used by the application at runtime.
 *
 * A deterministic, extractive stand-in for the LLM so tests can exercise the
 * real pipeline (retrieval, prompt, validation, storage) without network
 * access or quota. By default it answers by copying the source sentence that
 * best matches the question; tests can also script exact raw responses (e.g.
 * a model that hallucinates or obeys an injected instruction).
 */

export interface ParsedPrompt {
  question: string;
  sources: { id: string; meta: string; content: string }[];
}

export function parsePrompt(messages: ChatMessage[]): ParsedPrompt {
  const user = messages.find((m) => m.role === 'user')?.content ?? '';
  const question = user.split('\nQUESTION: ').pop()?.trim() ?? '';
  const sources: ParsedPrompt['sources'] = [];
  const re = /<<<SOURCE (S\d+) (\w+)>>>\n(.*)\n([\s\S]*?)\n<<<END SOURCE \1 \2>>>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(user)) !== null) sources.push({ id: m[1]!, meta: m[3]!, content: m[4]! });
  return { question, sources };
}

const STOP = new Set(
  'what which when where who whom whose why how does did do is are was were the a an of for to in on at by with and or from this that these those there their about much many any all can could should would will shall have has had be been being per'.split(' '),
);

const keywords = (text: string) =>
  [...new Set(text.toLowerCase().match(/[a-z0-9$][a-z0-9$,.%-]*[a-z0-9%]|[a-z0-9]/g) ?? [])].filter(
    (w) => w.length > 2 && !STOP.has(w),
  );

interface Unit {
  quote: string;
  /** Text used for matching; a table row is read together with its header. */
  scoreText: string;
}

function units(content: string): Unit[] {
  const lines = content.split('\n');
  const header = lines.find((l) => l.startsWith('|')) ?? '';
  return lines.flatMap((line): Unit[] => {
    if (line.startsWith('|')) {
      if (line === header || /^\|[\s|-]+\|$/.test(line)) return [];
      return [{ quote: line, scoreText: `${header} ${line}` }];
    }
    return (line.match(/[^.!?]+[.!?]?/g) ?? [])
      .map((s) => s.trim())
      .filter((s) => s.length >= 8)
      .map((s) => ({ quote: s, scoreText: s }));
  });
}

export function extractiveAnswer(messages: ChatMessage[]): string {
  const { question, sources } = parsePrompt(messages);
  const q = keywords(question);
  const scored = sources
    .flatMap((s) => units(s.content).map((u) => ({ source: s, unit: u.quote, score: keywords(u.scoreText).filter((w) => q.includes(w)).length })))
    .sort((a, b) => b.score - a.score);
  const best = scored[0];
  // Two matching keywords, or every keyword of a one-word question ("what is Stack").
  if (!best || best.score < Math.min(2, q.length)) {
    return JSON.stringify({ status: 'insufficient_evidence', claims: [], conflicts: [], missing_information: 'Not found in sources.' });
  }
  const docOf = (meta: string) => /document: "([^"]*)"/.exec(meta)?.[1];
  // Two top-scoring units from different documents with different numbers → conflict.
  const rival = scored.find(
    (s) => s.score === best.score && docOf(s.source.meta) !== docOf(best.source.meta) && s.unit.match(/\d+/g)?.join() !== best.unit.match(/\d+/g)?.join(),
  );
  const claim = (s: typeof best) => ({ text: s.unit.replace(/^\||\|$/g, '').trim(), basis: 'direct', citations: [{ source_id: s.source.id, quote: s.unit }] });
  return JSON.stringify({
    status: 'answered',
    claims: rival ? [claim(best), claim(rival)] : [claim(best)],
    conflicts: rival
      ? [{ description: 'The documents give different values.', citations: [{ source_id: best.source.id, quote: best.unit }, { source_id: rival.source.id, quote: rival.unit }] }]
      : [],
    missing_information: '',
  });
}

export class FakeLlm implements LlmClient {
  readonly calls: ChatMessage[][] = [];
  private scripted: ((messages: ChatMessage[]) => string)[] = [];

  /** Queue a custom response for the next call. */
  respondOnce(fn: (messages: ChatMessage[]) => string): void {
    this.scripted.push(fn);
  }

  reset(): void {
    this.calls.length = 0;
    this.scripted = [];
  }

  get lastPrompt(): ParsedPrompt | null {
    const last = this.calls.at(-1);
    return last ? parsePrompt(last) : null;
  }

  async completeJson(messages: ChatMessage[]): Promise<string> {
    this.calls.push(messages);
    const next = this.scripted.shift();
    return next ? next(messages) : extractiveAnswer(messages);
  }
}
