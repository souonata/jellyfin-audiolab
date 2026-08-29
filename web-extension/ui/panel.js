/**
 * The equalizer panel.
 *
 * Framework-free on purpose: jellyfin-web is mid-React-migration and the now-playing
 * bar is still legacy imperative DOM. Mounting a React tree into it would mean
 * shipping and reconciling a second React, for ten sliders.
 *
 * LAYOUT: the bands are stacked VERTICALLY — one horizontal slider per row — not
 * side by side like a hardware EQ. PLAN-CRITIQUE P1-10: under Jellyfin's TV layout,
 * Up/Down is consumed by spatial navigation and Left/Right is handed to a focused
 * range input. With ten sliders in a row there is no key left to move *between*
 * bands. Stacked, Up/Down moves between bands and Left/Right adjusts the focused
 * one, which is also the better phone layout.
 *
 * COLOR: nothing is hardcoded. Jellyfin ships six themes and the server can inject
 * arbitrary CustomCss, so the accent is read from a probe element at runtime and
 * everything else uses currentColor. A hardcoded #00a4dc would be wrong the moment
 * a user picks another theme.
 */

import { CENTER_FREQUENCIES, GAIN_MIN_DB, GAIN_MAX_DB } from '../../dsp/bands.js';
import { INTENSITIES } from '../../dsp/intensity.js';
import { BUILTIN_PRESETS } from '../../dsp/presets.js';

const FREQ_LABEL = (hz) => (hz >= 1000 ? `${hz / 1000} kHz` : `${hz} Hz`);

const CSS = `
/* container-type, not just a viewport media query: this panel can be mounted in a
   narrow drawer or dialog on a wide screen, and a viewport query would then leave
   the layout wide inside a 360 px box. */
.audiolab-panel{--al-track:currentColor;font:inherit;color:inherit;padding:1em;max-width:34em;box-sizing:border-box;container-type:inline-size}
/* min-height, not just padding: a bare range input renders ~17 px tall, which is
   far below a comfortable touch target. The row is the hit area. */
.audiolab-row{display:flex;align-items:center;gap:.6em;margin:.1em 0;min-height:max(2.6em,40px)}
.audiolab-freq{flex:0 0 5.2em;font-size:.85em;opacity:.9;text-align:right}
.audiolab-name{flex:0 0 6.5em;font-size:.75em;opacity:.55}
/* max(em, px): the touch target must not shrink just because a theme picked a
   smaller base font. At 13 px inherited, 2.4em was 31 px — under any usable target. */
.audiolab-slider{flex:1 1 auto;min-width:6em;margin:0;height:max(2.4em,36px);accent-color:var(--al-accent,currentColor);touch-action:none}
.audiolab-val{flex:0 0 3.6em;font-size:.8em;text-align:right;font-variant-numeric:tabular-nums;opacity:.85}
.audiolab-head{display:flex;align-items:center;gap:.8em;flex-wrap:wrap;margin-bottom:.8em}
.audiolab-intensity{display:inline-flex;align-items:center;gap:.15em;border:0;margin:0;padding:0;min-width:0}
.audiolab-intensity label{display:inline-flex;align-items:center;min-height:max(2.5em,40px);box-sizing:border-box;padding:0 .35em;border-radius:.25em;font-size:.78em;cursor:pointer}
.audiolab-intensity label:hover{background:rgba(128,128,128,.18)}
.audiolab-intensity input{width:1em;height:1em;margin:0 .25em 0 0;accent-color:var(--al-accent,currentColor)}
.audiolab-sr-only{position:absolute!important;width:1px!important;height:1px!important;padding:0!important;margin:-1px!important;overflow:hidden!important;clip:rect(0,0,0,0)!important;white-space:nowrap!important;border:0!important}
.audiolab-status{font-size:.8em;opacity:.7;flex:1 1 100%;margin-top:.2em}
.audiolab-warn{font-size:.78em;opacity:.9;margin-top:.5em;padding:.5em .7em;border-left:3px solid var(--al-accent,currentColor);background:rgba(128,128,128,.12)}
.audiolab-canvas{width:100%;height:7em;display:block;margin:.6em 0}
.audiolab-foot{display:flex;gap:.6em;flex-wrap:wrap;align-items:center;margin-top:.6em;font-size:.85em}
.audiolab-panel select,.audiolab-panel button{font:inherit;font-size:.85em;color:inherit;background:rgba(128,128,128,.18);border:1px solid rgba(128,128,128,.35);border-radius:.25em;padding:.3em .6em}
.audiolab-panel button:hover,.audiolab-panel select:hover{background:rgba(128,128,128,.3)}
.audiolab-slider:focus-visible,.audiolab-intensity input:focus-visible,.audiolab-panel button:focus-visible,.audiolab-panel select:focus-visible{outline:2px solid var(--al-accent,currentColor);outline-offset:2px}
@container (max-width:34em){.audiolab-name{display:none}.audiolab-freq{flex-basis:4.2em}}
@media (max-width:34em){.audiolab-name{display:none}.audiolab-freq{flex-basis:4.2em}}
@media (prefers-reduced-motion:reduce){.audiolab-panel *{transition:none!important}}
`;

