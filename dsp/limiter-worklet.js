/**
 * Lookahead peak limiter (AudioWorkletProcessor).
 *
 * WHY A WORKLET AND NOT DynamicsCompressorNode
 * Blink's compressor cannot guarantee a ceiling, for three independent reasons in
 * its own source: kMaxRatioValue = 20 (no infinity:1), a hardcoded 6 ms pre-delay
 * you cannot disable, and an undocumented perceptual makeup that *raises* output
 * after compression. A limiter that might exceed its ceiling is not a limiter.
 *
 * THE GAIN ENVELOPE (PLAN-CRITIQUE P0-4)
 * The plan specified "attack = lookahead, one-pole gain smoother". That cannot work:
 * a one-pole approach is asymptotic, so at the instant the peak arrives the gain has
 * not yet reached the required attenuation, and the ceiling is exceeded. Instead:
 *
 *   r[n] = required gain for sample n            (ceiling / |x[n]|, capped at 1)
 *   m[n] = running MIN of r over L samples       (starts ducking before the peak)
 *   g[n] = running MEAN of m over L samples      (smooths without overshooting)
 *
 * The mean-of-minima construction is what makes this provable rather than hopeful:
 * every term averaged into g[n] is itself a minimum taken over a window that
 * contains the sample being scaled, so each term is <= that sample's required gain,
 * and therefore so is their mean. Smoothing can only ever make the gain *lower*
 * than required, never higher — which is the safe direction.
 *
 * Two box passes also give a continuous, corner-free gain curve, so there is no
 * discontinuity to click.
 *
 * WHAT THIS GUARANTEES, EXACTLY (P0-5)
 * A **sample-peak** ceiling. Inter-sample (true) peaks can still exceed it after
 * reconstruction; they are measured elsewhere and reported, never limited here.
 * Do not describe this as a true-peak limiter.
 */

const DEFAULT_LOOKAHEAD = 128;

