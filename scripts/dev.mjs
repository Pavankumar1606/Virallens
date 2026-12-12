#!/usr/bin/env node
/**
 * One command for local development: `npm run dev`.
 * Applies database migrations, then runs the API (with the ingestion worker)
 * and the Next.js app together. Ctrl+C stops both. Works on Windows, macOS, Linux.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

const isWindows = process.platform === 'win32';
// On Windows npm is npm.cmd, which Node can only start through a shell.
const npmOptions = { shell: isWindows, env: process.env };

if (!existsSync('.env')) {
  console.error('Missing .env — copy .env.example to .env and fill it in (see README → Local setup).');
  process.exit(1);
}

const migrate = spawnSync('npm', ['run', 'migrate', '-w', 'backend'], { ...npmOptions, stdio: 'inherit' });
if (migrate.error) {
  console.error(`\nCould not start npm: ${migrate.error.message}`);
  process.exit(1);
}
if (migrate.status !== 0) {
  console.error('\nMigrations failed (see the error above). Check DATABASE_URL in .env and that the database is reachable.');
  process.exit(migrate.status ?? 1);
}

const processes = [
  { name: 'api', color: '\x1b[36m', args: ['run', 'dev', '-w', 'backend'] },
  { name: 'web', color: '\x1b[35m', args: ['run', 'dev', '-w', 'frontend'] },
].map(({ name, color, args }) => {
  // On macOS/Linux each child leads its own process group so stopping it also
  // stops the dev servers npm starts underneath (npm does not always forward signals).
  const child = spawn('npm', args, { ...npmOptions, stdio: ['ignore', 'pipe', 'pipe'], detached: !isWindows });
  const prefix = `${color}[${name}]\x1b[0m `;
  const pipe = (stream, out) =>
    stream.on('data', (chunk) => {
      for (const line of chunk.toString().split('\n')) if (line.trim()) out.write(prefix + line + '\n');
    });
  pipe(child.stdout, process.stdout);
  pipe(child.stderr, process.stderr);
  child.on('error', (err) => console.error(`${prefix}could not start: ${err.message}`));
  child.on('exit', (code) => {
    console.log(`${prefix}exited with code ${code}`);
    shutdown(code ?? 0);
  });
  return child;
});

function stop(child) {
  if (child.exitCode !== null || !child.pid) return;
  try {
    if (isWindows) {
      // Kill the whole tree (npm → node → dev server).
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      process.kill(-child.pid, 'SIGTERM');
    }
  } catch {
    /* already exited */
  }
}

let stopping = false;
function shutdown(code) {
  if (stopping) return;
  stopping = true;
  for (const p of processes) stop(p);
  setTimeout(() => process.exit(code), 500);
}
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

console.log('\nViralLens: web on http://localhost:3000 , API on http://localhost:4000\n');