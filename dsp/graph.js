/**
 * The live Web Audio graph.
 *
 * Chain (single context, built once, never torn down):
 *
 *   MediaElementAudioSourceNode
 *     -> volComp     (Safari only; see SAFARI note)
 *     -> normGain    (loudness normalization, Phase 4)
 *     -> headroom    (auto attenuation so boosts cannot clip)
 *     -> BQ1..BQ10   (the EQ)
 *     -> analyser    (watchdog tap; pass-through)
 *     -> destination
 *
 * The limiter (Phase 5) will be inserted between the EQ and the analyser.
 */

import { buildBands, chainCoeffs, autoHeadroom, loudnessDeltaDb, clampGainDb, GAIN_MIN_DB, GAIN_MAX_DB } from './bands.js';
import { chainResponseDb, logFreqs } from './coeffs.js';
import { applyIntensity, baseGainFromEffective, DEFAULT_INTENSITY, normalizeIntensity } from './intensity.js';
import { solveBandGains } from './solver.js';

/**
 * Gain-ramp time constant. ~45 ms to settle (3 * TC).
 *
 * MEASURED sideband suppression on a 1 kHz tone during a 0 -> +12 dB change
 * (Blackman-Harris windowed DFT, worst component outside 1 kHz +/-100 Hz):
 *
 *   30 ms  -73.9 dBc      60 ms  -78.8 dBc
 *   45 ms  -77.0 dBc      90 ms  -81.1 dBc   <- shipped: 45 ms
 *
 * The level is set by ramp DURATION, not curve shape: roughly 6 dB per doubling.
 * A 30 ms raised-cosine via setValueCurveAtTime measured -71.8 dBc, i.e. WORSE than
 * setTargetAtTime at the same duration, because setValueCurveAtTime interpolates
 * linearly between the supplied points and adds corners of its own.
 *
 * 45 ms is the compromise: still immediate to the hand, 3 dB cleaner than 30 ms,
 * and ~60 dB below audibility. Reaching the plan's -80 dBc would need ~90 ms, which
 * is perceptibly laggy on a slider drag. setTargetAtTime is also kept because it
 * retargets gracefully mid-ramp via cancelAndHoldAtTime -- setValueCurveAtTime
 * throws on overlapping curves, which a dragging finger produces constantly.
 */
const RAMP_TC = 0.015;
const RAMP_SETTLE = 0.06;  // seconds we consider a ramp "done"

export class EqGraph {
  /**
   * @param {AudioContext} ctx
   * @param {MediaElementAudioSourceNode|AudioNode} source already-claimed source node
   * @param {object} [opts]
   * @param {boolean} [opts.safariVolumeCompensation=false]
   */
  constructor(ctx, source, opts = {}) {
    this.ctx = ctx;
    this.source = source;
    this.bands = buildBands();
    this.sampleRate = ctx.sampleRate;

    /** Canonical 1x curve. Intensity is always derived from this, never accumulated. */
    this.baseRequestedDb = new Array(this.bands.length).fill(0);
    this.intensity = DEFAULT_INTENSITY;
    this.intensityMultiplier = 1;
    this.intensityClampedBands = [];
    /** Audible, safely bounded curve. The solver turns this into filter gains. */
    this.requestedDb = new Array(this.bands.length).fill(0);
    /** What we actually set on the filters. */
    this.solvedDb = new Array(this.bands.length).fill(0);

    this.enabled = false;
    this.autoHeadroomEnabled = true;
    this.preampDb = 0;
    this.userPreampDb = 0;

    // SAFARI: its gain is absolute rather than relative to element.volume, so the
    // element's own volume has to be folded in by hand. Left at unity elsewhere.
    this.volComp = ctx.createGain();
    this.normGain = ctx.createGain();
    this.headroom = ctx.createGain();
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    this.analyser.smoothingTimeConstant = 0;
    this._safariComp = !!opts.safariVolumeCompensation;

    this.filters = this.bands.map((b) => {
      const f = ctx.createBiquadFilter();
      f.type = b.type;
      f.frequency.value = b.frequencyHz;
      f.Q.value = b.q;
      f.gain.value = 0;
      return f;
    });

    // Wire once. Nothing in this graph is ever disconnected while audio is live:
    // disconnecting mid-stream truncates the filters' impulse tail, which is a click.
    // Kept so the chain can be abandoned later. See recoverByBypass().
    this.head = source;

    let node = source;
    for (const n of [this.volComp, this.normGain, this.headroom, ...this.filters, this.analyser]) {
      node.connect(n);
      node = n;
    }
    node.connect(ctx.destination);

    this._probeBuf = new Float32Array(this.analyser.fftSize);
  }