let stylesInjected = false;
let panelSequence = 0;
function injectStyles(doc) {
  if (stylesInjected || doc.getElementById('audiolab-styles')) return;
  const s = doc.createElement('style');
  s.id = 'audiolab-styles';
  s.textContent = CSS;
  doc.head.appendChild(s);
  stylesInjected = true;
}

/**
 * Read Jellyfin's accent colour instead of guessing it.
 * Falls back to currentColor, which is always readable whatever the theme.
 */
export function detectAccent(doc) {
  const probe = doc.createElement('button');
  probe.className = 'emby-button raised button-submit';
  probe.style.cssText = 'position:absolute;left:-9999px;top:-9999px';
  doc.body.appendChild(probe);
  const bg = getComputedStyle(probe).backgroundColor;
  probe.remove();
  return bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent' ? bg : null;
}

export class EqPanel {
  /**
   * @param {object} opts
   * @param {import('../../dsp/graph.js').EqGraph} opts.graph
   * @param {Document} [opts.document]
   * @param {() => {state:string,text:string,canProcess:boolean}} [opts.getStatus]
   * @param {(gainsDb:number[], presetId:string|null, meta:object) => void} [opts.onChange]
   * @param {(intensity:string) => void} [opts.onIntensityChange]
   * @param {'audio'|'video'} [opts.mediaKind]
   */
  constructor({ graph, document: doc = document, getStatus, onChange, onIntensityChange,
                mediaKind = 'audio' }) {
    this.graph = graph;
    this.doc = doc;
    this.mediaKind = mediaKind;
    this.instanceId = ++panelSequence;
    this.getStatus = getStatus || (() => ({ state: 'LOCAL_HTML_AUDIO', text: '', canProcess: true }));
    this.onChange = onChange || (() => {});
    this.onIntensityChange = onIntensityChange || (() => {});
    this.presetId = 'flat';
    this._undo = null;
    injectStyles(doc);
    this.el = this._build();
    this.refresh();
  }

