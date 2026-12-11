#!/usr/bin/env node
/**
 * One command for local development: `npm run dev`.
 * Applies database migrations, then runs the API (with the ingestion worker)
 * and the Next.js app together. Ctrl+C stops both.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

if (!existsSync('.env')) {
  console.error('Missing .env — copy .env.example to .env and fill it in (see README → Local setup).');
  process.exit(1);
}

const migrate = spawnSync('npm', ['run', 'migrate', '-w', 'backend'], { stdio: 'inherit' });
if (migrate.status !== 0) {
  console.error('\nMigrations failed. Is Postgres running and DATABASE_URL correct?');
  process.exit(migrate.status ?? 1);
}

const processes = [
  { name: 'api', color: '\x1b[36m', args: ['run', 'dev', '-w', 'backend'] },
  { name: 'web', color: '\x1b[35m', args: ['run', 'dev', '-w', 'frontend'] },
].map(({ name, color, args }) => {
  // detached: each child leads its own process group, so stopping it also
  // stops the dev servers npm starts underneath (npm does not always forward signals).
  const child = spawn('npm', args, { stdio: ['ignore', 'pipe', 'pipe'], env: process.env, detached: true });
  const prefix = `${color}[${name}]\x1b[0m `;
  const pipe = (stream, out) =>
    stream.on('data', (chunk) => {
      for (const line of chunk.toString().split('\n')) if (line.trim()) out.write(prefix + line + '\n');
    });
  pipe(child.stdout, process.stdout);
  pipe(child.stderr, process.stderr);
  child.on('exit', (code) => {
    console.log(`${prefix}exited with code ${code}`);
    shutdown(code ?? 0);
  });
  return child;
});

let stopping = false;
function shutdown(code) {
  if (stopping) return;
  stopping = true;
  for (const p of processes) {
    try {
      process.kill(-p.pid, 'SIGTERM');
    } catch {
      /* already exited */
    }
  }
  setTimeout(() => process.exit(code), 500);
}
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

console.log('\nViralLens: web on http://localhost:3000 , API on http://localhost:4000\n');