  /** Ramp an AudioParam without a step discontinuity. */
  _ramp(param, value) {
    const t = this.ctx.currentTime;
    // cancelAndHoldAtTime keeps the current *ramped* value as the new start point;
    // cancelScheduledValues alone would snap back to the last set value = a click.
    if (typeof param.cancelAndHoldAtTime === 'function') param.cancelAndHoldAtTime(t);
    param.setTargetAtTime(value, t, RAMP_TC);
  }

  /**
   * Apply the current requested curve to the filters.
   * Bypass is implemented by targeting all-zero rather than by rerouting: a biquad at
   * exactly 0 dB is bit-exact identity (measured, EVIDENCE.md E-002 T2), so ramping
   * the bands to zero *is* a true bypass. A dry/wet crossfade would comb-filter,
   * because the chain has ~8.9 ms of group delay at 31 Hz.
   */
  _apply() {
    const target = this.enabled ? this.requestedDb : new Array(this.bands.length).fill(0);

    const solved = this.enabled
      ? solveBandGains(this.bands, target, this.sampleRate)
      : { gainsDb: target.slice(), residualDb: 0, clamped: false, converged: true };

    this.solvedDb = solved.gainsDb;
    this.lastSolve = solved;

    for (let i = 0; i < this.filters.length; i++) this._ramp(this.filters[i].gain, solved.gainsDb[i]);

    // Two different questions, and for a long time only the first was asked:
    //   peak-based  — "how far down so NOTHING clips"  (safe, but always pessimistic)
    //   loudness    — "how far down so it sounds the SAME level as flat"
    // Peak-based alone made every boosting preset audibly quieter than Flat, because a
    // +3 dB bump in two narrow places dragged the entire track down 4 dB. Quieter reads
    // as worse, so it quietly rigged every comparison the listener made.
    //
    // With the limiter in the chain we can afford the loudness-matched value and let
    // the limiter do exactly what it exists for: catch the peaks. Without it, the
    // pessimistic value is the only protection and stays mandatory.
    //
    // Never above 0 dB: a net-cut preset removed energy and should sound like it. Adding
    // makeup gain there would just feed an already-loud master into the limiter.
    let head = 0;
    if (this.enabled && this.autoHeadroomEnabled) {
      const peakSafe = autoHeadroom(this.bands, solved.gainsDb, this.sampleRate).preampDb;
      const matched = Math.min(0, -loudnessDeltaDb(this.bands, solved.gainsDb, this.sampleRate));
      this.peakSafeDb = peakSafe;
      this.loudnessMatchedDb = matched;
      // Both are <= 0; max() picks the gentler of the two.
      head = this.limiterAvailable ? Math.max(peakSafe, matched) : peakSafe;
      this.headroomMode = this.limiterAvailable ? 'loudness-matched' : 'peak-safe';
    } else {
      this.peakSafeDb = 0; this.loudnessMatchedDb = 0; this.headroomMode = 'off';
    }
    this.preampDb = head;
    this._ramp(this.headroom.gain, Math.pow(10, (head + this.userPreampDb) / 20));

    return solved;
  }

  /**
   * Last resort: abandon the chain and wire the source straight to the speakers.
   *
   * createMediaElementSource() is irreversible — once an element's audio is routed
   * into a graph it can never go back to playing on its own. So if the graph turns out
   * to produce digital silence on some device we cannot test here, the user does not
   * lose the equalizer, they lose their music. That is not a trade anyone agreed to.
   *
   * This gives up the DSP and restores audio. It is one-way on purpose: splicing the
   * filters back into a live stream needs disconnect(), which truncates their impulse
   * tail and clicks. A reload re-enables everything.
   *
   * Only the SilenceWatchdog triggers it, and only on its strict predicate — output
   * peak EXACTLY zero while currentTime advances, unmuted, context running. Quiet
   * music never satisfies that; a broken graph always does.
   */
  recoverByBypass() {
    if (this._bypassed) return { ok: false, reason: 'already bypassed' };
    if (!this.head) return { ok: false, reason: 'no source node to re-route' };
    try {
      this.head.disconnect();
      this.head.connect(this.ctx.destination);
      this._bypassed = true;
      this.bypassed = true;
      this.enabled = false;
      return { ok: true };
    } catch (err) {
      return { ok: false, reason: (err && err.message) || String(err) };
    }
  }

