/**
 * Band-gain solver.
 *
 * WHY THIS EXISTS (measured, see EVIDENCE.md E-002 T3):
 * setting every filter's gain to the slider value delivers +18.40 dB at 500 Hz when
 * the user asked for +12 — a 6.4 dB lie. Octave-spaced filters overlap, so their
 * responses add at each other's centers. The slider must therefore mean "the
 * response I want at this frequency", and the filter gains must be *solved* for.
 *
 * METHOD: Newton's method with a numerical Jacobian, not a fixed interaction matrix.
 *
 * PLAN-CRITIQUE P0-1 objected that a single linear matrix has never been tested
 * against a gain-dependent column — the highshelf's coupling drifts ~30% between
 * +3 dB and +12 dB, so a matrix built at one reference gain is wrong at another.
 * Recomputing the Jacobian at the current operating point sidesteps that entirely:
 * it *is* the local linearization, whatever the topology and whatever the gains.
 * Cost is ~10k magnitude evaluations per solve, which is microseconds.
 */

import { chainResponseDb } from './coeffs.js';
import { chainCoeffs, clampGainDb } from './bands.js';

/**
 * Combined response evaluated exactly at the band center frequencies.
 * @param {import('./bands.js').BandSpec[]} bands
 * @param {number[]} gainsDb  filter gains (not slider values)
 * @param {number} sampleRate
 * @returns {Float64Array} response in dB at each center
 */
export function responseAtCenters(bands, gainsDb, sampleRate) {
  // targetHz, not frequencyHz: for a shelf these differ deliberately.
  //
  // MEASURED (EVIDENCE.md E-004): a Web Audio shelf delivers only *half* its gain
  // at its corner frequency. A highshelf whose corner sits at 16 kHz therefore
  // cannot put +12 dB at 16 kHz — it saturates near +7 even driven to the +24 dB
  // clamp. Real graphic EQs solve this by placing the corner below the band's
  // label and letting the shelf reach full gain by the time it arrives there.
  // So the filter's corner and the frequency the slider promises are two different
  // numbers, and the solver must aim at the one the user was promised.
  const targets = bands.map((b) => b.targetHz ?? b.frequencyHz);
  return chainResponseDb(chainCoeffs(bands, gainsDb, sampleRate), targets, sampleRate);
}

/**
 * Solve A x = b by Gaussian elimination with partial pivoting.
 * n = 10 here, so an off-the-shelf decomposition would be more code than value.
 * @param {number[][]} A row-major, mutated
 * @param {number[]} b mutated
 * @returns {number[]|null} null if singular
 */
export function solveLinear(A, b) {
  const n = b.length;
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(A[r][col]) > Math.abs(A[piv][col])) piv = r;
    if (Math.abs(A[piv][col]) < 1e-12) return null;
    if (piv !== col) { [A[piv], A[col]] = [A[col], A[piv]]; [b[piv], b[col]] = [b[col], b[piv]]; }
    for (let r = col + 1; r < n; r++) {
      const f = A[r][col] / A[col][col];
      if (f === 0) continue;
      for (let c = col; c < n; c++) A[r][c] -= f * A[col][c];
      b[r] -= f * b[col];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = b[r];
    for (let c = r + 1; c < n; c++) s -= A[r][c] * x[c];
    x[r] = s / A[r][r];
  }
  return x;
}

/**
 * d(response at center i) / d(gain of band j), by central difference.
 * Central rather than forward difference: the response is smooth but not linear in
 * gain, and the asymmetry of a forward difference shows up as a persistent bias in
 * the shelf column — which is precisely the term we cannot afford to get wrong.
 */
function jacobian(bands, gainsDb, sampleRate, h = 0.5) {
  const n = bands.length;
  const J = Array.from({ length: n }, () => new Array(n).fill(0));
  const gp = gainsDb.slice(), gm = gainsDb.slice();
  for (let j = 0; j < n; j++) {
    gp[j] = gainsDb[j] + h; gm[j] = gainsDb[j] - h;
    const rp = responseAtCenters(bands, gp, sampleRate);
    const rm = responseAtCenters(bands, gm, sampleRate);
    for (let i = 0; i < n; i++) J[i][j] = (rp[i] - rm[i]) / (2 * h);
    gp[j] = gainsDb[j]; gm[j] = gainsDb[j];
  }
  return J;
}

/**
 * Find filter gains whose combined response equals `desiredDb` at the band centers.
 *
 * @param {import('./bands.js').BandSpec[]} bands
 * @param {number[]} desiredDb what the user asked for, per band (slider values)
 * @param {number} sampleRate
 * @param {object} [opts]
 * @param {number} [opts.maxIter=40] LM steps are cheap; stability beats speed here
 * @param {number} [opts.tolDb=0.01] stop when worst center error is below this
 * @param {number} [opts.clampDb=24] box constraint on solved filter gains
 * @returns {{gainsDb:number[], residualDb:number, iterations:number, clamped:boolean,
 *            maxSolvedDb:number, converged:boolean}}
 */