  _build() {
    const d = this.doc;
    const root = d.createElement('div');
    root.className = 'audiolab-panel';
    root.setAttribute('role', 'group');
    root.setAttribute('aria-label', 'Equalizer');
    const accent = detectAccent(d);
    if (accent) root.style.setProperty('--al-accent', accent);

    // ── header: on/off + preset ──
    const head = d.createElement('div'); head.className = 'audiolab-head';

    this.toggle = d.createElement('button');
    this.toggle.type = 'button';
    this.toggle.setAttribute('aria-pressed', 'false');
    this.toggle.addEventListener('click', () => this.setEnabled(!this.graph.enabled));

    this.presetSel = d.createElement('select');
    this.presetSel.setAttribute('aria-label', 'Preset');
    const groups = this.mediaKind === 'video'
      ? [
          ['Movies & series', BUILTIN_PRESETS.filter((p) => p.media === 'video')],
          ['General', BUILTIN_PRESETS.filter((p) => p.media !== 'video')],
        ]
      : [
          ['Music & general', BUILTIN_PRESETS.filter((p) => p.media !== 'video')],
          ['Movies & series', BUILTIN_PRESETS.filter((p) => p.media === 'video')],
        ];
    for (const [label, presets] of groups) {
      const group = d.createElement('optgroup');
      group.label = label;
      for (const p of presets) {
        const o = d.createElement('option');
        o.value = p.id; o.textContent = p.name; o.title = p.description;
        group.appendChild(o);
      }
      this.presetSel.appendChild(group);
    }
    this.presetSel.addEventListener('change', () => this.applyPreset(this.presetSel.value));

    this.intensityFieldset = d.createElement('fieldset');
    this.intensityFieldset.className = 'audiolab-intensity';
    const intensityLegend = d.createElement('legend');
    intensityLegend.className = 'audiolab-sr-only';
    intensityLegend.textContent = 'Intensity';
    this.intensityFieldset.appendChild(intensityLegend);
    this.intensityRadios = new Map();
    for (const entry of INTENSITIES) {
      const label = d.createElement('label');
      const radio = d.createElement('input');
      radio.type = 'radio';
      radio.name = `audiolab-intensity-${this.instanceId}`;
      radio.value = entry.id;
      radio.setAttribute('aria-label', entry.id);
      radio.addEventListener('change', () => {
        if (radio.checked) this.setIntensity(entry.id);
      });
      label.append(radio, d.createTextNode(entry.id));
      this.intensityFieldset.appendChild(label);
      this.intensityRadios.set(entry.id, radio);
    }

    this.status = d.createElement('div');
    this.status.className = 'audiolab-status';
    this.status.setAttribute('role', 'status');
    this.status.setAttribute('aria-live', 'polite');

    head.append(this.toggle, this.presetSel, this.intensityFieldset, this.status);

    // ── response curve ──
    this.canvas = d.createElement('canvas');
    this.canvas.className = 'audiolab-canvas';
    this.canvas.setAttribute('role', 'img');
    // The curve is decorative: every value it shows is also in the slider readouts,
    // so a screen reader user loses nothing by skipping it.
    this.canvas.setAttribute('aria-label', 'Frequency response curve');

    // ── bands, stacked vertically ──
    this.sliders = [];
    this.readouts = [];
    const bandsWrap = d.createElement('div');
    bandsWrap.setAttribute('role', 'group');
    bandsWrap.setAttribute('aria-label', 'Frequency bands');

    this.graph.bands.forEach((b, i) => {
      const row = d.createElement('div'); row.className = 'audiolab-row';

      const freq = d.createElement('label');
      freq.className = 'audiolab-freq';
      freq.textContent = FREQ_LABEL(CENTER_FREQUENCIES[i]);
      freq.htmlFor = `audiolab-band-${i}`;

      const name = d.createElement('span');
      name.className = 'audiolab-name'; name.textContent = b.label;
      name.setAttribute('aria-hidden', 'true'); // already in the slider's aria-label

      const s = d.createElement('input');
      s.type = 'range'; s.className = 'audiolab-slider focusable';
      s.id = `audiolab-${this.instanceId}-band-${i}`;
      s.min = String(GAIN_MIN_DB); s.max = String(GAIN_MAX_DB);
      s.step = '0.5'; s.value = '0';
      s.setAttribute('aria-label', `${FREQ_LABEL(CENTER_FREQUENCIES[i])}, ${b.label}`);
      s.setAttribute('aria-valuetext', '0.0 decibels');
      // Fine mode: Shift gives 0.1 dB steps. Range inputs have no native modifier
      // support, so the step is swapped on keydown and restored on keyup.
      s.addEventListener('keydown', (e) => { if (e.shiftKey) s.step = '0.1'; });
      s.addEventListener('keyup', () => { s.step = '0.5'; });
      s.addEventListener('input', () => this.setBand(i, parseFloat(s.value)));
      s.addEventListener('dblclick', () => this.setBand(i, 0));

      const val = d.createElement('output');
      val.className = 'audiolab-val'; val.htmlFor = s.id; val.textContent = '0.0 dB';

      row.append(freq, name, s, val);
      bandsWrap.appendChild(row);
      this.sliders.push(s); this.readouts.push(val);
    });

    // ── warning area (headroom / unreachable curve) ──
    this.warn = d.createElement('div');
    this.warn.className = 'audiolab-warn';
    this.warn.hidden = true;

    // ── footer ──
    const foot = d.createElement('div'); foot.className = 'audiolab-foot';
    const reset = d.createElement('button');
    reset.type = 'button'; reset.textContent = 'Reset';
    reset.addEventListener('click', () => this.reset());
    this.undoBtn = d.createElement('button');
    this.undoBtn.type = 'button'; this.undoBtn.textContent = 'Undo'; this.undoBtn.disabled = true;
    this.undoBtn.addEventListener('click', () => this.undo());
    this.preampOut = d.createElement('span');
    this.preampOut.style.cssText = 'opacity:.7;font-size:.9em';
    foot.append(reset, this.undoBtn, this.preampOut);

    root.append(head, this.canvas, bandsWrap, this.warn, foot);
    return root;
  }

