// npm run shots -- <before|after>: panel screenshots into docs/screenshots/ (e2e/screenshots.e2e.ts)
import { spawnSync } from 'node:child_process';

const prefix = process.argv[2];
if (!prefix) { console.error('usage: npm run shots -- <before|after>'); process.exit(1); }
const r = spawnSync('npx playwright test screenshots', { stdio: 'inherit', shell: true, env: { ...process.env, SHOTS: prefix } });
process.exit(r.status ?? 1);
