import { z } from 'zod';
import type { AbstainPayload, AnswerClaim, AnswerConflict, AnswerPayload, Citation } from '../chat/types.js';
import { looksLikeInstructions, type PromptSource } from './prompt.js';

/**
 * Deterministic answer validation. The model's output is not trusted: every
 * claim is kept only if
 *   - it cites a source that was actually provided,
 *   - its quote really occurs in that source (after whitespace/punctuation
 *     normalisation), and
 *   - for "direct" claims, every number in the claim appears in the cited
 *     sources.
 * Claims that fail are removed. If nothing survives, the answer becomes an
 * abstention. This catches invented quotes, wrong source ids and invented
 * figures; it cannot prove that a paraphrase is a faithful reading, which is
 * why the quote is shown next to every claim.
 */

const citationSchema = z.object({
  source_id: z.string(),
  quote: z.string(),
});

const modelOutputSchema = z.object({
  status: z.enum(['answered', 'insufficient_evidence']).catch('answered'),
  claims: z
    .array(
      z.object({
        text: z.string(),
        basis: z.enum(['direct', 'interpretation']).catch('direct'),
        citations: z.array(citationSchema).catch([]),
      }),
    )
    .catch([]),
  conflicts: z
    .array(z.object({ description: z.string(), citations: z.array(citationSchema).catch([]) }))
    .catch([]),
  missing_information: z.string().nullish().catch(null),
});

export type ModelOutput = z.infer<typeof modelOutputSchema>;