  _refreshIntensityCurve() {
    const scaled = applyIntensity(this.baseRequestedDb, this.intensity);
    this.baseRequestedDb = this.bands.map((_, i) => scaled.canonicalDb[i] ?? 0);
    this.intensity = scaled.id;
    this.intensityMultiplier = scaled.multiplier;
    this.requestedDb = this.bands.map((_, i) => scaled.effectiveDb[i] ?? 0);
    this.intensityClampedBands = scaled.clampedIndices.filter((i) => i < this.bands.length);
  }

  /**
   * @param {number} index
   * @param {number} db audible dB at the currently selected intensity
   */
  setBandGain(index, db) {
    if (index < 0 || index >= this.bands.length) throw new RangeError(`band ${index}`);
    this.baseRequestedDb[index] = baseGainFromEffective(db, this.intensity);
    this._refreshIntensityCurve();
    return this._apply();
  }

  /** Set the canonical 1x curve (presets, reset and restored state use this path). */
  setCurve(gainsDb) {
    this.baseRequestedDb = this.bands.map((_, i) => clampGainDb(gainsDb[i] ?? 0));
    this._refreshIntensityCurve();
    return this._apply();
  }

  /** Re-derive the audible curve from the canonical base; never compounds. */
  setIntensity(intensity) {
    this.intensity = normalizeIntensity(intensity);
    this._refreshIntensityCurve();
    return this._apply();
  }

  intensityInfo() {
    return {
      id: this.intensity,
      multiplier: this.intensityMultiplier,
      clampedIndices: this.intensityClampedBands.slice(),
      clamped: this.intensityClampedBands.length > 0,
    };
  }

  /** @param {boolean} on */
  setEnabled(on) {
    this.enabled = !!on;
    return this._apply();
  }

  /** Additional user trim on top of automatic headroom. @param {number} db */
  setUserPreamp(db) {
    const n = Number(db);
    this.userPreampDb = Number.isFinite(n) ? Math.min(6, Math.max(-15, n)) : 0;
    return this._apply();
  }

  /**
   * Load and splice in the limiter worklet.
   *
   * MUST be awaited before any audio flows. `addModule()` is async and takes a URL,
   * so it can fail long after the graph exists — a strict CSP, a 404 from a partly
   * installed asset directory, or a browser without AudioWorklet. Splicing a node
   * into a live chain is not an option: disconnecting mid-stream truncates the
   * filters' impulse tail, which is an audible click. So the limiter is inserted
   * while the graph is still silent, or not at all.
   *
   * On failure the engine keeps working, but automatic headroom becomes mandatory
   * (see setAutoHeadroom) because it is then the only thing preventing clipping.
   *
   * @param {string} moduleUrl
   * @param {object} [opts]
   * @param {number} [opts.ceilingDb=-1]
   * @param {number} [opts.lookahead=128]
   * @returns {Promise<{ok:boolean, reason?:string}>}
   */
  async attachLimiter(moduleUrl, opts = {}) {
    const { ceilingDb = -1, lookahead = 128 } = opts;
    if (this.limiter) return { ok: true };
    if (!this.ctx.audioWorklet || typeof AudioWorkletNode === 'undefined') {
      this.limiterAvailable = false;
      this.limiterError = 'AudioWorklet is not supported in this browser';
      return this._apply(), { ok: false, reason: this.limiterError };
    }
    try {
      await this.ctx.audioWorklet.addModule(moduleUrl);
      return this.attachLoadedLimiter({ ceilingDb, lookahead });
    } catch (err) {
      this.limiterAvailable = false;
      this.limiterError = (err && err.message) || 'limiter failed to load';
      this._apply();   // re-assert headroom now that it is the only protection
      return { ok: false, reason: this.limiterError };
    }
  }

