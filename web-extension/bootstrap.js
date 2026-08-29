/**
 * AudioLab entry point.
 *
 * Loaded by a plain <script> before </body> — NOT defer — so it runs during parse,
 * ahead of every deferred jellyfin-web bundle and ahead of the async config.json
 * fetch. That head start is the whole reason Path A works: we put our <audio
 * class="mediaPlayerAudio"> into the DOM before htmlAudioPlayer ever looks for one,
 * and it adopts ours.
 *
 * It also registers a frontend plugin class. jellyfin-web's pluginManager does
 * `if (name in window) await window[name]()` and constructs the result with a DI
 * bag, which is how we get playbackManager without scanning webpack internals.
 *
 * AudioLab is an unofficial project. It is not affiliated with or endorsed by the
 * Jellyfin project.
 */

import { EqGraph } from '../dsp/graph.js';
import { BUILTIN_PRESETS } from '../dsp/presets.js';
import { classify, statusText, State, isProcessable } from './integration/classifier.js';
import { SilenceWatchdog } from './integration/watchdog.js';
import {
  ClaimPath, claimSource, ensureAudioElement, normalization,
  onFirstGesture, PATH_B_LIMITATIONS, selfTestWebAudio,
} from './integration/claim.js';

const VERSION = '0.1.10';
const WATCHDOG_INTERVAL_MS = 500;

/**
 * Boot fingerprint. jellyfin-web is mid-React-migration, so every DOM anchor we
 * rely on is a 10.12 liability. If the shape we were built against is gone, do
 * nothing loudly rather than injecting into a page we do not understand.
 */
function fingerprint(doc) {
  return {
    reactRoot: !!doc.getElementById('reactRoot'),
    appFooter: !!doc.querySelector('.appfooter'),
    bodyReady: !!doc.body,
  };
}

class AudioLab {
  /** @param {Record<string, any>} deps injected by jellyfin-web's pluginManager */
  constructor(deps = {}) {
    this.name = 'AudioLab';
    this.id = 'audiolab';
    this.type = 'audiolab';
    this.version = VERSION;
    this.deps = deps;

    this.state = State.UNKNOWN;      // fail closed until proven otherwise
    this.graph = null;
    this.claim = null;
    this.watchdog = null;
    this.userId = null;
    this.presets = BUILTIN_PRESETS;
    this.listeners = new Set();
  }

