/**
 * The equalizer button in Jellyfin's player, and the panel it opens.
 *
 * Mount points (verified against the shipped 10.11.11 bundles):
 *   desktop — `.nowPlayingBarRight` inside `.appfooter`
 *   phone   — `.nowPlayingSecondaryButtons` on the #/queue page
 *
 * `.appfooter` is a direct child of document.body, OUTSIDE `#reactRoot`, so React
 * can never reconcile our button away: the bar is built once with insertAdjacentHTML
 * and cached in module scope. The #/queue page is different — viewContainer keeps a
 * three-slot ring cache and re-shows previously built views, so that mount must be
 * re-applied per pageshow AND guarded, or navigating back and forth stacks buttons.
 */

import { EqPanel, detectAccent } from './panel.js';

const BTN_ID = 'audiolab-eq-btn';
const PANEL_ID = 'audiolab-eq-panel';

const ICON_SVG =
  '<svg viewBox="0 0 24 24" width="1.4em" height="1.4em" fill="currentColor" aria-hidden="true">'
  + '<path d="M6 3v7.2a3 3 0 100 3.6V21h2v-7.2a3 3 0 100-3.6V3H6zm10 0v3.2a3 3 0 100 3.6V21h2V9.8a3 3 0 100-3.6V3h-2z"/></svg>';

export class EqButton {
  /**
   * @param {object} opts
   * @param {import('../../dsp/graph.js').EqGraph} opts.graph
   * @param {() => {state:string,text:string,canProcess:boolean}} opts.getStatus
   * @param {Document} [opts.document]
   * @param {(intensity:string) => void} [opts.onIntensityChange]
   * @param {(gainsDb:number[], presetId:string|null, meta:object) => void} [opts.onGraphChange]
   * @param {'audio'|'video'} [opts.mediaKind]
   */
  constructor({ graph, getStatus, document: doc = document, onIntensityChange,
                onGraphChange, mediaKind = 'audio' }) {
    this.graph = graph;
    this.getStatus = getStatus;
    this.doc = doc;
    this.onIntensityChange = onIntensityChange || (() => {});
    this.onGraphChange = onGraphChange || (() => {});
    this.mediaKind = mediaKind;
    this.panel = null;
    this.dialog = null;
  }

  /** Idempotent. Safe to call on every route change. */
  mount() {
    const doc = this.doc;
    const host = this.mediaKind === 'video'
      ? doc.querySelector('#videoOsdPage .videoOsdBottom-maincontrols .buttons')
        || doc.querySelector('.videoOsdBottom-maincontrols .buttons')
      : doc.querySelector('.nowPlayingBarRight')
        || doc.querySelector('.nowPlayingSecondaryButtons');
    if (!host) return { mounted: false, reason: 'no mount point on this page' };

    const existing = doc.getElementById(BTN_ID);
    if (existing) {
      this.button = existing;
      const moved = existing.parentElement !== host;
      if (moved) host.appendChild(existing);
      this.refreshState();
      return { mounted: false, moved, reason: 'already present' };
    }

    const btn = doc.createElement('button');
    btn.id = BTN_ID;
    btn.type = 'button';
    // Reuse Jellyfin's own button classes so it inherits size, hover and focus
    // treatment from whichever theme is active.
    btn.className = 'paper-icon-button-light autoSize audiolab-eq-button';
    btn.title = 'Equalizer';
    btn.setAttribute('aria-label', 'Equalizer');
    btn.setAttribute('aria-expanded', 'false');
    btn.innerHTML = ICON_SVG;

    btn.addEventListener('click', (e) => {
      // The whole .nowPlayingBar carries a delegated handler that navigates to the
      // now-playing screen. Without this the panel would open and immediately be
      // covered by a route change.
      e.stopPropagation();
      e.preventDefault();
      this.toggle();
    });

    // Jellyfin's phone layout sets display:none on everything in .nowPlayingBarRight
    // except play/pause and next, so the button was in the DOM and invisible on every
    // phone — reported by a user, and the desktop test could never have seen it. An
    // inline style outranks their class rule.
    btn.style.display = 'inline-flex';
    btn.style.alignItems = 'center';
    btn.style.flex = '0 0 auto';

    host.appendChild(btn);
    this.button = btn;
    this.refreshState();
    return { mounted: true };
  }

  /** Switch the UI between the persistent music graph and a movie/episode graph. */
  setGraph(graph, { mediaKind = this.mediaKind } = {}) {
    if (!graph) return false;
    const changed = graph !== this.graph || mediaKind !== this.mediaKind;
    if (changed) this.close(); // an open panel holds direct references to its graph
    this.graph = graph;
    this.mediaKind = mediaKind;
    this.mount();
    this.refreshState();
    return changed;
  }

