// Measures the response time of 10 MB uploads (REQ-12). Phase 2 set the bar at a 95th percentile
// under 25 s. Usage: npm run measure:latency                       (a local server)
//        BASE_URL=https://<service>/system RUNS=20 npm run measure:latency   (our deployed system)
// Requests run one at a time. Point it only at a system your team owns.

import { fixtures } from '../src/fixtures.js';

const LIMIT_MS = 25_000;
const runs = Number(process.env.RUNS ?? 20);
let base = process.env.BASE_URL?.replace(/\/$/, '');
let server;
if (!base) {
  process.env.NODE_ENV = 'test';
  const { createApp } = await import('../src/app.js');
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}/system`;
}

const percentile = (sorted, p) => sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
const warm = await fetch(`${base}/health`, { signal: AbortSignal.timeout(60_000) });
console.log(`Target ${base} (version ${warm.headers.get('x-app-version')}), ${runs} run(s) per file, ${new Date().toISOString()}`);
for (const [label, fixture, expected] of [['exactly 10 MB', fixtures.exactlyMaxSize, 200], ['10 MB, 1.3 million elements', fixtures.elementHeavyHtml, 422]]) {
  const times = [];
  for (let i = 0; i < runs; i++) {
    const form = new FormData();
    form.append('file', new Blob([fixture.data], { type: fixture.type }), fixture.name);
    const started = performance.now();
    const res = await fetch(`${base}/analyze`, { method: 'POST', body: form, signal: AbortSignal.timeout(60_000) });
    await res.arrayBuffer();
    times.push(performance.now() - started);
    if (res.status !== expected) { console.log(`${label}: run ${i + 1} answered ${res.status}, expected ${expected}`); process.exitCode = 1; }
  }
  times.sort((a, b) => a - b);
  const p95 = percentile(times, 0.95);
  const s = (ms) => `${(ms / 1000).toFixed(2)} s`;
  console.log(`${label}: median ${s(percentile(times, 0.5))}, p95 ${s(p95)}, max ${s(times.at(-1))} -> ${p95 < LIMIT_MS ? 'meets' : 'MISSES'} p95 < 25 s`);
  if (p95 >= LIMIT_MS) process.exitCode = 1;
}
server?.close();
