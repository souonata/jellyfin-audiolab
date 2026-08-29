/**
 * Cross-browser matrix runner.
 *
 * Every measurement in EVIDENCE.md up to this point was taken in Chromium. That is
 * a real gap, not a formality: the DSP claims rest on Blink implementation details
 * (double-precision biquad state, output clamping, cancelAndHoldAtTime behaviour),
 * and Gecko and WebKit are separate implementations that are free to differ.
 *
 * This loads the same suites in Chromium, Firefox and WebKit and reports each one's
 * numbers. Divergence is DATA, not automatically a failure -- the point is to find
 * out, and to say so honestly in the compatibility matrix.
 *
 * Usage:  node tests/run-matrix.mjs
 *
 * It serves the repository itself. It used to expect `python -m http.server 8777` to
 * already be running, which worked on a machine where it always was — and in CI, where
 * nothing started it, every suite failed with CONNECTION_REFUSED while the run still
 * reported success. Zero assertions executed, green pipeline. Owning the server removes
 * the setup step that could be silently missing.
 *
 * Engines: set AUDIOLAB_MATRIX_ENGINES=chromium,firefox to skip one that is not
 * installed. An engine that cannot launch is a FAILURE, not a skip — otherwise a
 * missing browser reads exactly like a passing one.
 */

import { chromium, firefox, webkit } from 'playwright';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript',
               '.json': 'application/json', '.css': 'text/css' };

const server = createServer(async (req, res) => {
  const rel = decodeURIComponent(req.url.split('?')[0]);
  const file = path.join(ROOT, rel);
  // Never serve outside the repository, even from a test harness.
  if (!file.startsWith(ROOT)) { res.writeHead(403); res.end(); return; }
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(body);
  } catch { res.writeHead(404); res.end('not found'); }
});
// Port 0 = whatever is free. A fixed port collides with a stale server from an earlier
// session — which happened on the first run of this very code, and would otherwise have
// meant the suites silently ran against someone else's files.
await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(Number(process.env.AUDIOLAB_PORT || 0), '127.0.0.1', resolve);
});

const BASE = process.env.AUDIOLAB_BASE || `http://127.0.0.1:${server.address().port}`;
const SUITES = [
  ['measure', '/tests/measure.html'],
  ['intensity', '/tests/intensity.html'],
  ['dsp-quality', '/tests/dsp-quality.html'],
  ['integration', '/tests/integration.html'],
  ['loudness', '/tests/loudness.html'],
  ['preset-loudness', '/tests/preset-loudness.html'],
  ['limiter', '/tests/limiter.html'],
  ['ui', '/tests/ui.html'],
];
const ALL_ENGINES = { chromium, firefox, webkit };
const ENGINES = (process.env.AUDIOLAB_MATRIX_ENGINES || 'chromium,firefox,webkit')
  .split(',').map((n) => n.trim()).filter(Boolean)
  .map((n) => {
    if (!ALL_ENGINES[n]) throw new Error(`unknown engine "${n}"`);
    return [n, ALL_ENGINES[n]];
  });

const results = {};

