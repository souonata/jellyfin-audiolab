/**
 * Taking ownership of Jellyfin's audio element.
 *
 * createMediaElementSource() can be called once per element, ever, and the routing
 * it establishes is irreversible. Jellyfin's own audio normalization competes for
 * that same call — and it is ON BY DEFAULT (an absent setting reads as "TrackGain",
 * verified on a live server, EVIDENCE.md E-003). So the order of operations here is
 * load-bearing, not stylistic.
 *
 * Path A (primary) — claim before Jellyfin does. Proven end-to-end in E-003.
 * Path B (fallback) — Jellyfin got there first; splice downstream of its gain node.
 * Path C — neither worked. Fail closed and say so.
 */

const NORM_SUFFIX = '-selectAudioNormalization';
const PRIOR_KEY = 'audiolab.priorNormalization';
const ELEMENT_CLASS = 'mediaPlayerAudio';

export const ClaimPath = { A: 'A', B: 'B', C: 'C' };

/**
 * Read/write Jellyfin's normalization setting.
 *
 * Absent is NOT "off" — jellyfin-web reads `this.get(...) || "TrackGain"`, so a
 * missing key means normalization is ON. Restoring therefore means *removing* the
 * key, not writing "Off" into it. Getting this backwards would silently leave every
 * user without Jellyfin's normalization forever after an uninstall (PLAN-CRITIQUE
 * P1-11).
 */
export const normalization = {
  key: (userId) => `${userId}${NORM_SUFFIX}`,

  /** @returns {string|null} null means absent, i.e. ON by default */
  read(storage, userId) {
    return storage.getItem(this.key(userId));
  },

  /** Remember what we found so uninstall can put it back exactly. */
  rememberPrior(storage, userId) {
    if (storage.getItem(PRIOR_KEY) !== null) return; // already captured; don't overwrite
    const prior = this.read(storage, userId);
    storage.setItem(PRIOR_KEY, JSON.stringify({ userId, value: prior }));
  },

  takeOver(storage, userId) {
    this.rememberPrior(storage, userId);
    storage.setItem(this.key(userId), 'Off');
  },

  /** Put Jellyfin's setting back exactly as it was. Safe to call twice. */
  restore(storage, userId) {
    let prior = null;
    try { prior = JSON.parse(storage.getItem(PRIOR_KEY) || 'null'); } catch { /* corrupt: fall through */ }
    const target = prior && prior.userId === userId ? prior.value : null;
    if (target === null || target === undefined) storage.removeItem(this.key(userId));
    else storage.setItem(this.key(userId), target);
    storage.removeItem(PRIOR_KEY);
    return target;
  },

  /**
   * Fallback when the user id is not known yet (deep link straight into playback).
   * @returns {string[]} user ids that have the key present
   */
  findUserIds(storage) {
    const ids = [];
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k && k.endsWith(NORM_SUFFIX)) ids.push(k.slice(0, -NORM_SUFFIX.length));
    }
    return ids;
  },
};

/**
 * Create (or adopt) the audio element Jellyfin will use.
 *
 * jellyfin-web resolves its element as
 *   this._mediaElement || document.querySelector('.mediaPlayerAudio') || <create one>
 * so putting ours in the DOM first makes it adopt ours. Confirmed on a live server:
 * after playback started, `sameElement === true` and exactly one <audio> existed.
 *
 * @param {Document} doc
 * @returns {{element:HTMLAudioElement, adopted:boolean}}
 */
export function ensureAudioElement(doc) {
  const existing = doc.querySelector(`audio.${ELEMENT_CLASS}`);
  if (existing) return { element: /** @type {HTMLAudioElement} */ (existing), adopted: true };
  const el = doc.createElement('audio');
  el.classList.add(ELEMENT_CLASS, 'hide');
  doc.body.appendChild(el);
  return { element: el, adopted: false };
}

/**
 * Run `fn` on the first real user gesture.
 *
 * Capture phase and synchronous, deliberately. We win the race against Jellyfin
 * only because its graph is built inside a dynamic-import `.then()` — an async
 * continuation of the same gesture. A listener in the bubble phase, or one that
 * awaits anything before calling createMediaElementSource, forfeits that lead
 * (PLAN-CRITIQUE P1-13).
 *
 * @returns {() => void} cancel
 */
export function onFirstGesture(target, fn) {
  const events = ['pointerdown', 'keydown', 'touchstart'];
  let done = false;
  const handler = (ev) => {
    if (done || !ev.isTrusted) return; // synthetic events do not unlock autoplay
    done = true;
    cancel();
    fn(ev);
  };
  const cancel = () => events.forEach((e) => target.removeEventListener(e, handler, true));
  events.forEach((e) => target.addEventListener(e, handler, true)); // true = capture
  return cancel;
}

/**
 * Build the AudioContext and take the one-shot source node.
 *
 * @param {HTMLAudioElement} element
 * @param {object} [opts]
 * @param {typeof AudioContext} [opts.AudioContextCtor]
 * @param {() => {gainNode?:AudioNode}|null} [opts.getJellyfinPlayer] for Path B
 * @returns {{path:string, ctx:AudioContext|null, source:AudioNode|null,
 *            upstream:AudioNode|null, error:string|null}}
 */
