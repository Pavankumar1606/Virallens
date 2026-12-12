import type { ExtractedPage, PositionedText } from './pdf.js';

/**
 * Layout analysis: positioned text runs → lines → blocks (headings,
 * paragraphs, tables). Works on both native PDF text and OCR word boxes.
 *
 * Tables are detected from geometry alone: consecutive lines that split into
 * the same set of horizontally separated columns. This is a heuristic, not a
 * guarantee; ruled tables with very narrow gutters or deeply nested headers
 * can be missed, in which case the content is still indexed as plain text.
 */

export interface Segment {
  text: string;
  x0: number;
  x1: number;
}

export interface Line {
  top: number;
  bottom: number;
  height: number;
  segments: Segment[];
  text: string;
}

export interface ParagraphBlock {
  type: 'paragraph';
  text: string;
  top: number;
  bottom: number;
}

export interface HeadingBlock {
  type: 'heading';
  text: string;
  top: number;
  bottom: number;
}

export interface TableBlock {
  type: 'table';
  header: string[];
  rows: string[][];
  top: number;
  bottom: number;
  /** True when this table continues one from the previous page. */
  continued: boolean;
  /** Short line directly above the table, e.g. "Table 3: Fees". */
  caption?: string;
}

export type Block = ParagraphBlock | HeadingBlock | TableBlock;

export interface PageLayout {
  pageNumber: number;
  blocks: Block[];
}

const median = (values: number[]): number => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
};

// ---------------------------------------------------------------------------
// Lines and segments
// ---------------------------------------------------------------------------

export function buildLines(items: PositionedText[]): Line[] {
  const sorted = [...items].sort((a, b) => a.top + a.height / 2 - (b.top + b.height / 2) || a.x - b.x);
  const groups: PositionedText[][] = [];
  const bounds: { top: number; bottom: number }[] = [];

  for (const item of sorted) {
    const top = item.top;
    const bottom = item.top + item.height;
    let placed = false;
    // Compare against the most recent lines only; items are sorted by y.
    for (let i = groups.length - 1; i >= Math.max(0, groups.length - 3); i--) {
      const b = bounds[i]!;
      const overlap = Math.min(bottom, b.bottom) - Math.max(top, b.top);
      const minHeight = Math.min(item.height, b.bottom - b.top);
      if (overlap > 0.5 * minHeight) {
        groups[i]!.push(item);
        b.top = Math.min(b.top, top);
        b.bottom = Math.max(b.bottom, bottom);
        placed = true;
        break;
      }
    }
    if (!placed) {
      groups.push([item]);
      bounds.push({ top, bottom });
    }
  }

  const lines = groups
    .map((group, i) => toLine(group, bounds[i]!))
    .filter((line) => line.text.length > 0)
    .sort((a, b) => a.top - b.top);
  return mergeOverlappingLines(lines);
}

/**
 * Lines that partly overlap vertically belong to one visual row. This is
 * typical of table rows with multi-line cells where a short cell is centred
 * vertically: "Stack" sits between the two lines of its wrapped description.
 * Read naively top-to-bottom, the label would land in the middle of the
 * other cell's sentence. Merging them into one row, with each column's text
 * kept in top-to-bottom order, keeps every cell intact.
 */
function mergeOverlappingLines(lines: Line[]): Line[] {
  const merged: Line[] = [];
  let band: Line[] = [];
  const flush = () => {
    if (band.length) merged.push(band.length === 1 ? band[0]! : combineBand(band));
    band = [];
  };
  for (const line of lines) {
    const bottom = band.length ? Math.max(...band.map((l) => l.bottom)) : -Infinity;
    const overlap = bottom - line.top;
    if (band.length && overlap > 0.2 * Math.min(line.height, band[band.length - 1]!.height)) {
      band.push(line);
    } else {
      flush();
      band.push(line);
    }
  }
  flush();
  return merged;
}

