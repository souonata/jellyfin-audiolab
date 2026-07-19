/**
 * Silence watchdog.
 *
 * The failure this exists to catch is specific and nasty: the graph is wired, the
 * element is playing, no error is thrown anywhere — and the output is digital
 * silence. That is what a CORS-tainted source does, what WebKit bug 180696 does,
 * and what a suspended context does. The user's music just stops.
 *
 * PREDICATE (PLAN-CRITIQUE P0-8, and validated in the field in EVIDENCE.md E-003):
 * an alarm requires ALL of
 *   - the element's currentTime is advancing
 *   - not paused, not muted, volume > 0
 *   - the AudioContext is running
 *   - output peak is EXACTLY zero
 *
 * The plan originally proposed "RMS below -60 dBFS for 1 s". That is wrong and we
 * proved it by accident: a measurement landed right after a queue ended and read
 * digital silence, which that predicate would have reported as a fault. Worse, real
 * music reaches -60 dBFS constantly — classical pianissimo, fade-ins, silent intros,
 * the gap between tracks. Requiring peak === 0 *and* time to be advancing separates
 * "broken" from "quiet" and from "not playing", which is the whole job.
 */

/**
 * @typedef {object} Sample
 * @property {number} currentTime element.currentTime
 * @property {boolean} paused
 * @property {boolean} muted
 * @property {number} volume
 * @property {string} ctxState AudioContext.state
 * @property {number} peak absolute peak of the graph output in this window
 */

export const Verdict = {
  OK: 'OK',
  NOT_PLAYING: 'NOT_PLAYING',
  CONTEXT_SUSPENDED: 'CONTEXT_SUSPENDED',
  SUSPECT: 'SUSPECT',
  ALARM: 'ALARM',
};

export class SilenceWatchdog {
  /**
   * @param {object} opts
   * @param {() => Sample} opts.sample
   * @param {number} [opts.alarmAfterMs=3000] sustained silence before alarming
   * @param {(info:{verdict:string, silentMs:number, sample:Sample}) => void} [opts.onAlarm]
   * @param {(info:{verdict:string}) => void} [opts.onRecover]
   */
  constructor({ sample, alarmAfterMs = 3000, onAlarm, onRecover }) {
    if (typeof sample !== 'function') throw new TypeError('sample() is required');
    this._sample = sample;
    this._alarmAfterMs = alarmAfterMs;
    this._onAlarm = onAlarm;
    this._onRecover = onRecover;

    this._prevTime = null;
    this._silentMs = 0;
    this._alarming = false;
    this.lastVerdict = Verdict.OK;
  }

  /**
   * Advance the state machine. Caller supplies elapsed time so this is testable
   * without timers and cannot drift when the tab is throttled.
   * @param {number} elapsedMs since the previous tick
   * @returns {string} verdict
   */
  tick(elapsedMs) {
    const s = this._sample();
    const prev = this._prevTime;
    this._prevTime = s.currentTime;

    // Context not running is its own condition with its own fix (a user gesture).
    // Reporting it as silence would send the user chasing the wrong problem.
    if (s.ctxState !== 'running') return this._settle(Verdict.CONTEXT_SUSPENDED);

    // "Not playing" covers paused, muted, volume 0, and a stalled/ended element.
    // E-003: when the queue ended we saw paused=true and currentTime frozen at 0 —
    // silence, but entirely correct silence.
    const advancing = prev !== null && s.currentTime > prev;
    if (s.paused || s.muted || !(s.volume > 0) || !advancing) return this._settle(Verdict.NOT_PLAYING);

    // Audio is definitely flowing. Only *exact* zero counts as broken; anything
    // above it is music, however quiet.
    if (s.peak > 0) return this._settle(Verdict.OK);

    this._silentMs += elapsedMs;
    if (this._silentMs >= this._alarmAfterMs) {
      if (!this._alarming) {
        this._alarming = true;
        this.lastVerdict = Verdict.ALARM;
        // Report only. Recovery means rebuilding the element and restarting at the
        // saved position — far too disruptive to do behind the user's back.
        if (this._onAlarm) this._onAlarm({ verdict: Verdict.ALARM, silentMs: this._silentMs, sample: s });
      }
      return (this.lastVerdict = Verdict.ALARM);
    }
    return (this.lastVerdict = Verdict.SUSPECT);
  }

  /** Any non-silent verdict clears the accumulator and ends an active alarm. */
  _settle(verdict) {
    this._silentMs = 0;
    if (this._alarming) {
      this._alarming = false;
      if (this._onRecover) this._onRecover({ verdict });
    }
    return (this.lastVerdict = verdict);
  }

  get isAlarming() { return this._alarming; }
  get silentMs() { return this._silentMs; }

  /** Call on track change / seek so a legitimate discontinuity is not counted. */
  reset() {
    this._prevTime = null;
    this._silentMs = 0;
    if (this._alarming && this._onRecover) this._onRecover({ verdict: Verdict.OK });
    this._alarming = false;
    this.lastVerdict = Verdict.OK;
  }
}
