import type { PageLayout, TableBlock } from './layout.js';

export interface ChunkDraft {
  pageStart: number;
  pageEnd: number;
  kind: 'text' | 'table';
  section: string | null;
  /** Exact text shown to the model and to the user; quotes are verified against it. */
  content: string;
}

/**
 * Chunking strategy:
 *  - Chunks never cross page boundaries, so every citation maps to one page.
 *  - Text chunks are built from whole paragraphs (split by sentence only when
 *    a paragraph alone is too long), with a one-sentence overlap.
 *  - Tables are chunked by rows; every table chunk repeats the header row and
 *    caption, so each row stays attached to its column names.
 *  - The nearest heading is kept as the chunk's section for context.
 */
const TARGET_CHARS = 1000;
const MAX_CHARS = 1400;
const OVERLAP_MAX_CHARS = 200;

const splitSentences = (text: string): string[] =>
  text.match(/[^.!?]+(?:[.!?]+(?=\s|$)|$)/g)?.map((s) => s.trim()).filter(Boolean) ?? [text];

/** Splits one over-long piece of text into sentence-aligned parts. */
function splitLongText(text: string): string[] {
  if (text.length <= MAX_CHARS) return [text];
  const parts: string[] = [];
  let current = '';
  for (const sentence of splitSentences(text)) {
    // A single enormous "sentence" (e.g. a list without periods) is hard-split on spaces.
    const pieces = sentence.length > MAX_CHARS ? hardSplit(sentence) : [sentence];
    for (const piece of pieces) {
      if (current && current.length + piece.length + 1 > TARGET_CHARS) {
        parts.push(current);
        current = '';
      }
      current = current ? `${current} ${piece}` : piece;
    }
  }
  if (current) parts.push(current);
  return parts;
}

function hardSplit(text: string): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > TARGET_CHARS) {
    let cut = rest.lastIndexOf(' ', TARGET_CHARS);
    if (cut < TARGET_CHARS / 2) cut = TARGET_CHARS;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

const escapeCell = (cell: string) => cell.replace(/\|/g, '/').replace(/\s+/g, ' ').trim();
const tableRow = (cells: string[]) => `| ${cells.map(escapeCell).join(' | ')} |`;

function tableChunks(table: TableBlock, page: number, section: string | null): ChunkDraft[] {
  const title = table.caption ?? section ?? 'Table';
  const label = `${/^table\b/i.test(title) ? '' : 'Table: '}${title}${table.continued ? ' (continued from previous page)' : ''}`;
  const head = [label, tableRow(table.header), tableRow(table.header.map(() => '---'))].join('\n');
  const chunks: ChunkDraft[] = [];
  let rows: string[] = [];
  let size = head.length;
  const flush = () => {
    if (!rows.length) return;
    chunks.push({ pageStart: page, pageEnd: page, kind: 'table', section, content: `${head}\n${rows.join('\n')}` });
    rows = [];
    size = head.length;
  };
  for (const cells of table.rows) {
    const row = tableRow(cells);
    if (rows.length && size + row.length + 1 > TARGET_CHARS) flush();
    rows.push(row);
    size += row.length + 1;
  }
  flush();
  // A table with a header but no body rows is still worth indexing.
  if (!chunks.length && table.header.some((c) => c)) {
    chunks.push({ pageStart: page, pageEnd: page, kind: 'table', section, content: head });
  }
  return chunks;
}

export function chunkDocument(pages: PageLayout[]): ChunkDraft[] {
  const chunks: ChunkDraft[] = [];
  let section: string | null = null;

  for (const { pageNumber, blocks } of pages) {
    let buffer: string[] = [];
    let bufferLength = 0;
    let lastSentence = '';

    const flushText = () => {
      if (!buffer.length) return;
      const content = buffer.join('\n\n');
      chunks.push({ pageStart: pageNumber, pageEnd: pageNumber, kind: 'text', section, content });
      const sentences = splitSentences(buffer.at(-1)!);
      lastSentence = sentences.at(-1) ?? '';
      buffer = [];
      bufferLength = 0;
    };

    const addText = (text: string) => {
      for (const part of splitLongText(text)) {
        if (bufferLength && bufferLength + part.length > TARGET_CHARS) {
          flushText();
          // Overlap: carry the last sentence into the next chunk for context.
          if (lastSentence && lastSentence.length <= OVERLAP_MAX_CHARS) {
            buffer.push(lastSentence);
            bufferLength = lastSentence.length;
          }
        }
        buffer.push(part);
        bufferLength += part.length;
      }
    };

    for (const block of blocks) {
      if (block.type === 'heading') {
        flushText();
        lastSentence = '';
        section = block.text;
        // Headings are kept in the text so they can be quoted and searched.
        addText(block.text);
      } else if (block.type === 'paragraph') {
        addText(block.text);
      } else {
        flushText();
        lastSentence = '';
        chunks.push(...tableChunks(block, pageNumber, section));
      }
    }
    flushText();
  }

  // Drop chunks that are only a heading (e.g. a heading directly above a table,
  // whose chunks already carry it as their section).
  return chunks.filter((c) => c.content.replace(/\s/g, '').length >= 3 && c.content !== c.section);
}

/** Text given to the embedding model: content plus its document/section context. */
export function embeddingText(documentTitle: string, chunk: Pick<ChunkDraft, 'section' | 'content'>): string {
  const context = [`Document: ${documentTitle}`, chunk.section ? `Section: ${chunk.section}` : null]
    .filter(Boolean)
    .join('. ');
  return `${context}\n${chunk.content}`;
}