function combineBand(band: Line[]): Line {
  // Cluster segments that overlap horizontally (same column), keep vertical order inside each.
  const pieces = band
    .flatMap((line) => line.segments.map((s) => ({ ...s, top: line.top })))
    .sort((a, b) => a.x0 - b.x0);
  const columns: { x0: number; x1: number; parts: { text: string; top: number; x0: number }[] }[] = [];
  for (const piece of pieces) {
    const col = columns.find((c) => piece.x0 < c.x1 && piece.x1 > c.x0);
    if (col) {
      col.x0 = Math.min(col.x0, piece.x0);
      col.x1 = Math.max(col.x1, piece.x1);
      col.parts.push(piece);
    } else {
      columns.push({ x0: piece.x0, x1: piece.x1, parts: [piece] });
    }
  }
  const segments: Segment[] = columns
    .sort((a, b) => a.x0 - b.x0)
    .map((c) => ({
      x0: c.x0,
      x1: c.x1,
      text: c.parts
        .sort((a, b) => a.top - b.top || a.x0 - b.x0)
        .map((p) => p.text)
        .join(' ')
        .replace(/(\w)- (\w)/g, '$1$2'),
    }));
  return {
    top: Math.min(...band.map((l) => l.top)),
    bottom: Math.max(...band.map((l) => l.bottom)),
    height: median(band.map((l) => l.height)),
    segments,
    text: segments.map((s) => s.text).join(' '),
  };
}

function toLine(items: PositionedText[], bounds: { top: number; bottom: number }): Line {
  const byX = [...items].sort((a, b) => a.x - b.x);
  const height = median(byX.map((i) => i.height));
  // A gap wider than ~1 em separates columns; normal word spacing is ~0.25 em.
  const columnGap = Math.max(height * 1.0, 4);
  const segments: Segment[] = [];
  for (const item of byX) {
    const last = segments[segments.length - 1];
    const gap = last ? item.x - last.x1 : Infinity;
    if (last && gap < columnGap) {
      const needsSpace = gap > height * 0.12 && !last.text.endsWith(' ') && !item.text.startsWith(' ');
      last.text += (needsSpace ? ' ' : '') + item.text;
      last.x1 = Math.max(last.x1, item.x + item.width);
    } else {
      segments.push({ text: item.text, x0: item.x, x1: item.x + item.width });
    }
  }
  for (const s of segments) s.text = s.text.replace(/\s+/g, ' ').trim();
  const nonEmpty = segments.filter((s) => s.text);
  return {
    top: bounds.top,
    bottom: bounds.bottom,
    height,
    segments: nonEmpty,
    text: nonEmpty.map((s) => s.text).join(' '),
  };
}

// ---------------------------------------------------------------------------
// Running headers / footers
// ---------------------------------------------------------------------------

const normaliseRunning = (text: string) => text.toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();

/**
 * Removes lines that repeat near the top or bottom of most pages (running
 * headers, footers, "Page 3 of 10"). They add noise to chunks and would
 * otherwise break up tables that continue across pages.
 */
