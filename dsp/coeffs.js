/**
 * Biquad coefficients + magnitude response, matching the Web Audio spec exactly.
 *
 * This is the analytic "oracle". Every number the UI draws and every headroom
 * decision comes from here — never from probing live nodes, whose AudioParams are
 * mid-ramp and would give transient values.
 *
 * Formulas are the Audio EQ Cookbook (RBJ) as adopted verbatim by the Web Audio
 * spec (§ BiquadFilterNode filter definitions). Shelving filters are pinned to
 * S = 1, which is what BiquadFilterNode uses and why its `Q` is ignored for
 * lowshelf/highshelf.
 *
 * Validated against BiquadFilterNode.getFrequencyResponse() in tests/measure.html
 * (Phase 2 criterion 3, gate: <= 0.01 dB max deviation).
 */

/** @typedef {'peaking'|'lowshelf'|'highshelf'} BiquadType */

/**
 * Normalized biquad coefficients (a0 divided out), matching the difference equation
 *   y[n] = b0*x[n] + b1*x[n-1] + b2*x[n-2] - a1*y[n-1] - a2*y[n-2]
 * @typedef {{b0:number,b1:number,b2:number,a1:number,a2:number}} Coeffs
 */

/** Identity (unity gain, no phase shift) — used for a 0 dB band. */
const IDENTITY = { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 };

/**
 * @param {BiquadType} type
 * @param {number} freqHz   center/corner frequency
 * @param {number} gainDb    peak/shelf gain in dB
 * @param {number} q         quality factor (ignored for shelves — S=1 is forced)
 * @param {number} sampleRate
 * @returns {Coeffs}
 */
export function biquadCoeffs(type, freqHz, gainDb, q, sampleRate) {
  // A 0 dB band must be *exactly* transparent, not merely close. Computing the
  // general form at gainDb=0 yields b==a and cancels algebraically, but in floating
  // point it leaves ~1e-17 residue that accumulates across 10 stages. Short-circuit.
  if (gainDb === 0) return { ...IDENTITY };

  // Above Nyquist the cookbook formulas degenerate (sin(w0) wraps). Clamp so a
  // 16 kHz band stays sane at 32 kHz sample rates.
  const nyquist = sampleRate / 2;
  const f0 = Math.min(Math.max(freqHz, 1e-6), nyquist * 0.999);

  const A = Math.pow(10, gainDb / 40);
  const w0 = (2 * Math.PI * f0) / sampleRate;
  const cosw0 = Math.cos(w0);
  const sinw0 = Math.sin(w0);

  let b0, b1, b2, a0, a1, a2;

  if (type === 'peaking') {
    const alpha = sinw0 / (2 * Math.max(q, 1e-4));
    b0 = 1 + alpha * A;
    b1 = -2 * cosw0;
    b2 = 1 - alpha * A;
    a0 = 1 + alpha / A;
    a1 = -2 * cosw0;
    a2 = 1 - alpha / A;
  } else {
    // Shelves: S = 1  =>  (A + 1/A)(1/S - 1) + 2  =  2
    const alpha = (sinw0 / 2) * Math.SQRT2;
    const twoSqrtAalpha = 2 * Math.sqrt(A) * alpha;
    if (type === 'lowshelf') {
      b0 = A * (A + 1 - (A - 1) * cosw0 + twoSqrtAalpha);
      b1 = 2 * A * (A - 1 - (A + 1) * cosw0);
      b2 = A * (A + 1 - (A - 1) * cosw0 - twoSqrtAalpha);
      a0 = A + 1 + (A - 1) * cosw0 + twoSqrtAalpha;
      a1 = -2 * (A - 1 + (A + 1) * cosw0);
      a2 = A + 1 + (A - 1) * cosw0 - twoSqrtAalpha;
    } else if (type === 'highshelf') {
      b0 = A * (A + 1 + (A - 1) * cosw0 + twoSqrtAalpha);
      b1 = -2 * A * (A - 1 + (A + 1) * cosw0);
      b2 = A * (A + 1 + (A - 1) * cosw0 - twoSqrtAalpha);
      a0 = A + 1 - (A - 1) * cosw0 + twoSqrtAalpha;
      a1 = 2 * (A - 1 - (A + 1) * cosw0);
      a2 = A + 1 - (A - 1) * cosw0 - twoSqrtAalpha;
    } else {
      throw new TypeError(`unknown biquad type: ${type}`);
    }
  }

  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

/**
 * |H(e^{jw})| for one biquad, as a linear magnitude.
 *
 * Evaluated directly rather than via a complex-number helper: this runs inside the
 * response-curve redraw and the headroom solve, both of which are on the slider
 * drag path.
 *
 * @param {Coeffs} c
 * @param {number} freqHz
 * @param {number} sampleRate
 * @returns {number} linear magnitude (1 = unity)
 */
export function magnitudeAt(c, freqHz, sampleRate) {
  const w = (2 * Math.PI * freqHz) / sampleRate;
  const cw = Math.cos(w);
  const sw = Math.sin(w);
  const c2w = Math.cos(2 * w);
  const s2w = Math.sin(2 * w);

  // e^{-jw} = cos(w) - j sin(w)  =>  imaginary parts carry a minus sign.
  const numRe = c.b0 + c.b1 * cw + c.b2 * c2w;
  const numIm = -(c.b1 * sw + c.b2 * s2w);
  const denRe = 1 + c.a1 * cw + c.a2 * c2w;
  const denIm = -(c.a1 * sw + c.a2 * s2w);

  const denMagSq = denRe * denRe + denIm * denIm;
  if (denMagSq === 0) return Infinity;
  return Math.sqrt((numRe * numRe + numIm * numIm) / denMagSq);
}

/**
 * Combined magnitude response of a cascade, in dB.
 *
 * Series biquads multiply in the linear domain, so this sums their dB
 * contributions. Cascading is exact here because each stage is LTI.
 *
 * @param {Coeffs[]} chain
 * @param {number[]} freqsHz
 * @param {number} sampleRate
 * @returns {Float64Array} response in dB, one entry per requested frequency
 */
export function chainResponseDb(chain, freqsHz, sampleRate) {
  const out = new Float64Array(freqsHz.length);
  for (let i = 0; i < freqsHz.length; i++) {
    let mag = 1;
    for (let s = 0; s < chain.length; s++) {
      mag *= magnitudeAt(chain[s], freqsHz[i], sampleRate);
    }
    // 1e-12 floor keeps a fully-cancelled bin from returning -Infinity and
    // poisoning downstream max()/min() reductions.
    out[i] = 20 * Math.log10(Math.max(mag, 1e-12));
  }
  return out;
}

/**
 * Log-spaced frequency grid. Used for the response curve and for peak search.
 * @param {number} fromHz @param {number} toHz @param {number} count
 * @returns {number[]}
 */
export function logFreqs(fromHz, toHz, count) {
  const out = new Array(count);
  const ratio = Math.log(toHz / fromHz);
  for (let i = 0; i < count; i++) out[i] = fromHz * Math.exp((ratio * i) / (count - 1));
  return out;
}
