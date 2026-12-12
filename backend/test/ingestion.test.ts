import { afterAll, describe, expect, it } from 'vitest';
import { chunkDocument } from '../src/ingestion/chunker.js';
import { extractPdf } from '../src/ingestion/extract.js';
import { terminateOcr } from '../src/ingestion/ocr.js';
import type { TableBlock } from '../src/ingestion/layout.js';
import { briefLikePdf, contractPdf, largePdf, multiPageTablePdf, scannedPdf, tablesPdf } from './fixtures/pdfs.js';

const tablesOf = (pages: Awaited<ReturnType<typeof extractPdf>>['pages']) =>
  pages.flatMap((p) => p.blocks.filter((b): b is TableBlock => b.type === 'table').map((t) => ({ page: p.pageNumber, table: t })));

describe('PDF extraction', () => {
  afterAll(terminateOcr);

  it('extracts plain text with page numbers', async () => {
    const { pages, notes } = await extractPdf(await contractPdf('$10,000', 'v1'));
    expect(notes.pageCount).toBe(1);
    expect(notes.ocrPages).toEqual([]);
    const chunks = chunkDocument(pages);
    expect(chunks.every((c) => c.pageStart === 1)).toBe(true);
    expect(chunks.map((c) => c.content).join('\n')).toContain('The contract amount is $10,000.');
  });

  it('extracts multiple tables with headers, exact cell values and no mixing between rows or columns', async () => {
    const { pages, notes } = await extractPdf(await tablesPdf());
    expect(notes.tableCount).toBe(2);
    const [purchases, milestones] = tablesOf(pages).map((t) => t.table);
    expect(purchases!.header).toEqual(['Item', 'Quantity', 'Unit Price', 'Total']);
    expect(purchases!.rows).toEqual([
      ['Laptop Pro 14', '25', '$1,450.00', '$36,250.00'],
      ['Docking Station', '25', '$189.99', '$4,749.75'],
      ['27-inch Monitor', '40', '$312.50', '$12,500.00'],
      ['Ergonomic Chair', '12', '$420.00', '$5,040.00'],
    ]);
    expect(purchases!.caption).toBe('Table 1: Hardware purchases');
    expect(milestones!.header).toEqual(['Milestone', 'Due Date', 'Completion']);
    expect(milestones!.rows).toContainEqual(['Second delivery', '2024-09-20', '65%']);

    // Mixed content: the paragraphs around the tables are kept as text.
    const chunks = chunkDocument(pages);
    expect(chunks.some((c) => c.kind === 'text' && c.content.includes('supplier shortage of 27-inch panels'))).toBe(true);
    const tableChunk = chunks.find((c) => c.kind === 'table' && c.content.includes('Docking Station'))!;
    expect(tableChunk.content).toContain('| Item | Quantity | Unit Price | Total |');
    expect(tableChunk.content).toContain('| Docking Station | 25 | $189.99 | $4,749.75 |');
  });

  it('follows a table across pages, with and without a repeated header, and drops running footers', async () => {
    const { pages } = await extractPdf(await multiPageTablePdf());
    const tables = tablesOf(pages);
    expect(tables.map((t) => t.page)).toEqual([1, 2, 3]);
    const allRows = tables.flatMap((t) => t.table.rows);
    expect(allRows).toHaveLength(75);
    expect(allRows.map((r) => r[0])).toEqual(Array.from({ length: 75 }, (_, i) => `EMP-${String(i + 1).padStart(4, '0')}`));
    for (const { table } of tables) expect(table.header).toEqual(['Employee ID', 'Department', 'Annual Leave Days']);
    expect(tables[1]!.table.continued).toBe(true);
    expect(tables[2]!.table.continued).toBe(true);
    // Page 3 had no header row: its first data row must not be mistaken for one.
    expect(tables[2]!.table.rows[0]).toEqual(['EMP-0061', 'Engineering', '25']);

    const chunks = chunkDocument(pages);
    const page3 = chunks.filter((c) => c.pageStart === 3);
    expect(page3.every((c) => c.content.includes('| Employee ID | Department | Annual Leave Days |'))).toBe(true);
    expect(chunks.some((c) => c.content.includes('Staff Leave Register - Page'))).toBe(false);
  });

  it('reads padded key/value tables with multi-line cells and centred labels, and keeps bullet lists as lists', async () => {
    const { pages } = await extractPdf(await briefLikePdf());
    const [table] = tablesOf(pages);
    expect(table!.table.header).toEqual(['Item', 'Details']);
    expect(table!.table.rows).toEqual([
      ['Deadline', '48 hours from receiving this brief'],
      ['Stack', 'TypeScript throughout: a Next.js and Tailwind CSS frontend, an Express backend. Everything else is your choice'],
      ['AI tools', 'Expected. Use Claude Code, Cursor or anything else'],
    ]);
    const chunks = chunkDocument(pages);
    const text = chunks.map((c) => c.content).join('\n');
    // The label must not end up inside the sentence it labels.
    expect(text).not.toContain('Express Stack backend');
    // Bullet items stay whole and are not turned into a "● | text" table.
    expect(text).toContain('• README: how to run it, how it works, the decisions and trade-offs you made, what you chose not to build and why, and the biggest risks you see in this product.');
    expect(tablesOf(pages)).toHaveLength(1);
  });

  it('OCRs a scanned page (no text layer), including its table', async () => {
    const { pages, notes } = await extractPdf(await scannedPdf());
    expect(notes.ocrPages).toEqual([1]);
    const text = chunkDocument(pages).map((c) => c.content).join('\n');
    expect(text).toContain('Maria Okafor');
    expect(text).toContain('12 March 2024');
    const [ocrTable] = tablesOf(pages);
    expect(ocrTable!.table.header).toEqual(['Area', 'Rating']);
    expect(ocrTable!.table.rows).toContainEqual(['Cold Storage', 'Poor']);
  });

  it('handles a long document and keeps page numbers exact', async () => {
    const started = Date.now();
    const { pages, notes } = await extractPdf(await largePdf(120, 87));
    expect(notes.pageCount).toBe(120);
    const chunks = chunkDocument(pages);
    const fact = chunks.filter((c) => c.content.includes('Rotterdam'));
    expect(fact).toHaveLength(1);
    expect(fact[0]!.pageStart).toBe(87);
    expect(fact[0]!.section).toBe('Chapter 87: Operations Manual');
    expect(new Set(chunks.map((c) => c.pageStart)).size).toBe(120);
    expect(Date.now() - started).toBeLessThan(30_000);
  });
});