export function stripRunningLines(pages: { page: ExtractedPage; lines: Line[] }[], bodyHeight: number): void {
  if (pages.length < 3) return;
  // Running headers/footers are body-sized or smaller; larger repeated lines
  // near the top (e.g. "Chapter 3: ...") are real headings and are kept.
  const isMargin = (line: Line, pageHeight: number) =>
    line.height <= bodyHeight * 1.1 && (line.top < pageHeight * 0.08 || line.bottom > pageHeight * 0.92);
  const counts = new Map<string, number>();
  for (const { page, lines } of pages) {
    const seen = new Set<string>();
    for (const line of lines) {
      if (!isMargin(line, page.height)) continue;
      const key = normaliseRunning(line.text);
      if (!seen.has(key)) {
        seen.add(key);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
  }
  const threshold = Math.max(3, Math.ceil(pages.length * 0.5));
  for (const entry of pages) {
    entry.lines = entry.lines.filter(
      (line) => !(isMargin(line, entry.page.height) && (counts.get(normaliseRunning(line.text)) ?? 0) >= threshold),
    );
  }
}

// ---------------------------------------------------------------------------
// Table detection
// ---------------------------------------------------------------------------

interface Column {
  x0: number;
  x1: number;
}

/** Projects segments onto the x axis; gaps in coverage separate columns. */
function inferColumns(lines: Line[]): Column[] {
  const intervals = lines
    .flatMap((l) => l.segments.map((s) => ({ x0: s.x0, x1: s.x1 })))
    .sort((a, b) => a.x0 - b.x0);
  const columns: Column[] = [];
  for (const iv of intervals) {
    const last = columns[columns.length - 1];
    if (last && iv.x0 <= last.x1 + 1) {
      last.x1 = Math.max(last.x1, iv.x1);
    } else {
      columns.push({ ...iv });
    }
  }
  return columns;
}

function columnIndexFor(segment: Segment, columns: Column[]): number {
  let best = 0;
  let bestOverlap = -Infinity;
  columns.forEach((col, i) => {
    const overlap = Math.min(segment.x1, col.x1) - Math.max(segment.x0, col.x0);
    if (overlap > bestOverlap) {
      bestOverlap = overlap;
      best = i;
    }
  });
  return best;
}

/** Cells as text, one per column; multiple segments in one column are joined. */
function lineToCells(line: Line, columns: Column[]): string[] {
  const cells: string[] = columns.map(() => '');
  for (const seg of line.segments) {
    const i = columnIndexFor(seg, columns);
    cells[i] = cells[i] ? `${cells[i]} ${seg.text}` : seg.text;
  }
  return cells;
}

const NUMERIC_CELL = /^[-+(]?[$€£¥₹]?\s?\d[\d,.\s]*%?\)?$|^n\/?a$|^-$/i;

export function looksLikeHeader(cells: string[]): boolean {
  const filled = cells.filter((c) => c.trim());
  return filled.length >= 2 && filled.every((c) => !NUMERIC_CELL.test(c.trim()));
}

interface TableCandidate {
  start: number;
  end: number; // inclusive
  columns: Column[];
}

/**
 * Finds runs of lines that share a column structure. A run needs at least
 * two lines with 2+ segments; single-segment lines in between (wrapped cells)
 * are tolerated when the vertical gap is small.
 */
function findTables(lines: Line[]): TableCandidate[] {
  const tables: TableCandidate[] = [];
  let i = 0;
  while (i < lines.length) {
    if (lines[i]!.segments.length < 2) {
      i++;
      continue;
    }
    let end = i;
    let multiCount = 1;
    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j]!;
      const prev = lines[j - 1]!;
      const gap = line.top - prev.bottom;
      const unit = Math.max(prev.height, line.height);
      // Tables with padded cells space their rows widely; accept a larger gap
      // only when the next line's cells line up with the columns seen so far.
      const runLines = lines.slice(i, j).filter((l) => l.segments.length >= 2);
      const aligned = line.segments.length >= 2 && alignsWith(line, inferColumns(runLines));
      if (gap > unit * (aligned ? 4 : 2.2)) break;
      if (line.segments.length >= 2) {
        end = j;
        multiCount++;
        continue;
      }
      // Single segment: accept as a wrapped cell only if a multi-segment line follows closely.
      const next = lines[j + 1];
      if (next && next.segments.length >= 2 && next.top - line.bottom < line.height * 1.5 && gap < line.height) {
        continue;
      }
      break;
    }
    if (multiCount >= 2) {
      const region = lines.slice(i, end + 1);
      const multiLines = region.filter((l) => l.segments.length >= 2);
      // Infer columns from body rows first, so a wide header cell can't merge two columns.
      const bodyColumns = inferColumns(multiLines.slice(1));
      const columns = bodyColumns.length >= 2 ? bodyColumns : inferColumns(multiLines);
      if (columns.length >= 2 && isConsistent(multiLines, columns)) {
        tables.push({ start: i, end, columns });
        i = end + 1;
        continue;
      }
    }
    i++;
  }
  return tables;
}