  /**
   * Insert a limiter whose processor module is already loaded in this AudioContext.
   *
   * Video uses this synchronous path. Its element is born inside Jellyfin's play()
   * flow, so awaiting addModule there would let decoded audio start before the graph
   * was complete and require a live disconnect. The video context preloads the module
   * while the library UI is idle, then calls this method during loadstart.
   */
  attachLoadedLimiter({ ceilingDb = -1, lookahead = 128 } = {}) {
    if (this.limiter) return { ok: true };
    if (typeof AudioWorkletNode === 'undefined') {
      this.limiterAvailable = false;
      this.limiterError = 'AudioWorklet is not supported in this browser';
      this._apply();
      return { ok: false, reason: this.limiterError };
    }
    const last = this.filters[this.filters.length - 1];
    let node = null;
    try {
      node = new AudioWorkletNode(this.ctx, 'audiolab-limiter', {
        processorOptions: { lookahead },
      });
      node.parameters.get('ceiling').value = Math.pow(10, ceilingDb / 20);
      node.port.onmessage = (e) => { this.limiterReport = e.data; };

      // Splice between the last filter and the analyser. Safe here only because
      // this runs before playback; the caller guarantees that by awaiting it.
      last.disconnect();
      last.connect(node);
      node.connect(this.analyser);

      this.limiter = node;
      this.limiterAvailable = true;
      this.limiterError = null;
      // Headroom depends on whether a limiter exists, and until this moment it did not.
      this._apply();
      return { ok: true };
    } catch (err) {
      // A constructor/connect failure must not leave the media element routed into a
      // disconnected graph. Restore the pre-limiter edge before reporting fallback.
      try { last.disconnect(); } catch { /* already disconnected */ }
      try { node && node.disconnect(); } catch { /* not connected */ }
      try { last.connect(this.analyser); } catch { /* watchdog will attempt bypass */ }
      this.limiterAvailable = false;
      this.limiterError = (err && err.message) || 'limiter failed to load';
      this._apply();   // re-assert headroom now that it is the only protection
      return { ok: false, reason: this.limiterError };
    }
  }

  /** Release a graph whose media element has been permanently removed. */
  dispose() {
    const nodes = [this.source, this.volComp, this.normGain, this.headroom,
      ...this.filters, this.limiter, this.analyser].filter(Boolean);
    for (const node of nodes) {
      try { node.disconnect(); } catch { /* teardown is best-effort */ }
    }
    this._disposed = true;
  }

  /**
   * @param {boolean} on
   * Refuses to turn off while the limiter is absent: with neither, a boosted preset
   * clips outright, and silently allowing that would contradict everything else here.
   */
  setAutoHeadroom(on) {
    if (!on && this.limiterAvailable === false) {
      return { refused: true,
               reason: 'Automatic headroom cannot be disabled while the limiter is unavailable — '
                     + 'it is the only protection against clipping in this session.' };
    }
    this.autoHeadroomEnabled = !!on;
    return this._apply();
  }

  /** Loudness normalization gain, in dB. Ramped so track boundaries do not step. */
  setNormalizationDb(db) {
    const n = Number.isFinite(db) ? db : 0;
    this._ramp(this.normGain.gain, Math.pow(10, n / 20));
    this.normalizationDb = n;
  }

  /** SAFARI only: fold element.volume into the graph. */
  setElementVolume(volume) {
    if (!this._safariComp) return;
    this._ramp(this.volComp.gain, Math.max(0, Math.min(1, volume)));
  }

  /**
   * The curve to draw. This is the *displayed* response and it is exact: the
   * analytic model matches the browser's own filters to 0.0000 dB (E-002 T1).
   * Includes preamp so what the user sees is what leaves the chain.
   * @param {number} [points=256]
   */
  responseCurve(points = 256) {
    const freqsHz = logFreqs(20, Math.min(20000, this.sampleRate / 2 - 1), points);
    const db = chainResponseDb(chainCoeffs(this.bands, this.solvedDb, this.sampleRate), freqsHz, this.sampleRate);
    const trim = this.preampDb + this.userPreampDb;
    const responseDb = Array.from(db, (v) => v + trim);
    return { freqsHz, responseDb };
  }

  /**
   * How far the delivered response is from what the sliders asked for.
   * A 10-band octave EQ cannot realise every curve (E-004 §5); rather than lie, the
   * UI reports this and draws the true curve.
   */
  fidelity() {
    const s = this.lastSolve;
    if (!s) return { residualDb: 0, exact: true, clamped: false };
    return { residualDb: s.residualDb, exact: s.residualDb <= 0.25, clamped: !!s.clamped };
  }

  /** Peak sample magnitude at the graph output, for the watchdog. */
  outputPeak() {
    this.analyser.getFloatTimeDomainData(this._probeBuf);
    let peak = 0;
    for (let i = 0; i < this._probeBuf.length; i++) {
      const a = Math.abs(this._probeBuf[i]);
      if (a > peak) peak = a;
    }
    return peak;
  }

  /** Seconds until scheduled ramps have effectively settled. */
  get settleSeconds() { return RAMP_SETTLE; }

  static get GAIN_RANGE() { return { min: GAIN_MIN_DB, max: GAIN_MAX_DB }; }
}