class AudioLabLimiter extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      // -1.0 dBFS = 0.8913. k-rate: the ceiling is a setting, not a signal.
      { name: 'ceiling', defaultValue: 0.8912509381337456, minValue: 0.001, maxValue: 1, automationRate: 'k-rate' },
      { name: 'bypass', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
    ];
  }

  constructor(options) {
    super();
    const opt = (options && options.processorOptions) || {};
    this.L = Math.max(8, Math.min(2048, opt.lookahead || DEFAULT_LOOKAHEAD));

    // Algorithmic latency is L-1, and the exact value is load-bearing.
    //
    // At sample n we average the minima m[k] for k in [n-L+1, n], where each
    // m[k] = min r over [k-L+1, k]. For the safety argument every one of those
    // windows must contain the sample we are about to scale — and the intersection
    // of all of them is the single index n-L+1. So the output must lag the input by
    // exactly L-1. An earlier version used 2L "one window for the min, one for the
    // mean", which sounds reasonable and is wrong: the scaled sample then falls
    // outside every window and the guarantee evaporates. It showed up as 738
    // hard-clamp events on a full-scale sweep — silent, since the clamp caught them.
    this.delayLen = this.L - 1;

    this.channels = 0;
    this.delay = [];        // per-channel delay lines
    this.rRing = new Float32Array(this.L).fill(1);   // required gains
    this.mRing = new Float32Array(this.L).fill(1);   // minima
    this.rIdx = 0; this.mIdx = 0;
    this.mSum = this.L;     // running sum for the mean, kept incrementally

    // Release: 100 ms is the usual compromise for music — long enough to stop the
    // gain following bass waveforms, short enough not to duck the track after a
    // transient. One-pole, and applied ONLY to upward recovery.
    this.gEnv = 1;
    const releaseSec = Math.max(0.005, opt.releaseSeconds || 0.1);
    this.releaseCoef = Math.exp(-1 / (releaseSec * sampleRate));

    this.clampEvents = 0;   // samples the hard clamp had to touch (must stay 0)
    this.maxGainReductionDb = 0;
    this._reportCountdown = 0;
  }

  _ensureChannels(n, blockSize) {
    if (this.channels === n) return;
    this.channels = n;
    this.delay = Array.from({ length: n }, () => new Float32Array(this.delayLen));
    this.dIdx = 0;
    this._blockSize = blockSize;
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || input.length === 0) return true;

    const nCh = Math.min(input.length, output.length);
    const frames = output[0].length;
    this._ensureChannels(nCh, frames);

    const ceiling = parameters.ceiling[0];
    const bypassed = parameters.bypass[0] >= 0.5;
    const L = this.L;

    for (let i = 0; i < frames; i++) {
      // Link every channel: one gain for all, or the stereo/surround image shifts
      // under limiting. The AudioWorkletNode deliberately uses dynamic output channel
      // count so movie centre/surround channels are never discarded before downmix.
      let peak = 0;
      for (let c = 0; c < nCh; c++) {
        const a = Math.abs(input[c][i]);
        if (a > peak) peak = a;
      }

      const r = peak > ceiling ? ceiling / peak : 1;

      // --- stage 1: running minimum over L ---
      this.rRing[this.rIdx] = r;
      this.rIdx = (this.rIdx + 1) % L;
      // O(L) scan. L is 128 and this is the audio thread, but a monotonic deque
      // would add branch-heavy bookkeeping for ~128 float compares; measured cost
      // is well inside budget, and simple code is easier to prove correct.
      let m = 1;
      for (let k = 0; k < L; k++) { const v = this.rRing[k]; if (v < m) m = v; }

      // --- stage 2: running mean over L (incremental) ---
      this.mSum -= this.mRing[this.mIdx];
      this.mRing[this.mIdx] = m;
      this.mSum += m;
      this.mIdx = (this.mIdx + 1) % L;
      const gBox = this.mSum / L;

      // --- stage 3: release ---
      // Downward moves pass through untouched (gBox is already smoothed by the two
      // box passes). Upward recovery is deliberately slow.
      //
      // Without this the gain recovers as fast as the window slides — 2.67 ms at
      // L=128 — so on bass content the gain modulates at the waveform rate and
      // *becomes* distortion: a 100 Hz sine 6 dB over the ceiling measured 2.98 %
      // THD. Holding the gain down between peaks fixes it.
      //
      // Safety is untouched: gEnv <= gBox <= r[n] at every sample, because release
      // only ever approaches gBox from below and never crosses it.
      if (gBox <= this.gEnv) this.gEnv = gBox;
      else this.gEnv = gBox + (this.gEnv - gBox) * this.releaseCoef;
      const g = bypassed ? 1 : this.gEnv;

      // --- delay line, then apply gain to the DELAYED sample ---
      // Read and write the SAME slot, then advance: the value read was written
      // exactly delayLen samples ago. Writing at i and reading at i+1 would give
      // delayLen-1, and that one-sample skew breaks the alignment the safety proof
      // depends on — it showed up as 6320 hard-clamp events on a full-scale sweep.
      const d = this.dIdx;
      for (let c = 0; c < nCh; c++) {
        const delayed = this.delay[c][d];
        this.delay[c][d] = input[c][i];
        let y = delayed * g;
        // Backstop only. If this ever fires the envelope math is wrong, so it is
        // counted and surfaced rather than silently saving us.
        // Not applied when bypassed: bypass must be a true null, and clamping there
        // would quietly reshape any signal that happens to sit above the ceiling.
        if (!bypassed) {
          const over = Math.abs(y) - ceiling;
          if (over > 0) {
            y = y > 0 ? ceiling : -ceiling;
            // Count only excursions that exceed float32 rounding. The envelope is
            // exact in real arithmetic (g <= r for the scaled sample, by
            // construction), but these buffers are Float32Array: delayed*g is
            // computed in float64 and rounded on store, which can land half a ULP
            // above the ceiling. Counting those made the metric report 116
            // "failures" on a sweep where zero samples were actually audible-level
            // over the ceiling. The clamp still fires — safety first — but the
            // counter is reserved for genuine algorithmic failure, which is what it
            // exists to detect.
            if (over > 1e-6) this.clampEvents++;
          }
        }
        output[c][i] = y;
      }
      this.dIdx = (d + 1) % this.delayLen;

      if (g < 1) {
        const grDb = -20 * Math.log10(g);
        if (grDb > this.maxGainReductionDb) this.maxGainReductionDb = grDb;
      }
    }

    // Report roughly 10x/second; the main thread only needs it for a meter.
    this._reportCountdown -= frames;
    if (this._reportCountdown <= 0) {
      this._reportCountdown = Math.round(sampleRate / 10);
      this.port.postMessage({
        gainReductionDb: this.maxGainReductionDb,
        clampEvents: this.clampEvents,
        latencySamples: this.delayLen,
      });
      this.maxGainReductionDb = 0;
    }
    return true;
  }
}

registerProcessor('audiolab-limiter', AudioLabLimiter);