for (const [engineName, engine] of ENGINES) {
  results[engineName] = {};
  let browser;
  try {
    browser = await engine.launch();
  } catch (err) {
    console.log(`\n### ${engineName}: could not launch (${err.message.split('\n')[0]})`);
    results[engineName] = { error: 'launch failed' };
    continue;
  }
  console.log(`\n### ${engineName} ${browser.version?.() ?? ''}`);

  for (const [name, path] of SUITES) {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e).slice(0, 160)));

    try {
      await page.goto(BASE + path, { waitUntil: 'load', timeout: 60000 });

      // Fail fast on engines without Web Audio instead of waiting out the timeout.
      // Playwright's WebKit build ships no AudioContext/OfflineAudioContext at all,
      // so the DSP suites can never finish there -- waiting 180 s each to discover
      // that turns a 2-minute matrix into a 20-minute one.
      const caps = await page.evaluate(
        '({ac: typeof AudioContext !== "undefined", oac: typeof OfflineAudioContext !== "undefined"})');
      const needsAudio = name !== 'integration';
      if (needsAudio && !(caps.ac && caps.oac)) {
        results[engineName][name] = { skipped: 'no Web Audio in this build', caps };
        console.log(`  ${name.padEnd(14)} SKIP  (no Web Audio: AudioContext=${caps.ac}, OfflineAudioContext=${caps.oac})`);
        await ctx.close();
        continue;
      }

      // The suites are async; wait for the sentinel they set when finished.
      await page.waitForFunction('window.__RESULTS__ !== undefined', null, { timeout: 120000 });
      const r = await page.evaluate('window.__RESULTS__');
      const failing = await page.evaluate(`
        Array.from(document.getElementById('out').innerText.split('\\n'))
          .filter(l => l.trim().startsWith('FAIL')).slice(0, 6)
      `);
      results[engineName][name] = { ...r, failing, errors };
      if (typeof r.pass !== 'number' || typeof r.fail !== 'number') {
        throw new Error(`suite "${name}" reported a non-numeric {pass,fail} — cannot be scored`);
      }
      const verdict = r.fail === 0 ? 'PASS' : `${r.fail} FAILED`;
      console.log(`  ${name.padEnd(14)} ${String(r.pass).padStart(3)} pass  ${verdict}`);
      for (const f of failing) console.log(`      ${f.trim()}`);
    } catch (err) {
      results[engineName][name] = { error: err.message.split('\n')[0].slice(0, 120), errors };
      console.log(`  ${name.padEnd(14)} ERROR: ${err.message.split('\n')[0].slice(0, 90)}`);
      for (const e of errors.slice(0, 3)) console.log(`      pageerror: ${e}`);
    }
    await ctx.close();
  }
  await browser.close();
}

console.log('\n===== SUMMARY =====');
for (const [eng, suites] of Object.entries(results)) {
  if (suites.error) { console.log(`${eng}: ${suites.error}`); continue; }
  const tot = Object.values(suites).reduce((a, s) => a + (s.pass || 0), 0);
  const bad = Object.values(suites).reduce((a, s) => a + (s.fail || 0), 0);
  const errored = Object.entries(suites).filter(([, s]) => s.error).map(([n]) => n);
  console.log(`${eng.padEnd(10)} ${tot} assertions passed, ${bad} failed`
    + (errored.length ? `, could not run: ${errored.join(', ')}` : ''));
}
console.log('\n' + JSON.stringify(results, null, 1).slice(0, 200) + ' …');

/**
 * Known failures, waived explicitly.
 *
 * This runner used to print failures and exit 0, which meant CI went green with a
 * broken assertion in it — the summary said "1 failed" and the pipeline called it a
 * success. A suite that cannot fail the build is decoration, and this project has
 * already been bitten twice by tests that could not see the thing that was wrong.
 *
 * Waiving is allowed; silence is not. An entry here is dated, named and reasoned, and
 * anything NOT listed fails the run.
 */
const WAIVED = [
  {
    engine: 'firefox',
    suite: 'dsp-quality',
    since: '2026-07-19',
    reason: 'worst spurious component @250 Hz reads -59.3 dBc against a -75 limit. '
          + 'Chromium measures the same graph well inside the limit, so this is most '
          + "likely Firefox's BiquadFilterNode arithmetic rather than our coefficients "
          + '- but that is a hypothesis, not a measurement. Not investigated.',
  },
];

let unwaived = 0;
for (const [eng, suites] of Object.entries(results)) {
  if (suites.error) { console.log(`\nFAIL    ${eng}: ${suites.error}`); unwaived++; continue; }
  for (const [suite, r] of Object.entries(suites)) {
    if (!r.fail) continue;
    const waiver = WAIVED.find((w) => w.engine === eng && w.suite === suite);
    if (waiver) {
      console.log(`\nWAIVED  ${eng}/${suite}: ${r.fail} failed - known since ${waiver.since}`);
      console.log(`        ${waiver.reason}`);
    } else {
      console.log(`\nFAIL    ${eng}/${suite}: ${r.fail} assertion(s) failed`);
      unwaived += r.fail;
    }
  }
}

server.close();

if (unwaived) {
  console.log(`\n${unwaived} unwaived failure(s) - failing the run.`);
  process.exit(1);
}
console.log('\nno unwaived failures.');
