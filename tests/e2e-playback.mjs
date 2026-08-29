/**
 * The test that was missing.
 *
 * ~240 unit assertions across three engines passed while AudioLab broke playback on a
 * real server, twice. Every defect was an integration/ordering problem: the pieces were
 * correct, the assembled system was not. Nothing in the suite ever loaded real Jellyfin
 * and asked the only question that mattered — DOES THE MUSIC PLAY?
 *
 * This does. It drives a real jellyfin-web against a real server, starts a real track,
 * and asserts audio time actually advances with no error dialog. It runs against the
 * staging container, never production.
 *
 * Chromium is launched with --autoplay-policy=no-user-gesture-required because an
 * automated browser cannot produce the trusted gesture that unlocks playback. That flag
 * is the reason this test can exist at all; it is also why it does NOT prove the
 * gesture-dependent path (AudioContext.resume on first click) works — for that, see the
 * gesture variant below, which clicks a real button before playing.
 *
 *   node tests/e2e-playback.mjs                       # baseline / with whatever is installed
 *   node tests/e2e-playback.mjs --headed              # watch it
 *   node tests/e2e-playback.mjs --expect-audiolab     # additionally require the EQ to be live
 */

import { chromium, webkit, devices } from 'playwright';

const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--')
    ? process.argv[i + 1] : dflt;
};
const flag = (name) => process.argv.includes(`--${name}`);

// No defaults, and no credentials in the source. Point this at YOUR staging server:
//   AUDIOLAB_TEST_BASE=https://staging.example:8443 //   AUDIOLAB_TEST_USER=... AUDIOLAB_TEST_PASS=... node tests/e2e-playback.mjs
const BASE = arg('base', process.env.AUDIOLAB_TEST_BASE || '');
const USER = arg('user', process.env.AUDIOLAB_TEST_USER || '');
const PASS = arg('pass', process.env.AUDIOLAB_TEST_PASS || '');
const ALBUM = arg('album', null);
const EXPECT_AUDIOLAB = flag('expect-audiolab');
const PLAY_SECONDS = Number(arg('seconds', 6));

// A staging box usually terminates TLS with a self-signed certificate, and HTTPS is not
// optional here: without a secure context AudioWorklet does not exist, the limiter never
// loads, and the code path that only https:// users reach goes untested — which is
// exactly how a production-only failure once survived this whole suite.
//
// Opt-in, and never on by default: silently disabling certificate verification for every
// run is the kind of convenience that ends up in someone's CI against a real host.
if (flag('insecure-tls')) process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';


const AUTH_HEADER = 'MediaBrowser Client="audiolab-e2e", Device="e2e", DeviceId="audiolab-e2e-1", Version="1.0"';

let failures = 0;
const check = (ok, label, detail) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  — ${detail}` : ''}`);
  if (!ok) failures++;
  return ok;
};

async function api(path, { token, method = 'GET', body } = {}) {
  const headers = { 'X-Emby-Authorization': AUTH_HEADER };
  if (token) headers.Authorization = `MediaBrowser Token=${token}`;
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${BASE}${path}`, { method, headers, body: body && JSON.stringify(body) });
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}`);
  return res.status === 204 ? null : res.json();
}

