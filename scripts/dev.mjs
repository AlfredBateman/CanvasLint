// Starts the three watch builds (main, content, inject) as child processes.
// Runs `node vite.js` directly so it works on Windows cmd.exe and Git Bash alike.
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const vite = fileURLToPath(new URL('../node_modules/vite/bin/vite.js', import.meta.url));

// The dev builds don't empty dist/ (they'd delete each other's output), so do it once here.
rmSync(`${root}dist`, { recursive: true, force: true });

const configs = [[], ['-c', 'vite.config.content.ts'], ['-c', 'vite.config.inject.ts']];
const children = configs.map((c) =>
  spawn(process.execPath, [vite, 'build', ...c, '--watch', '--mode', 'development'], {
    cwd: root,
    stdio: 'inherit',
  }),
);

const stop = (code) => {
  children.forEach((c) => c.kill());
  process.exit(code);
};
children.forEach((c) => c.on('exit', (code) => stop(code ?? 1)));
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