  // ── actions ──
  _snapshot() {
    return {
      baseDb: (this.graph.baseRequestedDb || this.graph.requestedDb).slice(),
      intensity: this.graph.intensity || 'min',
      presetId: this.presetId,
    };
  }

  _remember() { this._undo = this._snapshot(); this.undoBtn.disabled = false; }

  _notify(intensityChanged = false) {
    const meta = {
      baseGainsDb: (this.graph.baseRequestedDb || this.graph.requestedDb).slice(),
      intensity: this.graph.intensity || 'min',
    };
    this.onChange(this.graph.requestedDb.slice(), this.presetId, meta);
    if (intensityChanged) this.onIntensityChange(meta.intensity);
  }

  setBand(i, db) {
    this._remember();
    this.graph.setBandGain(i, db);
    this.presetId = null;
    this.presetSel.value = '';
    this._notify();
    this.refresh();
  }

  applyPreset(id) {
    const p = BUILTIN_PRESETS.find((x) => x.id === id);
    if (!p) return;
    this._remember();
    this.presetId = id;
    // Keep the select in sync when applyPreset is called from code rather than from
    // the dropdown — restoring a saved preset on load goes through this path, and
    // without it the list would show one thing while the audio does another.
    if (this.presetSel.value !== id) this.presetSel.value = id;
    this.graph.setCurve(p.gainsDb);
    if (!this.graph.enabled && id !== 'flat') this.graph.setEnabled(true);
    this._notify();
    // Notify first: the application owns the human-readable preset name used by
    // getStatus(). Refreshing before that callback left the status one selection
    // behind even though the DSP curve and dropdown were already correct.
    this.refresh();
  }

  setIntensity(intensity) {
    if (!this.graph.setIntensity || intensity === this.graph.intensity) return;
    this._remember();
    this.graph.setIntensity(intensity);
    this._notify(true);
    this.refresh();
  }

  // onChange is how anything outside this panel learns the state moved. It used to fire
  // only for slider and preset edits, so toggling the EQ changed the audio while the
  // button in the player bar kept rendering the previous state — the toggle worked and
  // looked like it had not.
  setEnabled(on) {
    this.graph.setEnabled(on);
    this._notify();
    this.refresh();
  }

  reset() {
    this._remember();
    this.graph.setCurve(new Array(10).fill(0));
    this.presetId = 'flat'; this.presetSel.value = 'flat';
    this._notify();
    this.refresh();
  }

  undo() {
    if (!this._undo) return;
    const prev = this._undo;
    this._undo = null; this.undoBtn.disabled = true;
    const intensityChanged = prev.intensity !== (this.graph.intensity || 'min');
    this.graph.setCurve(prev.baseDb);
    if (this.graph.setIntensity) this.graph.setIntensity(prev.intensity);
    this.presetId = prev.presetId;
    this.presetSel.value = prev.presetId || '';
    this._notify(intensityChanged);
    this.refresh();
  }