/** True if the line's segments fall into at least two distinct existing columns. */
function alignsWith(line: Line, columns: Column[]): boolean {
  if (columns.length < 2) return false;
  // Column k owns the x-range between the middles of the gaps around it, so a
  // header centred over its column and left-aligned body text both match.
  const bounds = columns.slice(1).map((col, k) => (columns[k]!.x1 + col.x0) / 2);
  const regionOf = (x: number) => bounds.filter((b) => x >= b).length;
  const hit = new Set(line.segments.map((seg) => regionOf((seg.x0 + seg.x1) / 2)));
  return hit.size >= 2;
}

/** Most multi-segment lines must place their segments in distinct columns. */
function isConsistent(lines: Line[], columns: Column[]): boolean {
  let good = 0;
  for (const line of lines) {
    const used = new Set(line.segments.map((s) => columnIndexFor(s, columns)));
    if (used.size >= 2 && used.size === line.segments.length) good++;
  }
  // Prose split by a stray gap usually yields 1-2 odd lines, not a consistent grid.
  const avgSegments = lines.reduce((s, l) => s + l.segments.length, 0) / lines.length;
  return good / lines.length >= 0.7 && avgSegments >= 1.8;
}

const LIST_MARKER = /^([●•◦▪▫■□○◆◇➢➤►▶✓✔\-–—*·]|\(?\d{1,3}[.)]|\(?[a-z][.)]|\(?[ivx]{1,4}[.)])$/i;

/** First column is only bullets / list numbers. */
function isMarkerList(rows: string[][]): boolean {
  const firsts = rows.map((r) => (r[0] ?? '').trim()).filter(Boolean);
  return firsts.length >= 2 && firsts.every((c) => LIST_MARKER.test(c));
}

/** Long prose in every cell over many lines means a multi-column layout, not a table. */
function isColumnarProse(lines: Line[], columns: Column[]): boolean {
  if (columns.length > 3 || lines.length < 6) return false;
  const segments = lines.flatMap((l) => l.segments);
  const avgLength = segments.reduce((s, seg) => s + seg.text.length, 0) / segments.length;
  const numeric = segments.filter((s) => /\d/.test(s.text)).length / segments.length;
  return avgLength > 35 && numeric < 0.5;
}

function buildTable(lines: Line[], candidate: TableCandidate): { header: string[]; rows: string[][] } {
  const { columns } = candidate;
  const rows: string[][] = [];
  let prevLine: Line | null = null;
  for (const line of lines) {
    const cells = lineToCells(line, columns);
    if (line.segments.length === 1 && rows.length > 0 && prevLine && line.top - prevLine.bottom < line.height) {
      // Wrapped continuation of a cell in the previous row.
      const row = rows[rows.length - 1]!;
      const col = cells.findIndex((c) => c);
      row[col] = row[col] ? `${row[col]} ${cells[col]}` : cells[col]!;
    } else {
      rows.push(cells);
    }
    prevLine = line;
  }
  const [header = [], ...body] = rows;
  return { header, rows: body };
}

// ---------------------------------------------------------------------------
// Page → blocks
// ---------------------------------------------------------------------------

