/**
 * The 10-band topology, and the headroom math that depends on it.
 *
 * Band *types* are deliberately configurable. PLAN-CRITIQUE P0-1/2/3 established
 * that every solver number in the plan was measured on a 10x-peaking topology that
 * we do not ship, and that the two most-argued decisions (band 1 peaking vs
 * lowshelf, band 10 highshelf) sit outside every acceptance window. Making the
 * topology a parameter is what lets Phase 2 measure the variants instead of
 * arguing about them.
 */

import { biquadCoeffs, chainResponseDb, logFreqs, magnitudeAt } from './coeffs.js';
import { designFilters } from './lufs.js';

/** ISO octave centers, the de-facto standard for a 10-band graphic EQ. */
export const CENTER_FREQUENCIES = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];

/**
 * Q = 1.0, chosen by measurement — NOT the textbook 1/sqrt(2)... value.
 *
 * The cookbook Q for 1-octave bandwidth is sqrt(2) ~= 1.4142. Measured against the
 * shipped topology (EVIDENCE.md E-004) that is the wrong choice for a *music* EQ:
 *
 *   Q       broad curves (all+12, V, bass)   single band   ripple 62Hz-8kHz
 *   1.0     0.0001 dB                        1.7-2.5 dB    1.461   <- shipped
 *   1.2     0.0052 dB                        1.1-2.2 dB    2.265
 *   1.4142  --                               ~0.97 dB      3.151
 *
 * This is a genuine trade-off, not a tuning bug: a 10-band octave EQ cannot both
 * realise arbitrary independent per-band gains and stay flat between the centers.
 * Wide filters sum smoothly but cannot cut a narrow notch; narrow filters cut the
 * notch but leave dips between centers.
 *
 * Q=1.0 wins because real listening curves — genre presets, tilts, bass lifts —
 * are smooth, and it is the only value that meets the <=1.5 dB ripple gate. When a
 * user does drag a single band to an unreachable shape, the *displayed curve* is
 * exact (analytic model matches the audio to 0.0000 dB, E-002 T1), so the UI shows
 * what they will actually hear instead of the number they asked for.
 */
export const DEFAULT_Q = 1.0;

export const GAIN_MIN_DB = -12;
export const GAIN_MAX_DB = 12;

/**
 * `frequencyHz` is the filter's own corner/center. `targetHz` is the frequency the
 * slider promises the user. For peaking bands they are the same; for the edge
 * shelves they are deliberately different — see buildBands().
 * @typedef {{index:number, frequencyHz:number, targetHz:number, type:import('./coeffs.js').BiquadType, q:number, label:string}} BandSpec
 */

/** Human labels. The spec requires these be understandable, not just numeric. */
const LABELS = [
  'Sub-bass', 'Bass impact', 'Bass warmth', 'Low mids', 'Body',
  'Midrange', 'Presence', 'Clarity', 'Brilliance', 'Air',
];

/**
 * Corner frequencies for the edge shelves. These are NOT the band labels.
 *
 * MEASURED (EVIDENCE.md E-004). A Web Audio shelf delivers half its gain at its
 * own corner, so a shelf cornered on the band label under-delivers badly there:
 * a highshelf at 16 kHz saturates near +7 dB when asked for +12, even driven to
 * the +24 dB clamp. Placing each shelf's corner one octave *inside* the label —
 * 62 Hz for the 31 Hz band, 10 kHz for the 16 kHz band — lets it reach full gain
 * by the time it arrives at the label, and the solver absorbs the extra overlap
 * with the neighbouring band. That combination hits every label exactly *and*
 * holds the gain out to the audible edges, which neither pure peaking nor a
 * label-cornered shelf can do:
 *
 *   variant                    residual   20 Hz   31 Hz   16 kHz   20 kHz
 *   peak@31  / shelf@16k        5.000     4.63    12.00    7.00    11.51  (clamped)
 *   peak@31  / peak@16k         0.000     4.63    12.00   12.00     2.09
 *   shelf@62 / shelf@10k        0.008    11.94    12.00   12.01    12.02  <- shipped
 */
export const LOW_SHELF_CORNER_HZ = 62;
export const HIGH_SHELF_CORNER_HZ = 10000;

/**
 * Build the band layout.
 *
 * @param {object} [opts]
 * @param {'peaking'|'lowshelf'} [opts.lowBandType='lowshelf']
 * @param {'peaking'|'highshelf'} [opts.highBandType='highshelf']
 * @param {number} [opts.lowShelfCornerHz=LOW_SHELF_CORNER_HZ] ignored unless lowBandType is a shelf
 * @param {number} [opts.highShelfCornerHz=HIGH_SHELF_CORNER_HZ] ignored unless highBandType is a shelf
 * @param {number} [opts.q=DEFAULT_Q]
 * @returns {BandSpec[]}
 */
export function buildBands(opts = {}) {
  const {
    lowBandType = 'lowshelf',
    highBandType = 'highshelf',
    lowShelfCornerHz = LOW_SHELF_CORNER_HZ,
    highShelfCornerHz = HIGH_SHELF_CORNER_HZ,
    q = DEFAULT_Q,
  } = opts;
  const last = CENTER_FREQUENCIES.length - 1;
  return CENTER_FREQUENCIES.map((targetHz, index) => {
    const type = index === 0 ? lowBandType : index === last ? highBandType : 'peaking';
    let frequencyHz = targetHz;
    if (index === 0 && type === 'lowshelf') frequencyHz = lowShelfCornerHz;
    if (index === last && type === 'highshelf') frequencyHz = highShelfCornerHz;
    return { index, frequencyHz, targetHz, type, q, label: LABELS[index] };
  });
}