/** Parses the model's text, tolerating code fences or prose around the JSON. */
export function parseModelOutput(raw: string): ModelOutput | null {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    const parsed = modelOutputSchema.safeParse(JSON.parse(raw.slice(start, end + 1)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function normalizeForMatch(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[‘’‚‛′]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[‐-―−]/g, '-')
    .replace(/\|/g, ' ')
    .replace(/(^|\s)-{3,}(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const stripEdgePunctuation = (s: string) => s.replace(/^[\s"'“”‘’.,;:]+|[\s"'“”‘’.,;:]+$/g, '');

/** True if the quote (or each "..."-separated fragment of it) occurs in the source. */
export function quoteOccursIn(quote: string, source: string): boolean {
  const haystack = normalizeForMatch(source);
  const fragments = quote
    .split(/\.{3}|…/)
    .map((f) => stripEdgePunctuation(normalizeForMatch(f)))
    .filter((f) => f.length > 0);
  if (!fragments.length) return false;
  // Very short quotes ("yes", "$5") are not meaningful evidence.
  if (fragments.join(' ').length < 8) return false;
  return fragments.every((f) => haystack.includes(f));
}

/** Numbers in a claim, normalised (thousands separators removed). Ignores source ids like S2. */
export function extractNumbers(text: string): string[] {
  const cleaned = text.replace(/\[?\bS\d+\b\]?/g, ' ');
  const matches = cleaned.match(/\d[\d,]*(?:\.\d+)?/g) ?? [];
  return matches.map((m) => m.replace(/,/g, '').replace(/\.0+$/, '').replace(/^0+(?=\d)/, ''));
}

function numbersSupported(claimText: string, evidence: string[]): boolean {
  const available = new Set(evidence.flatMap(extractNumbers));
  return extractNumbers(claimText).every((n) => available.has(n));
}

const stripSourceMarkers = (text: string) =>
  text
    .replace(/\s*[\[(]\s*S\d+(?:\s*,\s*S\d+)*\s*[\])]/g, '')
    .replace(/\s+([.,;:])/g, '$1')
    .trim();

export type ValidationResult =
  | { kind: 'answer'; payload: AnswerPayload }
  | { kind: 'abstained'; payload: AbstainPayload };

export function validateAnswer(output: ModelOutput, sources: PromptSource[], searchedDocuments: number): ValidationResult {
  const byId = new Map(sources.map((s) => [s.sourceId.toUpperCase(), s]));
  const citations: Citation[] = [];
  const citationKey = new Map<string, number>();

  type Match = { source: PromptSource; quote: string };

  /** Keeps only references to provided sources whose quote really occurs in them. */
  const match = (refs: { source_id: string; quote: string }[]): Match[] =>
    refs.flatMap((ref) => {
      const source = byId.get(ref.source_id.trim().toUpperCase());
      return source && quoteOccursIn(ref.quote, source.chunk.content) ? [{ source, quote: ref.quote.trim() }] : [];
    });

  /** Registers verified matches as numbered citations (deduplicated). */
  const register = (matches: Match[]): number[] => {
    const ids: number[] = [];
    for (const { source, quote } of matches) {
      const key = `${source.sourceId}::${normalizeForMatch(quote)}`;
      let id = citationKey.get(key);
      if (id === undefined) {
        id = citations.length + 1;
        citationKey.set(key, id);
        const c = source.chunk;
        citations.push({
          id,
          chunkId: c.chunkId,
          documentId: c.documentId,
          versionId: c.versionId,
          versionNumber: c.versionNumber,
          documentTitle: c.documentTitle,
          pageStart: c.pageStart,
          pageEnd: c.pageEnd,
          kind: c.kind,
          quote,
          snippet: c.content,
          instructionLike: looksLikeInstructions(c.content),
          status: 'current',
        });
      }
      if (!ids.includes(id)) ids.push(id);
    }
    return ids;
  };

  const claims: AnswerClaim[] = [];
  let removed = 0;
  for (const claim of output.claims) {
    const text = stripSourceMarkers(claim.text);
    if (!text) continue;
    const matches = match(claim.citations);
    const evidence = matches.map((m) => m.source.chunk.content);
    const supported = matches.length > 0 && (claim.basis === 'interpretation' || numbersSupported(text, evidence));
    if (!supported) {
      removed++;
      continue;
    }
    claims.push({ text, basis: claim.basis, citationIds: register(matches) });
  }

  const conflicts: AnswerConflict[] = [];
  for (const conflict of output.conflicts) {
    const matches = match(conflict.citations);
    // A conflict needs evidence from at least two different passages.
    const passages = new Set(matches.map((m) => m.source.chunk.chunkId));
    if (passages.size >= 2) {
      conflicts.push({ description: stripSourceMarkers(conflict.description), citationIds: register(matches) });
    }
  }

  const missing = output.missing_information?.trim() || null;

  if (!claims.length) {
    return {
      kind: 'abstained',
      payload: {
        kind: 'abstained',
        reason: output.status === 'insufficient_evidence' || !output.claims.length ? 'model_insufficient_evidence' : 'validation_failed',
        missingInformation: missing,
        searchedDocuments,
      },
    };
  }

  // Keep only citations still referenced, renumbered in order of appearance.
  const used = [...new Set([...claims.flatMap((c) => c.citationIds), ...conflicts.flatMap((c) => c.citationIds)])];
  const renumber = new Map(used.map((oldId, i) => [oldId, i + 1]));
  const finalCitations = used.map((oldId) => ({ ...citations[oldId - 1]!, id: renumber.get(oldId)! }));
  const remap = (ids: number[]) => ids.map((id) => renumber.get(id)!);

  return {
    kind: 'answer',
    payload: {
      kind: 'answer',
      claims: claims.map((c) => ({ ...c, citationIds: remap(c.citationIds) })),
      conflicts: conflicts.map((c) => ({ ...c, citationIds: remap(c.citationIds) })),
      citations: finalCitations,
      missingInformation: missing,
      removedClaims: removed,
    },
  };
}

/** Plain-text version of an answer, stored as the message content. */
export function renderAnswerText(payload: AnswerPayload): string {
  const body = payload.claims.map((c) => `${c.text} ${c.citationIds.map((id) => `[${id}]`).join('')}`).join('\n\n');
  const conflicts = payload.conflicts.length
    ? `\n\nConflicting sources:\n${payload.conflicts.map((c) => `- ${c.description} ${c.citationIds.map((id) => `[${id}]`).join('')}`).join('\n')}`
    : '';
  return body + conflicts;
}