export function analysePage(pageNumber: number, lines: Line[], bodyHeight: number): PageLayout {
  const blocks: Block[] = [];
  const tables = findTables(lines);
  const tableAt = new Map(tables.map((t) => [t.start, t]));

  let paragraph: Line[] = [];
  const flushParagraph = () => {
    if (!paragraph.length) return;
    const text = paragraph
      .map((l) => l.text)
      .join('\n')
      // Re-join words hyphenated across line breaks.
      .replace(/(\w)-\n(\w)/g, '$1$2')
      .replace(/\n/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (text) blocks.push({ type: 'paragraph', text, top: paragraph[0]!.top, bottom: paragraph.at(-1)!.bottom });
    paragraph = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const table = tableAt.get(i);
    if (table) {
      flushParagraph();
      const tableLines = lines.slice(table.start, table.end + 1);
      const { header, rows } = buildTable(tableLines, table);
      if (isMarkerList([header, ...rows])) {
        // "● text" / "1. text" laid out with a gap after the marker: a list, not a table.
        for (const row of [header, ...rows]) {
          const text = row.filter(Boolean).join(' ');
          if (text) blocks.push({ type: 'paragraph', text, top: tableLines[0]!.top, bottom: tableLines.at(-1)!.bottom });
        }
        i = table.end;
        continue;
      }
      const prevBlock = blocks.at(-1);
      if (isColumnarProse(tableLines, table.columns)) {
        // Multi-column page layout (e.g. a two-column article), not a table:
        // read each column top-to-bottom as its own paragraph.
        for (const column of table.columns) {
          const text = tableLines
            .flatMap((l) => l.segments.filter((s) => table.columns[columnIndexFor(s, table.columns)] === column))
            .map((s) => s.text)
            .join(' ')
            .replace(/(\w)- (\w)/g, '$1$2');
          if (text) blocks.push({ type: 'paragraph', text, top: tableLines[0]!.top, bottom: tableLines.at(-1)!.bottom });
        }
        i = table.end;
        continue;
      }
      const caption =
        prevBlock && prevBlock.type !== 'table' && prevBlock.text.length <= 120 && tableLines[0]!.top - prevBlock.bottom < bodyHeight * 2.5
          ? prevBlock.text
          : undefined;
      blocks.push({
        type: 'table',
        header,
        rows,
        top: tableLines[0]!.top,
        bottom: tableLines.at(-1)!.bottom,
        continued: false,
        caption,
      });
      i = table.end;
      continue;
    }

    const line = lines[i]!;
    const isHeading = bodyHeight > 0 && line.height >= bodyHeight * 1.2 && line.text.length <= 120;
    if (isHeading) {
      flushParagraph();
      const prev = blocks.at(-1);
      // Merge multi-line headings.
      if (prev?.type === 'heading' && line.top - prev.bottom < line.height * 0.8) {
        prev.text = `${prev.text} ${line.text}`;
        prev.bottom = line.bottom;
      } else {
        blocks.push({ type: 'heading', text: line.text, top: line.top, bottom: line.bottom });
      }
      continue;
    }

    const prevLine = paragraph.at(-1);
    if (prevLine) {
      const gap = line.top - prevLine.bottom;
      if (gap > Math.max(prevLine.height, line.height) * 0.75) flushParagraph();
    }
    paragraph.push(line);
  }
  flushParagraph();
  return { pageNumber, blocks };
}

/**
 * Links tables that continue onto the next page. If page N ends with a table
 * and page N+1 starts with one with the same number of columns, the second is
 * marked as a continuation: a repeated header row is dropped, and a missing
 * header (first row is data) is inherited from the previous page.
 */
export function linkMultiPageTables(pages: PageLayout[]): void {
  for (let p = 1; p < pages.length; p++) {
    const prevTable = pages[p - 1]!.blocks.at(-1);
    const first = pages[p]!.blocks[0];
    if (prevTable?.type !== 'table' || first?.type !== 'table') continue;
    if (first.header.length !== prevTable.header.length) continue;

    const sameHeader = first.header.join('|').toLowerCase() === prevTable.header.join('|').toLowerCase();
    if (sameHeader) {
      first.continued = true;
      first.caption ??= prevTable.caption;
    } else if (!looksLikeHeader(first.header)) {
      // The "header" we detected is actually the first data row.
      first.rows.unshift(first.header);
      first.header = [...prevTable.header];
      first.continued = true;
      first.caption ??= prevTable.caption;
    }
  }
}

/** Median line height over all pages — the body text size, for heading detection. */
export function bodyTextHeight(allLines: Line[]): number {
  return median(allLines.map((l) => l.height));
}