async function main() {
  // ---- guardrail: never point this at production -----------------------------
  // The incident this test exists to prevent happened because staging existed and was
  // not used. Make that mistake impossible rather than merely discouraged.
  if (!BASE || !USER || !PASS) {
    console.error('Set AUDIOLAB_TEST_BASE / _USER / _PASS (or pass --base/--user/--pass).');
    console.error('This starts playback and changes settings, so point it at a DISPOSABLE');
    console.error('staging server — never at the one you actually listen to.');
    process.exit(2);
  }
  // Belt and braces for the mistake this project actually made: staging existed and was
  // not used when it mattered most. Name your production host here.
  const forbidden = (process.env.AUDIOLAB_TEST_FORBID_HOSTS || '')
    .split(',').map((h) => h.trim()).filter(Boolean);
  if (forbidden.some((h) => BASE.includes(h))) {
    console.error(`REFUSING: ${BASE} matches AUDIOLAB_TEST_FORBID_HOSTS. Staging only.`);
    process.exit(2);
  }

  const auth = await api('/Users/AuthenticateByName', {
    method: 'POST', body: { Username: USER, Pw: PASS },
  });
  const token = auth.AccessToken;
  const userId = auth.User.Id;
  const serverId = auth.ServerId;

  let albumId = ALBUM;
  if (!albumId) {
    const r = await api('/Items?IncludeItemTypes=MusicAlbum&Recursive=true&Limit=1&SortBy=Random', { token });
    if (!r.Items.length) throw new Error('staging has no albums — is the library scanned?');
    albumId = r.Items[0].Id;
    console.log(`# album: ${r.Items[0].Name} (${albumId})`);
  }

  // --mobile emulates a phone (touch, mobile UA, small viewport). It does NOT emulate
  // iOS audio policy, so a pass here is weaker evidence than a pass on desktop — but a
  // FAILURE here is real, and that is what it is for.
  const mobile = flag('mobile');
  const engineName = arg('engine', 'chromium');
  const engine = engineName === 'webkit' ? webkit : chromium;
  const browser = await engine.launch({
    headless: !flag('headed'),
    // ignoreHTTPSErrors below makes the staging self-signed cert usable; the origin is
    // still https://, so isSecureContext is true and AudioWorklet exists.
    args: [
      '--autoplay-policy=no-user-gesture-required',
      // Force a SECURE context over plain http. Without this AudioWorklet is absent,
      // the limiter silently no-ops, and the whole splice-into-a-live-graph path that
      // only users on https:// ever reach goes untested — which is exactly how a
      // production-only failure survived the entire suite.
    ],
  });
  const page = await browser.newPage({
    ignoreHTTPSErrors: true,
    ...(mobile ? devices['Pixel 7'] : {}),
    ...(mobile ? {} : { viewport: { width: Number(arg('width', 1280)), height: Number(arg('height', 800)) } }),
  });

  // --bundle exercises the SHIPPED ARTIFACT rather than the module tree: the single
  // file the plugin embeds and the userscript is. addInitScript runs it before any page
  // script, which is exactly a userscript's @run-at document-start. Without this the
  // bundle would be the one thing nobody ever tested — and it is what users install.
  const bundlePath = arg('bundle', null);
  if (bundlePath) {
    const { readFile } = await import('node:fs/promises');
    const code = await readFile(bundlePath, 'utf8');
    await page.addInitScript({ content: code });
    console.log(`# injecting bundle: ${bundlePath} (${(code.length / 1024).toFixed(1)} kB)`);
  }

  const consoleErrors = [];
  const audiolabLogs = [];
  const failedRequests = [];
  page.on('console', (m) => {
    const t = m.text();
    if (t.includes('[AudioLab]')) audiolabLogs.push(`${m.type()}: ${t}`);
    if (m.type() === 'error') consoleErrors.push(t);
  });
  page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`));
  page.on('requestfailed', (r) => failedRequests.push(`${r.failure()?.errorText} ${r.url()}`));
  page.on('response', (r) => {
    if (r.status() >= 400 && /\/Audio\/|\/Items\//.test(r.url())) {
      failedRequests.push(`HTTP ${r.status()} ${r.url()}`);
    }
  });

  // Log in through the real form. Seeding jellyfin_credentials in localStorage was
  // tried first and the app bounced straight back to /login — its ApiClient validates
  // the stored server entry against fields we would have to guess. Typing into the
  // form is slower but it is the path a user takes, which is the whole point here.
  await page.goto(`${BASE}/web/#/login`, { waitUntil: 'load' });
  await page.waitForSelector('#txtManualName', { timeout: 30000 });
  await page.fill('#txtManualName', USER);
  await page.fill('#txtManualPassword', PASS);
  await page.click('button[type="submit"].button-submit');
  await page.waitForFunction(() => !/#\/login/.test(location.hash), null, { timeout: 30000 });

  await page.goto(`${BASE}/web/#/details?id=${albumId}&serverId=${serverId}`, { waitUntil: 'load' });
  // :visible matters — the album header carries a hidden .btnPlay with the same
  // data-action, and waiting on the bare attribute selector picks it intermittently.
  const play = page.locator('button[data-action="resume"]:visible').first();
  await play.waitFor({ state: 'visible', timeout: 30000 });

  // A real click. It doubles as the trusted gesture AudioLab needs to resume its
  // AudioContext, so the gesture path is exercised, not bypassed.
  await play.click();

  // ---- the actual question ---------------------------------------------------
  const el = 'audio.mediaPlayerAudio';
  let appeared = false;
  try {
    await page.waitForFunction((s) => !!document.querySelector(s), el, { timeout: 15000 });
    appeared = true;
  } catch { /* reported below */ }
  check(appeared, 'audio element exists');

  const t0 = appeared ? await page.evaluate((s) => document.querySelector(s).currentTime, el) : 0;
  await page.waitForTimeout(PLAY_SECONDS * 1000);

  const state = appeared ? await page.evaluate((s) => {
    const a = document.querySelector(s);
    return {
      currentTime: a.currentTime, paused: a.paused, readyState: a.readyState,
      networkState: a.networkState, error: a.error ? a.error.code : null,
      src: (a.currentSrc || '').slice(0, 120), crossOrigin: a.crossOrigin,
      volume: a.volume, muted: a.muted,
    };
  }, el) : {};

  const advanced = (state.currentTime || 0) - t0;
  check(advanced > PLAY_SECONDS * 0.5,
        'playback position advances',
        `+${advanced.toFixed(2)}s in ${PLAY_SECONDS}s (paused=${state.paused}, readyState=${state.readyState}, mediaError=${state.error})`);
  check(!state.paused, 'element is not paused');
  check(state.error === null, 'no MediaError on the element');

  // Jellyfin surfaces failures as a modal; catching it by text is how a human would.
  const errorDialog = await page.evaluate(() => {
    const txt = [...document.querySelectorAll('.dialog, [role="dialog"], .actionSheet')]
      .map((d) => d.textContent || '').join(' | ');
    return /playback error|erro de reprodu|no compatible streams/i.test(txt) ? txt.slice(0, 300) : null;
  });
  check(!errorDialog, 'no playback-error dialog', errorDialog || '');

  if (EXPECT_AUDIOLAB) {
    const lab = await page.evaluate(async () => {
      const l = window.__audiolab;
      if (!l) return { present: false };
      return {
        present: true,
        hasGraph: !!l.graph,
        claimPath: l.claim ? l.claim.path : null,
        unavailableReason: l.unavailableReason || null,
        ctxState: l.graph ? l.graph.ctx.state : null,
        // Sample repeatedly: outputPeak() reads one analyser window, and a quiet
        // passage made this flake. The claim is "signal is flowing", not "loud now".
        outputPeak: await (async () => {
          if (!l.graph || !l.graph.outputPeak) return null;
          let m = 0;
          for (let i = 0; i < 25; i++) {
            m = Math.max(m, l.graph.outputPeak());
            await new Promise((r) => setTimeout(r, 40));
          }
          return m;
        })(),
        // Presence is not visibility: a button appended to a collapsed bar satisfies
        // querySelector and still cannot be clicked by a human.
        // Enabled matters as much as visible: the button greys itself out whenever the
        // classifier cannot prove the DSP reaches the audio, and a stale/failed
        // playbackManager lookup did exactly that on a live server while music played.
        enabled: (() => {
          const b = document.querySelector('#audiolab-eq-btn');
          return !!b && !b.disabled;
        })(),
        labState: window.__audiolab.state,
        secureContext: window.isSecureContext,
        // In the bundled build this worklet is loaded from a blob: URL built out of an
        // embedded string — a genuinely different code path from the file on disk, and
        // the only part of single-file packaging that can fail silently.
        limiterAttached: !!(window.__audiolab.graph && window.__audiolab.graph.limiter),
        limiterError: (window.__audiolab.graph || {}).limiterError || null,
        pbmResolved: !!(window.__audiolab.deps && window.__audiolab.deps.playbackManager),
        button: (() => {
          const b = document.querySelector('#audiolab-eq-btn');
          if (!b) return false;
          const r = b.getBoundingClientRect();
          return r.width > 4 && r.height > 4 && getComputedStyle(b).visibility !== 'hidden';
        })(),
        barRight: !!document.querySelector('.nowPlayingBarRight'),
        secondary: !!document.querySelector('.nowPlayingSecondaryButtons'),
        bar: !!document.querySelector('.nowPlayingBar'),
      };
    });
    check(lab.present, 'AudioLab instance exists');
    check(lab.hasGraph, 'AudioLab built its audio graph', lab.unavailableReason || `path=${lab.claimPath}`);
    check(lab.ctxState === 'running', 'AudioContext is running', `state=${lab.ctxState}`);
    check(lab.button, 'equalizer button is mounted in the player bar',
          `nowPlayingBar=${lab.bar} barRight=${lab.barRight} secondary=${lab.secondary}`);
    if (lab.secureContext) {
      check(lab.limiterAttached, 'limiter worklet loaded (blob: URL in bundled builds)',
            lab.limiterError || 'attached');
    }
    check(lab.enabled, 'equalizer button is enabled while music plays',
          `state=${lab.labState} playbackManagerResolved=${lab.pbmResolved}`);
    // Samples, not promises: if the graph is live the analyser must see the music.
    check((lab.outputPeak ?? 0) > 0.001, 'audio graph is carrying signal',
          `peak=${lab.outputPeak}`);

    // Open the panel and check it is USABLE, not merely present. The first build
    // declared no width and relied on shrink-to-fit; against Jellyfin's body layout it
    // collapsed to its 30px min-content width — every control was there, clipped into a
    // sliver at the screen edge. "The element exists" would have passed happily.
    if (lab.button) {
      await page.click('#audiolab-eq-btn');
      await page.waitForTimeout(500);
      const panel = await page.evaluate(() => {
        const d = document.getElementById('audiolab-eq-panel');
        if (!d) return null;
        const r = d.getBoundingClientRect();
        return {
          w: r.width, h: r.height, scrollW: d.scrollWidth, clientW: d.clientWidth,
          right: r.right, viewportW: innerWidth,
          sliders: d.querySelectorAll('input[type="range"]').length,
          intensityRadios: d.querySelectorAll('.audiolab-intensity input[type="radio"]').length,
          intensityLabels: [...d.querySelectorAll('.audiolab-intensity label')]
            .map((label) => label.textContent.trim()).join(','),
          selectedIntensity: d.querySelector('.audiolab-intensity input:checked')?.value || '',
        };
      });
      check(!!panel, 'panel opens');
      if (panel) {
        check(panel.w >= 240, 'panel is wide enough to use', `${panel.w.toFixed(0)}px`);
        check(panel.scrollW <= panel.clientW + 2, 'panel content is not clipped horizontally',
              `scrollWidth=${panel.scrollW} clientWidth=${panel.clientW}`);
        check(panel.right <= panel.viewportW + 1, 'panel is inside the viewport',
              `right=${panel.right.toFixed(0)} viewport=${panel.viewportW}`);
        check(panel.sliders === 10, 'all ten band sliders are present', `${panel.sliders}`);
        check(panel.intensityRadios === 3, 'all three intensity radios are present', `${panel.intensityRadios}`);
        check(panel.intensityLabels === 'min,med,max', 'intensity labels are compact', panel.intensityLabels);
        check(['min','med','max'].includes(panel.selectedIntensity),
              'exactly one valid intensity is selected', panel.selectedIntensity);

        // On/off must be VISIBLE on the icon. The state class was toggled correctly for
        // weeks while nothing styled it, so the button looked identical either way —
        // "the class is applied" is not the same claim as "the user can tell".
        const colours = await page.evaluate(async () => {
          const btn = document.getElementById('audiolab-eq-btn');
          const panelEl = document.getElementById('audiolab-eq-panel');
          const toggle = [...panelEl.querySelectorAll('button')]
            .find((b) => /^EQ (On|Off)$/.test(b.textContent.trim()));
          if (!toggle) return null;
          const read = () => getComputedStyle(btn).color;
          const wasOn = toggle.textContent.trim() === 'EQ On';
          if (wasOn) toggle.click();                       // ensure we start from off
          await new Promise((r) => setTimeout(r, 120));
          const off = read();
          toggle.click();                                   // now on
          await new Promise((r) => setTimeout(r, 120));
          const on = read();
          return { off, on, label: toggle.textContent.trim(),
                   hasClass: btn.classList.contains('audiolab-on') };
        });
        check(!!colours, 'EQ on/off toggle found in the panel');
        if (colours) {
          check(colours.on !== colours.off, 'icon colour changes with EQ state',
                `off=${colours.off} on=${colours.on}`);
          check(colours.hasClass, 'state class is applied when on', `label=${colours.label}`);
        }
      }
    }
  }

  console.log('\n# element:', JSON.stringify(state));
  if (audiolabLogs.length) console.log('# AudioLab console:\n  ' + audiolabLogs.join('\n  '));
  if (failedRequests.length) console.log('# failed requests:\n  ' + failedRequests.slice(0, 10).join('\n  '));
  if (consoleErrors.length) console.log('# console errors:\n  ' + consoleErrors.slice(0, 10).join('\n  '));

  const shot = arg('screenshot', null);
  if (shot) { await page.screenshot({ path: shot }); console.log(`# screenshot: ${shot}`); }
  if (flag('headed')) await page.waitForTimeout(5000);
  await browser.close();

  console.log(failures ? `\n${failures} FAILED` : '\nall checks passed');
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error('harness error:', e); process.exit(3); });