  // ── rendering ──
  refresh() {
    const g = this.graph;
    const on = g.enabled;
    this.toggle.textContent = on ? 'EQ On' : 'EQ Off';
    this.toggle.setAttribute('aria-pressed', String(on));

    for (const [id, radio] of this.intensityRadios) {
      radio.checked = id === (g.intensity || 'min');
      radio.disabled = !on;
    }

    g.requestedDb.forEach((v, i) => {
      this.sliders[i].value = String(v);
      this.sliders[i].setAttribute('aria-valuetext', `${v.toFixed(1)} decibels`);
      this.readouts[i].textContent = `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`;
      this.sliders[i].disabled = !on;
    });

    const st = this.getStatus();
    this.status.textContent = st.text;

    const trim = (g.preampDb || 0) + (g.userPreampDb || 0);
    // Name which rule produced the number. "auto headroom" told the user nothing about
    // why a preset sounded quieter than Flat, which is the one thing they noticed.
    const how = g.headroomMode === 'loudness-matched' ? 'level-matched to flat'
              : g.headroomMode === 'peak-safe' ? 'peak-safe — no limiter in this session'
              : '';
    this.preampOut.textContent = trim
      ? `Preamp ${trim.toFixed(1)} dB${how ? ` (${how})` : ''}`
      : 'Preamp 0.0 dB';

    // Honesty: when the requested curve cannot be realised, say so rather than
    // letting the numbers imply something the audio does not do.
    const warnings = [];
    const intensity = g.intensityInfo ? g.intensityInfo() : { id: 'min', clampedIndices: [] };
    if (on && intensity.clampedIndices.length) {
      const count = intensity.clampedIndices.length;
      warnings.push(
        `${intensity.id} intensity reaches the ±12 dB band limit on ${count} `
        + `band${count === 1 ? '' : 's'}. Readouts and graph show the limited result; `
        + `the base curve is preserved.`
      );
    }
    const fid = g.fidelity ? g.fidelity() : { residualDb: 0, exact: true };
    if (on && fid.residualDb > 0.25) {
      warnings.push(
        `This curve is beyond what ten octave bands can reproduce — the closest match `
        + `differs by up to ${fid.residualDb.toFixed(1)} dB. The graph shows what you will actually hear.`
      );
    }
    this.warn.hidden = warnings.length === 0;
    this.warn.textContent = warnings.join(' ');

    this.drawCurve();
  }

  drawCurve() {
    const c = this.canvas, ctx = c.getContext('2d');
    if (!ctx) return;
    const dpr = (this.doc.defaultView || window).devicePixelRatio || 1;
    const w = c.clientWidth || 400, h = c.clientHeight || 110;
    if (c.width !== Math.round(w * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const style = getComputedStyle(c);
    const fg = style.color || '#ccc';
    const accent = style.getPropertyValue('--al-accent').trim() || fg;

    const RANGE = 15;
    const x = (hz) => (Math.log10(hz / 20) / Math.log10(20000 / 20)) * w;
    const y = (db) => h / 2 - (db / RANGE) * (h / 2 - 4);

    // grid
    ctx.globalAlpha = 0.18; ctx.strokeStyle = fg; ctx.lineWidth = 1;
    for (const db of [-12, -6, 6, 12]) { ctx.beginPath(); ctx.moveTo(0, y(db)); ctx.lineTo(w, y(db)); ctx.stroke(); }
    for (const hz of CENTER_FREQUENCIES) { ctx.beginPath(); ctx.moveTo(x(hz), 0); ctx.lineTo(x(hz), h); ctx.stroke(); }
    // the zero line reads as the reference, so it is drawn stronger
    ctx.globalAlpha = 0.5; ctx.beginPath(); ctx.moveTo(0, y(0)); ctx.lineTo(w, y(0)); ctx.stroke();

    if (!this.graph.enabled) { ctx.globalAlpha = 1; return; }

    const { freqsHz, responseDb } = this.graph.responseCurve(220);
    ctx.globalAlpha = 1; ctx.strokeStyle = accent; ctx.lineWidth = 2;
    ctx.beginPath();
    freqsHz.forEach((f, i) => { const px = x(f), py = y(responseDb[i]); i ? ctx.lineTo(px, py) : ctx.moveTo(px, py); });
    ctx.stroke();
  }

  mount(parent) { parent.appendChild(this.el); this.refresh(); return this; }
  destroy() { this.el.remove(); }
}