  /** Reflect on/off and availability on the button itself. */
  refreshState() {
    if (!this.button) return;
    const st = this.getStatus ? this.getStatus() : { canProcess: true, text: '' };
    const on = !!(this.graph && this.graph.enabled);
    const active = on && st.canProcess;
    this.button.classList.toggle('audiolab-on', active);

    // The class alone was doing nothing — no stylesheet ever defined it, so the icon
    // looked identical whether the EQ was on or off. Colour it here instead, from the
    // accent the running theme actually uses (Jellyfin ships six, plus server CustomCss;
    // a hardcoded #00a4dc would be wrong the moment someone switches).
    if (!this._accent) this._accent = detectAccent(this.doc) || '';
    // 'inherit' for off, not '': Jellyfin paints a FOCUSED paper-icon-button with the
    // accent colour, and the button keeps focus after the panel is dismissed — so
    // simply clearing our inline colour left it looking permanently "on". Inheriting
    // the bar's own colour matches the neighbouring icons in any theme and outranks
    // the focus rule.
    this.button.style.color = active ? (this._accent || 'inherit') : 'inherit';
    this.button.style.filter = active ? 'drop-shadow(0 0 .35em currentColor)' : '';

    // Never let the control imply it is working when the audio is elsewhere.
    this.button.disabled = !st.canProcess;
    this.button.style.opacity = st.canProcess ? '' : '0.4';
    this.button.title = st.canProcess ? (on ? 'Equalizer: on' : 'Equalizer: off') : st.text;
    this.button.setAttribute('aria-label', this.button.title);
  }

  toggle() { return this.dialog ? this.close() : this.open(); }

  open() {
    const doc = this.doc;
    if (this.dialog) return this.dialog;

    // Rendered into document.body, not into the bar: .nowPlayingBar sets
    // `contain: layout style`, which would trap a popover inside it.
    const dlg = doc.createElement('div');
    dlg.id = PANEL_ID;
    dlg.setAttribute('role', 'dialog');
    dlg.setAttribute('aria-modal', 'false');
    dlg.setAttribute('aria-label', 'Equalizer');
    // The width is DECLARED, not inferred. Relying on shrink-to-fit collapsed the
    // panel to its 30px min-content width against Jellyfin's body layout while the
    // contents needed 209px — a sliver of controls pinned to the screen edge, unusable.
    // An explicit width also gives the @container query inside EqPanel something
    // stable to match, instead of a size that depends on the host's stylesheet.
    dlg.style.cssText =
      `position:fixed;right:1rem;bottom:${this.mediaKind === 'video' ? '7rem' : '5.5rem'};z-index:1000;max-height:70vh;overflow:auto;`
      + 'width:min(22rem,calc(100vw - 2rem));box-sizing:border-box;'
      + 'border-radius:.5rem;box-shadow:0 .5rem 2rem rgba(0,0,0,.5);'
      + 'background:var(--audiolab-surface,#202020);color:inherit';

    this.panel = new EqPanel({
      graph: this.graph, document: doc, getStatus: this.getStatus,
      mediaKind: this.mediaKind,
      // Without this the panel changes the audio and the icon keeps showing the old
      // state: nothing else connects the two.
      onChange: (...args) => { this.onGraphChange(...args); this.refreshState(); },
      onIntensityChange: (intensity) => this.onIntensityChange(intensity),
    });
    this.panel.mount(dlg);
    doc.body.appendChild(dlg);
    this.dialog = dlg;

    this._onKey = (e) => { if (e.key === 'Escape') { this.close(); this.button?.focus(); } };
    this._onOutside = (e) => {
      if (!this.dialog) return;
      if (!this.dialog.contains(e.target) && e.target !== this.button) this.close();
    };
    doc.addEventListener('keydown', this._onKey);
    // Deferred: without this the click that opened the panel closes it again.
    setTimeout(() => doc.addEventListener('pointerdown', this._onOutside), 0);

    this.button?.setAttribute('aria-expanded', 'true');
    dlg.querySelector('button, select, input')?.focus();
    return dlg;
  }

  close() {
    if (!this.dialog) return;
    this.doc.removeEventListener('keydown', this._onKey);
    this.doc.removeEventListener('pointerdown', this._onOutside);
    this.panel?.destroy();
    this.dialog.remove();
    this.dialog = null;
    this.panel = null;
    this.button?.setAttribute('aria-expanded', 'false');
  }

  destroy() { this.close(); this.button?.remove(); this.button = null; }
}

/**
 * Keep the button mounted across Jellyfin's legacy page events.
 * Returns a stop function.
 */
export function autoMount(eqButton, doc = document) {
  const tryMount = () => eqButton.mount();
  tryMount();
  const events = ['viewshow', 'pageshow'];
  events.forEach((e) => doc.addEventListener(e, tryMount, true));
  // The now-playing bar is created lazily on first playback, so a one-time attempt
  // at boot is not enough. The observer is cheap and self-limiting: mount() returns
  // immediately once the button exists.
  const obs = new MutationObserver(tryMount);
  obs.observe(doc.body, { childList: true, subtree: true });
  return () => { events.forEach((e) => doc.removeEventListener(e, tryMount, true)); obs.disconnect(); };
}
