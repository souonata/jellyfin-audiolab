/**
 * Produce the single-file builds.
 *
 *   dist/audiolab.js        IIFE — embedded in the Jellyfin plugin, served at /AudioLab/script
 *   dist/audiolab.user.js   the same bundle behind a userscript header
 *
 * WHY A BUNDLE AT ALL, given the repo deliberately ships the module tree it tests:
 * neither delivery target can carry twelve files with relative imports. The plugin
 * serves one embedded resource; a userscript IS one file. So the bundle exists — and
 * the honesty problem it creates is answered by testing the bundle itself, not just
 * the sources: `node tests/e2e-playback.mjs --bundle dist/audiolab.js` injects this
 * exact artifact into a real Jellyfin page at document-start, which is precisely how a
 * userscript runs.
 *
 * FORMAT IS IIFE, NOT ESM, AND THAT IS LOAD-BEARING. `<script type="module">` is always
 * deferred, so it would run after jellyfin-web's bundles — losing the race that lets us
 * put our <audio> element into the DOM before htmlAudioPlayer looks for one (Path A).
 * A classic script executes during parse.
 *
 *   node build/bundle.mjs
 */

import * as esbuild from 'esbuild';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dist = path.join(root, 'dist');
const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));

// Version comes from main.js, the one place that already declares it and prints it to
// the console — a second source of truth would drift.
const mainSrc = await readFile(path.join(root, 'web-extension/main.js'), 'utf8');
const VERSION = (mainSrc.match(/const VERSION = '([^']+)'/) || [])[1];
if (!VERSION) throw new Error('could not read VERSION from web-extension/main.js');

// The AudioWorklet processor cannot be inlined into the bundle: addModule() fetches a
// URL and evaluates it in the audio thread's own global scope, which has no access to
// anything here. Embedding the source and handing over a blob: URL is the only way to
// keep it in a single file.
const workletSrc = await readFile(path.join(root, 'dsp/limiter-worklet.js'), 'utf8');

const banner = [
  `/* AudioLab ${VERSION} — 10-band equalizer, loudness normalization and peak limiter`,
  ' * for Jellyfin web music playback. Unofficial; not affiliated with Jellyfin.',
  ` * ${pkg.license} licensed. https://github.com/souonata/jellyfin-audiolab`,
  ' */',
  // Runs before any bundled module body, which is what lets main.js short-circuit past
  // import.meta.url — that expression does not survive an IIFE build.
  'try{globalThis.__audiolabLimiterUrl=URL.createObjectURL(new Blob(['
    + JSON.stringify(workletSrc) + '],{type:"text/javascript"}));}catch(e){}',
].join('\n');

await mkdir(dist, { recursive: true });

const result = await esbuild.build({
  entryPoints: [path.join(root, 'web-extension/main.js')],
  bundle: true,
  format: 'iife',
  target: ['chrome90', 'firefox90', 'safari15'],
  platform: 'browser',
  charset: 'utf8',
  legalComments: 'inline',
  banner: { js: banner },
  outfile: path.join(dist, 'audiolab.js'),
  metafile: true,
  // import.meta only survives in ESM output. It is unreachable here (see banner) but
  // esbuild still warns, and a warning nobody reads is a warning that hides the next one.
  supported: { 'import-meta': false },
  logOverride: { 'empty-import-meta': 'silent' },
});

const bundled = await readFile(path.join(dist, 'audiolab.js'), 'utf8');

const userscript = `// ==UserScript==
// @name         AudioLab for Jellyfin
// @namespace    https://github.com/souonata/jellyfin-audiolab
// @version      ${VERSION}
// @description  10-band equalizer, loudness normalization and a peak limiter for Jellyfin web music playback
// @author       AudioLab contributors
// @license      ${pkg.license}
// @match        *://*/web/
// @match        *://*/web/index.html*
// @match        *://*/*/web/
// @match        *://*/*/web/index.html*
// @run-at       document-start
// @grant        none
// ==/UserScript==

// document-start, not document-idle: the whole Path A claim depends on putting our
// <audio class="mediaPlayerAudio"> into the DOM before jellyfin-web looks for one.
// Running late costs the race and silently drops us to the reduced Path B.
//
// The @match set is broad because a Jellyfin server can live on any host, under any
// base path. The guard below is what actually decides — a page that is not Jellyfin
// gets nothing, so a wrong match costs an early return and nothing else.
(function () {
  const looksLikeJellyfin =
    /\\/web\\/?($|index\\.html|#)/.test(location.pathname + location.hash)
    && !!document.querySelector('script[src*="main.jellyfin.bundle"], link[href*="jellyfin"]')
    || typeof window.ApiClient !== 'undefined';
  if (!looksLikeJellyfin) {
    // At document-start the document is nearly empty, so re-check once it has parsed.
    document.addEventListener('readystatechange', function once() {
      if (document.readyState !== 'interactive') return;
      document.removeEventListener('readystatechange', once);
      if (document.querySelector('.appfooter, #reactRoot') || window.ApiClient) run();
    });
    return;
  }
  run();

  function run() {
    if (window.__audiolab) return;   // never boot twice
${bundled.split('\n').map((l) => (l ? '    ' + l : l)).join('\n')}
  }
})();
`;

await writeFile(path.join(dist, 'audiolab.user.js'), userscript, 'utf8');

const bytes = Buffer.byteLength(bundled, 'utf8');
console.log(`audiolab.js       ${(bytes / 1024).toFixed(1)} kB  (version ${VERSION})`);
console.log(`audiolab.user.js  ${(Buffer.byteLength(userscript, 'utf8') / 1024).toFixed(1)} kB`);
console.log(`worklet embedded  ${(Buffer.byteLength(workletSrc, 'utf8') / 1024).toFixed(1)} kB`);
if (result.warnings.length) {
  console.log('\nwarnings:');
  for (const w of result.warnings) console.log('  ' + w.text);
}