export function solveBandGains(bands, desiredDb, sampleRate, opts = {}) {
  const { maxIter = 40, tolDb = 0.01, clampDb = 24 } = opts;
  const n = bands.length;
  const target = desiredDb.map(clampGainDb);

  // All-zero is the one case where the answer is exactly zero and any numerical
  // wandering would break the bit-exact transparency measured in E-002 T2.
  if (target.every((v) => v === 0)) {
    return { gainsDb: new Array(n).fill(0), residualDb: 0, iterations: 0,
             clamped: false, maxSolvedDb: 0, converged: true };
  }

  let g = target.slice(); // identity guess: right to first order
  let clamped = false, iterations = 0;

  // Levenberg-Marquardt, not plain Newton.
  //
  // MEASURED (EVIDENCE.md E-004): plain Newton on this problem is unstable. Ten
  // octave-spaced filters overlap so heavily that demanding *exact* interpolation
  // at ten points is ill-conditioned; the step overshoots, gains slam into the
  // clamp, and by the second iteration the Jacobian is singular. Gentle presets
  // converged (bass boost: 0.0078 dB) while extreme ones diverged to 5-7 dB error.
  //
  // LM solves (J^T J + lambda*diag(J^T J)) d = J^T e, which degrades gracefully
  // from Newton (lambda -> 0) to scaled gradient descent (lambda large). Damping
  // is raised on a rejected step and lowered on an accepted one, so the solver
  // trades convergence speed for stability exactly when it needs to.
  const worstErr = (gains) => {
    const r = responseAtCenters(bands, gains, sampleRate);
    let m = 0;
    for (let i = 0; i < n; i++) m = Math.max(m, Math.abs(target[i] - r[i]));
    return m;
  };

  let lambda = 1e-3;
  let cur = worstErr(g);

  for (let it = 0; it < maxIter; it++) {
    iterations = it + 1;
    if (cur <= tolDb) break;

    const r = responseAtCenters(bands, g, sampleRate);
    const e = new Array(n);
    for (let i = 0; i < n; i++) e[i] = target[i] - r[i];
    const J = jacobian(bands, g, sampleRate);

    // Normal equations: JtJ and Jte.
    const JtJ = Array.from({ length: n }, () => new Array(n).fill(0));
    const Jte = new Array(n).fill(0);
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        let s = 0;
        for (let k = 0; k < n; k++) s += J[k][i] * J[k][j];
        JtJ[i][j] = s;
      }
      let s = 0;
      for (let k = 0; k < n; k++) s += J[k][i] * e[k];
      Jte[i] = s;
    }

    let accepted = false;
    // Up to 8 damping escalations before giving up on this iteration.
    for (let attempt = 0; attempt < 8; attempt++) {
      const A = JtJ.map((row, i) => {
        const copy = row.slice();
        // Marquardt scaling: damp proportionally to each parameter's own curvature
        // so poorly-excited bands are not dominated by well-excited ones.
        copy[i] += lambda * Math.max(JtJ[i][i], 1e-9);
        return copy;
      });
      const delta = solveLinear(A, Jte.slice());
      if (delta) {
        const trial = new Array(n);
        let hitClamp = false;
        for (let i = 0; i < n; i++) {
          let v = g[i] + delta[i];
          if (v > clampDb) { v = clampDb; hitClamp = true; }
          else if (v < -clampDb) { v = -clampDb; hitClamp = true; }
          trial[i] = v;
        }
        const trialErr = worstErr(trial);
        if (trialErr < cur) {
          g = trial; cur = trialErr; clamped = hitClamp;
          lambda = Math.max(lambda / 3, 1e-9);
          accepted = true;
          break;
        }
      }
      lambda *= 4; // step made things worse (or was singular): damp harder
    }
    if (!accepted) break; // no downhill step exists at this damping — stop at best
  }

  // Residual is reported from the final gains, not from the last loop iteration,
  // so a clamped solve reports the error the user will actually hear.
  const rFinal = responseAtCenters(bands, g, sampleRate);
  let residualDb = 0;
  for (let i = 0; i < n; i++) residualDb = Math.max(residualDb, Math.abs(target[i] - rFinal[i]));

  return {
    gainsDb: g,
    residualDb,
    iterations,
    clamped,
    maxSolvedDb: Math.max(...g.map(Math.abs)),
    converged: residualDb <= tolDb,
  };
}