/**
 * Reject anything that is not a finite number and clamp to the legal range.
 * Preset files are untrusted input (they can be imported from anywhere), so this
 * is a security boundary, not just a convenience.
 *
 * @param {unknown} db
 * @returns {number} a finite gain within [GAIN_MIN_DB, GAIN_MAX_DB]
 */
export function clampGainDb(db) {
  const n = typeof db === 'number' ? db : Number(db);
  if (!Number.isFinite(n)) return 0;
  return Math.min(GAIN_MAX_DB, Math.max(GAIN_MIN_DB, n));
}

/**
 * Coefficients for the whole chain at a given set of gains.
 * @param {BandSpec[]} bands
 * @param {number[]} gainsDb
 * @param {number} sampleRate
 * @returns {import('./coeffs.js').Coeffs[]}
 */
export function chainCoeffs(bands, gainsDb, sampleRate) {
  return bands.map((b, i) =>
    biquadCoeffs(b.type, b.frequencyHz, clampGainDb(gainsDb[i]), b.q, sampleRate)
  );
}

/**
 * Combined response of the EQ at the given gains.
 * @param {BandSpec[]} bands
 * @param {number[]} gainsDb
 * @param {number} sampleRate
 * @param {number[]} [freqsHz]
 * @returns {{freqsHz:number[], responseDb:Float64Array}}
 */
export function eqResponse(bands, gainsDb, sampleRate, freqsHz) {
  const freqs = freqsHz ?? logFreqs(20, Math.min(20000, sampleRate / 2 - 1), 256);
  return {
    freqsHz: freqs,
    responseDb: chainResponseDb(chainCoeffs(bands, gainsDb, sampleRate), freqs, sampleRate),
  };
}

/**
 * Attenuation needed so the EQ cannot drive the signal into clipping.
 *
 * Peak of the magnitude response, not the sum of positive gains: overlapping
 * bands reinforce, so summing overstates it badly, while max-of-bands understates
 * it. Searching the real response is the only honest answer.
 *
 * This is a *headroom* figure, not a peak guarantee. It assumes the source itself
 * peaks at 0 dBFS. The limiter is what actually enforces the ceiling; see
 * DECISIONS.md P0-5 — inter-sample peaks are measured, never limited.
 *
 * @param {BandSpec[]} bands
 * @param {number[]} gainsDb
 * @param {number} sampleRate
 * @param {number} [safetyDb=1.0] extra margin above the measured peak
 * @returns {{peakDb:number, preampDb:number, peakFreqHz:number}}
 */
/**
 * How much the EQ changes PERCEIVED loudness, in dB.
 *
 * autoHeadroom() answers "how far must I turn down so nothing clips" and answers it
 * with the PEAK of the response. That is the right question for clipping and the wrong
 * one for level: the Rock preset peaks at +3 dB in two narrow places, so peak-based
 * headroom drops the whole track by 4 dB while only those places come back. Every
 * preset ended up audibly quieter than Flat — and quieter reads as worse, which
 * silently biases every A/B the user makes. Reported from real listening, not caught
 * by any test here.
 *
 * The honest measure of level is loudness, so this integrates the response the way
 * BS.1770 hears it: K-weighting (the same filters lufs.js uses, so the two agree by
 * construction) over a pink spectrum, which is equal power per octave and therefore
 * uniform weight on a log-spaced grid — a decent stand-in for music.
 *
 * @returns {number} dB of loudness change; positive means the EQ makes it louder
 */
export function loudnessDeltaDb(bands, gainsDb, sampleRate) {
  const nyq = Math.min(20000, sampleRate / 2 - 1);
  const freqs = logFreqs(20, nyq, 1024);
  const resp = chainResponseDb(chainCoeffs(bands, gainsDb, sampleRate), freqs, sampleRate);
  const { shelf, hpf } = designFilters(sampleRate);

  let num = 0, den = 0;
  for (let i = 0; i < freqs.length; i++) {
    const w = Math.pow(magnitudeAt(shelf, freqs[i], sampleRate)
                     * magnitudeAt(hpf, freqs[i], sampleRate), 2);
    num += w * Math.pow(10, resp[i] / 10);
    den += w;
  }
  return den > 0 ? 10 * Math.log10(num / den) : 0;
}

export function autoHeadroom(bands, gainsDb, sampleRate, safetyDb = 1.0) {
  // Dense grid: a narrow band's peak is easy to step over on a coarse one.
  const freqs = logFreqs(20, Math.min(20000, sampleRate / 2 - 1), 1024);
  const resp = chainResponseDb(chainCoeffs(bands, gainsDb, sampleRate), freqs, sampleRate);

  let peakDb = -Infinity;
  let peakFreqHz = freqs[0];
  for (let i = 0; i < resp.length; i++) {
    if (resp[i] > peakDb) { peakDb = resp[i]; peakFreqHz = freqs[i]; }
  }

  // Only attenuate. A net-cut EQ must not be silently made louder — that would
  // defeat level-matched A/B comparison, which is the only honest way to judge.
  const preampDb = peakDb > 0 ? -(peakDb + safetyDb) : 0;
  return { peakDb, preampDb, peakFreqHz };
}
