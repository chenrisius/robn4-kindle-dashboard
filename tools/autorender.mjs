/* Re-renders on an interval. `npm run serve` only serves files — without this
   the PNG is frozen at whenever render.js last ran, and the device's staleness
   badge starts (correctly) accusing it of being old.

   Doubles as the scheduler for a VPS: no cron needed, just run it. A render
   failure is logged and skipped; it never kills the loop, and render.js leaves
   the previous PNG untouched on failure. */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const EVERY_S = Number(process.env.INTERVAL_S || 900);
let running = false, n = 0;

// Both dashboards, in sequence, matching what the workflow does. Sequential
// rather than parallel: two headless Chromes on a laptop is a worse experience
// than waiting the extra second.
const TARGETS = ['marine', 'daily'];

function runOne(target) {
  return new Promise(resolve => {
    const args = [join(ROOT, 'render.js')];
    if (target !== 'marine') args.push('--target', target);
    const p = spawn(process.execPath, args, { cwd: ROOT });
    let tail = '';
    p.stdout.on('data', d => { tail += d; });
    p.stderr.on('data', d => { tail += d; });
    p.on('close', code => resolve({ target, code, tail }));
  });
}

async function render() {
  if (running) { console.log('[autorender] previous run still going, skipping'); return; }
  running = true;
  const t0 = Date.now();
  n++;
  try {
    for (const target of TARGETS) {
      const { code, tail } = await runOne(target);
      const stamp = new Date().toLocaleTimeString('en-GB');
      if (code === 0) {
        const line = tail.split('\n').find(l => l.includes('°F')) || '';
        console.log(`[${stamp}] #${n} ${target.padEnd(6)} ok  ${Date.now() - t0}ms  ${line.trim()}`);
      } else {
        console.log(`[${stamp}] #${n} ${target.padEnd(6)} FAILED (exit ${code}) — previous PNG kept`);
        console.log(tail.trim().split('\n').map(l => '    ' + l).join('\n'));
      }
    }
  } finally {
    running = false;
  }
}

console.log(`[autorender] every ${EVERY_S}s`);
render();
setInterval(render, EVERY_S * 1000);