/**
 * Prove Web Audio actually passes samples before we bet the user's playback on it.
 *
 * WHY THIS EXISTS — it cost a real outage. createMediaElementSource() permanently
 * re-routes the element's audio into the graph and **cannot be undone**. If the
 * graph then produces nothing, playback is dead for the rest of the page's life and
 * Jellyfin shows "Playback Error". That is exactly what happened on a production
 * server with Brave's fingerprinting shields on: the call succeeded, the audio never
 * arrived, and music stopped working entirely until AudioLab was uninstalled.
 *
 * Privacy shields (Brave, hardened Firefox, some extensions) may farble, mute or
 * stub Web Audio while still exposing the API surface, so feature-detection is not
 * enough — the only honest test is to render samples and look at them.
 *
 * A 128-frame offline render costs well under a millisecond and turns an
 * irreversible gamble into a checked precondition. If it fails we simply never
 * claim the element: Jellyfin keeps full control and plays normally, and AudioLab
 * reports itself unavailable. Degrading is always better than breaking playback.
 *
 * @param {typeof OfflineAudioContext} [OfflineCtor]
 * @returns {{ok:boolean, reason?:string}}
 */
export function selfTestWebAudio(OfflineCtor) {
  const Offline = OfflineCtor || window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!Offline) return { ok: false, reason: 'OfflineAudioContext unavailable' };
  try {
    const ctx = new Offline(1, 128, 44100);
    const buf = ctx.createBuffer(1, 128, 44100);
    const d = buf.getChannelData(0);
    for (let i = 0; i < 128; i++) d[i] = 0.5;   // DC, trivially detectable
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(ctx.destination);
    src.start();
    // startRendering is async; we cannot block, so validate synchronously what we
    // can and let the async result gate the claim in the caller.
    return { ok: true, pending: ctx.startRendering().then((rendered) => {
      const out = rendered.getChannelData(0);
      let peak = 0;
      for (let i = 0; i < out.length; i++) peak = Math.max(peak, Math.abs(out[i]));
      // Shields typically zero or heavily attenuate the signal. Anything near the
      // 0.5 we put in means the graph is genuinely carrying audio.
      return peak > 0.4
        ? { ok: true, peak }
        : { ok: false, reason: `Web Audio produced no usable signal (peak ${peak.toFixed(4)}) — `
                             + 'a privacy shield or extension is likely blocking it' };
    }).catch((e) => ({ ok: false, reason: 'Web Audio render failed: ' + (e && e.message) })) };
  } catch (e) {
    return { ok: false, reason: 'Web Audio unusable: ' + (e && e.message) };
  }
}

export function claimSource(element, opts = {}) {
  const Ctor = opts.AudioContextCtor || window.AudioContext || window.webkitAudioContext;
  if (!Ctor) return { path: ClaimPath.C, ctx: null, source: null, upstream: null, error: 'Web Audio API unavailable' };

  // latencyHint 'playback' asks for a larger buffer: we are not interactive and a
  // dropout costs far more than latency does. No sampleRate override — forcing one
  // makes Blink insert a second resampler in MediaElementAudioSourceHandler.
  let ctx;
  try { ctx = new Ctor({ latencyHint: 'playback' }); }
  catch { ctx = new Ctor(); }

  try {
    const source = ctx.createMediaElementSource(element);
    return { path: ClaimPath.A, ctx, source, upstream: null, error: null };
  } catch (err) {
    // InvalidStateError means someone already owns this element — almost certainly
    // Jellyfin's normalization graph, since it is on by default.
    const player = opts.getJellyfinPlayer ? opts.getJellyfinPlayer() : null;
    const jfGain = player && player.gainNode;
    if (jfGain && jfGain.context) {
      // Path B: splice into *their* context. Nodes cannot cross contexts, so we must
      // adopt theirs rather than keep the one we just made.
      try { ctx.close(); } catch { /* nothing depends on it */ }
      return { path: ClaimPath.B, ctx: jfGain.context, source: null, upstream: jfGain, error: null };
    }
    return { path: ClaimPath.C, ctx: null, source: null, upstream: null,
             error: (err && err.name) || 'claim failed' };
  }
}

/**
 * What Path B costs the user, stated plainly so the UI can show it.
 *
 * Under Path B, Jellyfin owns the gain node: it rewrites `gain.value` with no ramp
 * on every track start (including a hard `= 1` when a track has no loudness data),
 * and on Safari on every volumechange. We read it and never write it. That means
 * AudioLab's own normalization — ramping, selectable targets, album mode — is
 * unavailable, and Jellyfin's un-ramped per-track step is still audible.
 * PLAN-CRITIQUE P1-9: this degradation must be surfaced, not hidden.
 */
export const PATH_B_LIMITATIONS = Object.freeze({
  loudnessNormalization: false,
  selectableTarget: false,
  albumMode: false,
  smoothTrackTransitions: false,
  equalizer: true,
  limiter: true,
  message: 'Reduced mode: Jellyfin owns loudness normalization in this session. The equalizer works; AudioLab loudness controls are unavailable until you reload.',
});