  /** @param {(s:{state:string,text:string,canProcess:boolean}) => void} fn */
  subscribe(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  _emit() {
    const text = statusText(this.state, {
      eqEnabled: !!(this.graph && this.graph.enabled),
      presetName: this.presetName || '',
    });
    const payload = { state: this.state, text, canProcess: isProcessable(this.state) };
    for (const fn of this.listeners) { try { fn(payload); } catch { /* a bad listener must not break playback */ } }
  }

  /** Snapshot of the world for the classifier. Never throws. */
  snapshot() {
    const pbm = this.deps.playbackManager;
    let player = null, info = null;
    try { player = pbm && pbm.getCurrentPlayer ? pbm.getCurrentPlayer() : null; } catch { /* ignore */ }
    try { info = pbm && pbm.getPlayerInfo ? pbm.getPlayerInfo() : null; } catch { /* ignore */ }
    const el = this.element;
    return {
      player, playerInfo: info,
      hasAudioElement: !!document.querySelector('audio.mediaPlayerAudio'),
      // Direct evidence that audio is being decoded here and now. readyState >= 2
      // (HAVE_CURRENT_DATA) means real decoded samples exist, not merely a URL.
      elementPlaying: !!(el && !el.paused && el.readyState >= 2 && el.currentSrc),
      currentSrc: el ? el.currentSrc : '',
      crossOrigin: el ? el.crossOrigin : null,
      pageOrigin: location.origin,
      mediaSource: this.currentMediaSource || null,
      isSafari: /^((?!chrome|android).)*safari/i.test(navigator.userAgent),
      hlsPlayerActive: !!(player && player._hlsPlayer),
      remoteRouteActive: !!(el && el.remote && el.remote.state === 'connected'),
    };
  }

  reclassify() {
    const next = classify(this.snapshot()).state;
    if (next !== this.state) { this.state = next; this._emit(); }
    return this.state;
  }

  /**
   * Claim the element. Called at parse time, before jellyfin-web's bundles run.
   * The AudioContext is created immediately but starts suspended; it is resumed on
   * the first trusted gesture.
   */
  attach() {
    const fp = fingerprint(document);
    if (!fp.bodyReady) return { ok: false, reason: 'document.body not ready' };

    const { element, adopted } = ensureAudioElement(document);
    this.element = element;
    this.adoptedExistingElement = adopted;

    const claim = claimSource(element, {
      getJellyfinPlayer: () => {
        const pbm = this.deps.playbackManager;
        try { return pbm && pbm.getCurrentPlayer ? pbm.getCurrentPlayer() : null; } catch { return null; }
      },
    });
    this.claim = claim;

    if (claim.path === ClaimPath.C) {
      this.state = State.UNKNOWN;
      this._emit();
      return { ok: false, reason: claim.error };
    }

    const isSafari = /^((?!chrome|android).)*safari/i.test(navigator.userAgent);
    const head = claim.source || claim.upstream;
    if (claim.path === ClaimPath.B && claim.upstream) {
      // Their gain node currently feeds the destination directly. Re-route it
      // through us. We never write their gain — Jellyfin owns it and stomps it on
      // every track start.
      try { claim.upstream.disconnect(); } catch { /* may already be disconnected */ }
    }
    this.graph = new EqGraph(claim.ctx, head, { safariVolumeCompensation: isSafari });
    this.limitations = claim.path === ClaimPath.B ? PATH_B_LIMITATIONS : null;

    this._startWatchdog();
    return { ok: true, path: claim.path, adopted };
  }

  _startWatchdog() {
    const el = this.element, graph = this.graph;
    this.watchdog = new SilenceWatchdog({
      sample: () => ({
        currentTime: el.currentTime, paused: el.paused, muted: el.muted,
        volume: el.volume, ctxState: graph.ctx.state, peak: graph.outputPeak(),
      }),
      alarmAfterMs: 3000,
      onAlarm: () => {
        this.alarm = true;
        // Audio wins over features. The predicate that got us here means the graph is
        // emitting digital silence while the element believes it is playing, so the
        // user is staring at a moving progress bar and hearing nothing.
        const r = this.graph.recoverByBypass();
        if (r.ok) {
          console.warn('[AudioLab] output was silent while playing — bypassed the '
                     + 'equalizer and restored direct audio. Reload to try again.');
        } else if (r.reason !== 'already bypassed') {
          console.warn('[AudioLab] output is silent and the bypass failed:', r.reason);
        }
        this._emit();
      },
      onRecover: () => { this.alarm = false; this._emit(); },
    });
    // A timer is fine here: it only *observes*. DSP is never driven from JS timers —
    // native nodes run on the audio thread and keep working when the tab throttles.
    this._wdTimer = setInterval(() => this.watchdog.tick(WATCHDOG_INTERVAL_MS), WATCHDOG_INTERVAL_MS);
  }

  /** Take over loudness normalization for this user (D1). */
  takeOverNormalization(userId) {
    if (!userId) return false;
    this.userId = userId;
    normalization.takeOver(localStorage, userId);
    return true;
  }

  /** Give Jellyfin's setting back exactly as we found it (P1-11). */
  restoreNormalization(userId = this.userId) {
    if (!userId) return false;
    normalization.restore(localStorage, userId);
    return true;
  }

  /**
   * Jellyfin can switch users without a page reload, and both our settings and the
   * normalization takeover are per-user (PLAN-CRITIQUE P1-12).
   */
  onUserChanged(newUserId) {
    if (!newUserId || newUserId === this.userId) return;
    if (this.userId) this.restoreNormalization(this.userId);
    this.takeOverNormalization(newUserId);
    if (this.graph) this.graph.setEnabled(false); // never carry one user's curve into another's session
    this.reclassify();
  }

  onTrackChange() {
    if (this.watchdog) this.watchdog.reset();
    this.reclassify();
  }

  destroy() {
    if (this._wdTimer) clearInterval(this._wdTimer);
    this._wdTimer = null;
    this.listeners.clear();
    // The AudioContext is deliberately NOT closed: Chromium caps a page at 6, and
    // the element's routing through it is irreversible anyway. Closing would make
    // playback silent, not clean.
  }
}

// --- registration -----------------------------------------------------------
// pluginManager does `await window.JellyfinAudioLab()` and constructs what comes
// back. A throw here is contained: loadPlugins() catches and logs "failed loading
// plugins", so a broken AudioLab cannot white-screen the app.
window.JellyfinAudioLab = async () => AudioLab;

// Claim immediately, without waiting for the plugin system — by the time
// pluginManager runs, htmlAudioPlayer may already have looked for its element.
(function claimEarly() {
  try {
    const instance = new AudioLab({});
    window.__audiolab = instance;

    // Gate the irreversible step on proof that Web Audio works. See
    // selfTestWebAudio() — skipping this once broke playback on a live server.
    const probe = selfTestWebAudio();
    if (!probe.ok) {
      instance.unavailableReason = probe.reason;
      console.warn('[AudioLab] not attaching:', probe.reason);
      return;
    }
    // `ready` exists because the self-test made attachment ASYNCHRONOUS. main.js
    // runs at DOMContentLoaded and used to check `lab.graph` immediately; with the
    // offline render still pending it saw null, bailed out, and the whole UI never
    // wired up — the equalizer button simply never appeared while music played
    // perfectly. Anything depending on the graph must await this, not poll for it.
    instance.ready = probe.pending.then((verdict) => {
      if (!verdict.ok) {
        instance.unavailableReason = verdict.reason;
        console.warn('[AudioLab] not attaching:', verdict.reason,
                     '— Jellyfin plays normally, the equalizer is simply unavailable');
        return { ok: false, reason: verdict.reason };
      }
      const res = instance.attach();
      if (res.ok) {
        onFirstGesture(window, () => {
          instance.graph.ctx.resume().catch(() => { /* stays suspended; watchdog reports it */ });
        });
      }
      return res;
    }).catch((err) => {
      instance.unavailableReason = String(err);
      console.warn('[AudioLab] self-test failed; not attaching', err);
      return { ok: false, reason: String(err) };
    });
  } catch (err) {
    console.warn('[AudioLab] early claim failed; Jellyfin playback is unaffected', err);
  }
})();

export { AudioLab };
