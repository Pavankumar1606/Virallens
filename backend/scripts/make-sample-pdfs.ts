/**
 * Writes the test PDFs to ../samples so you can upload them by hand
 * (e.g. for the demo): `npm run samples`.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as pdfs from '../test/fixtures/pdfs.js';

const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../samples');
mkdirSync(out, { recursive: true });

const files: [string, Promise<Buffer> | Buffer][] = [
  ['contract-v1 ($10,000).pdf', pdfs.contractPdf('$10,000', 'v1')],
  ['contract-v2 ($15,000).pdf', pdfs.contractPdf('$15,000', 'v2')],
  ['Q3 procurement report (tables).pdf', pdfs.tablesPdf()],
  ['Staff leave register (3-page table).pdf', pdfs.multiPageTablePdf()],
  ['Warehouse inspection (scanned).pdf', pdfs.scannedPdf()],
  ['Operations manual (120 pages).pdf', pdfs.largePdf(120, 87)],
  ['Supplier notes (prompt injection).pdf', pdfs.injectionPdf()],
  ['Remote work policy 2023.pdf', pdfs.policyPdf('Northwind', 2)],
  ['Remote work policy 2024.pdf', pdfs.policyPdf('Northwind', 3)],
  ['Blank page (fails processing).pdf', pdfs.blankPdf()],
];

for (const [name, data] of files) {
  writeFileSync(path.join(out, name), await data);
  console.log(`wrote samples/${name}`);
}
