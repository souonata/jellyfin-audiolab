/**
 * Module entry point. Loaded by audiolab-loader.js after it has pre-claimed the
 * audio element during page parse.
 *
 * The deployed tree mirrors this repository's layout exactly
 * (audiolab/<version>/web-extension/main.js next to audiolab/<version>/dsp/), so
 * every relative import here resolves the same on disk as it does in the tests.
 * Rewriting import paths at install time would mean the thing we ship is not the
 * thing we tested.
 */

import { AudioLab } from './bootstrap.js';
import { EqButton, autoMount } from './ui/button.js';
import { isProcessable, statusText } from './integration/classifier.js';
import { resolveGain, Mode, DEFAULT_TARGET, AlbumGainCache } from '../dsp/loudness.js';
import { intensitySettings } from './settings.js';
import { watchVideoElements } from './integration/video.js';

const VERSION = '0.2.2';

async function start() {
  // bootstrap.js already ran its early claim on import and left the instance here.
  const lab = window.__audiolab instanceof AudioLab ? window.__audiolab : new AudioLab({});

  // Attachment is async — bootstrap.js runs an offline render first to prove Web
  // Audio actually carries samples before making the irreversible
  // createMediaElementSource() call. Checking lab.graph synchronously here raced
  // that promise and lost: the graph was built moments later, but this function had
  // already returned, so no button, no limiter and no loudness were ever wired.
  if (lab.ready) await lab.ready;

  if (!lab.graph) {
    console.warn('[AudioLab] equalizer unavailable this session:',
                 lab.unavailableReason || 'no audio graph');
    return;
  }

  // ---- limiter ---------------------------------------------------------------
  // Awaited HERE, at DOMContentLoaded, because it must be spliced in while the
  // graph is still silent: inserting a node into a live chain needs disconnect(),
  // which truncates the filters' impulse tail and clicks. Playback cannot start
  // before the user picks something, so this always wins that race.
  //
  // If it fails the engine keeps working and automatic headroom becomes mandatory
  // (EqGraph.setAutoHeadroom refuses to switch off without a limiter).
  // Two delivery shapes, one behaviour. Installed as a module tree, the worklet is a
  // real file next to this one and import.meta.url resolves it. Bundled into a single
  // file (plugin / userscript) there is no such file, so the build embeds the worklet
  // source and hands over a blob: URL — addModule accepts either.
  //
  // Short-circuit order matters: import.meta is not available in the IIFE bundle, and
  // only the global being set first keeps that expression from ever being evaluated.
  const limiterUrl = globalThis.__audiolabLimiterUrl
    || new URL('../dsp/limiter-worklet.js', import.meta.url).href;
  const lim = await lab.graph.attachLimiter(limiterUrl, { ceilingDb: -1 });
  if (!lim.ok) {
    console.warn('[AudioLab] limiter unavailable — automatic headroom is now the only '
               + 'clipping protection and cannot be disabled:', lim.reason);
  }

  // Video uses a separate low-latency context. Preload its worklet now, while the
  // user is still browsing, because Jellyfin creates the actual <video> only inside
  // play(). The synchronous loadstart claim can then build a complete graph without
  // disconnecting live audio or adding avoidable A/V delay.
  const videoPrep = lab.prepareVideo(limiterUrl);
  if (!videoPrep.ok) {
    console.info('[AudioLab] movie/series processing unavailable:', videoPrep.reason);
  }

  // ---- loudness -------------------------------------------------------------
  const albums = new AlbumGainCache(async (albumId) => {
    const api = window.ApiClient;
    if (!api) return null;
    return api.getItem(api.getCurrentUserId(), albumId);
  });
  lab.loudness = { mode: Mode.TRACK, target: DEFAULT_TARGET, albums };

  lab.applyLoudnessFor = async (item) => {
    const graph = lab.graph; // playback may switch while an album lookup is pending
    const { mode, target } = lab.loudness;
    if (mode === Mode.OFF) { graph.setNormalizationDb(0); return null; }
    const albumItem = item && item.AlbumId ? await albums.get(item.AlbumId) : null;
    const r = resolveGain({ item, albumItem, mode, target });
    graph.setNormalizationDb(r.gainDb);   // ramped inside the graph
    lab.lastLoudness = r;
    return r;
  };

  // ---- UI -------------------------------------------------------------------

  // NEVER let our code throw inside Jellyfin's event dispatch.
  //
  // Events.trigger() calls listeners SYNCHRONOUSLY from inside playbackManager's own
  // promise chain. An exception in a listener therefore does not merely break AudioLab —
  // it rejects THEIR chain, which lands in playbackManager's error handler, destroys the
  // player (clearing the element's src mid-track) and shows the user "Playback Error".
  // That is precisely how this project killed playback on a live server: currentItem()
  // was called with no argument and Jellyfin answered "player cannot be null". Music
  // stopped; the cause looked like anything but a missing function argument.
  //
  // A plugin must be inert when it fails, so every callback we hand out goes through
  // this. Reproduced and verified on staging — tests/e2e-playback.mjs.
  const guard = (fn) => (...args) => {
    try { return fn(...args); }
    catch (err) { console.warn('[AudioLab] listener error contained; playback unaffected', err); }
    return undefined;
  };

  const currentUserId = () => {
    try {
      return window.ApiClient && window.ApiClient.getCurrentUserId
        ? window.ApiClient.getCurrentUserId() : null;
    } catch { return null; }
  };

  // AudioLab already owns one browser setting (Jellyfin normalization), so intensity
  // follows the same per-user boundary. A missing key deliberately means min/1x: old
  // users hear byte-for-byte the curve they heard before this control existed.
  let intensityUserId = null;
  const syncIntensityUser = () => {
    const uid = currentUserId();
    if (uid && uid !== intensityUserId) {
      intensityUserId = uid;
      const intensity = intensitySettings.read(localStorage, uid);
      for (const graph of lab.graphs()) graph.setIntensity(intensity);
    }
    return uid;
  };
  syncIntensityUser();

  const getStatus = () => {
    // Cheap and idempotent once it succeeds. See wirePlaybackManager().
    wirePlaybackManager();
    syncIntensityUser();
    const pbm = lab.deps && lab.deps.playbackManager;
    try {
      const player = pbm && pbm.getCurrentPlayer ? pbm.getCurrentPlayer() : null;
      if (player) lab.selectMediaForPlayer(player);
    } catch { /* element events remain the fallback */ }
    const state = lab.reclassify();
    return {
      state,
      canProcess: isProcessable(state),
      text: statusText(state, {
        eqEnabled: !!lab.graph.enabled,
        presetName: lab.presetName || '',
      }),
    };
  };

  const button = new EqButton({
    graph: lab.graph,
    getStatus,
    onIntensityChange: (intensity) => {
      const uid = syncIntensityUser();
      if (uid) intensitySettings.write(localStorage, uid, intensity);
    },
    onGraphChange: (_gains, presetId) => lab.setActivePreset(presetId),
    mediaKind: lab.mediaKind,
  });
  autoMount(button);
  lab.button = button;

  // The video element is short-lived and appears only after Play. loadstart exposes
  // its actual source/CORS policy; claim synchronously there, then move this same
  // button from the music bar into Jellyfin's video OSD.
  lab._stopVideoObserver = watchVideoElements({
    onSourceReady: guard((element) => {
      const result = lab.attachVideoElement(element);
        if (result.ok) {
          if (!result.existing) {
            console.info(`[AudioLab] video graph attached — limiter ${result.limiter ? 'active' : 'fallback'}`);
          }
          const uid = syncIntensityUser();
        if (uid && lab.videoGraph) {
          lab.videoGraph.setIntensity(intensitySettings.read(localStorage, uid));
        }
        button.setGraph(lab.videoGraph, { mediaKind: 'video' });
        button.refreshState();
      } else if (!result.retry) {
        console.info('[AudioLab] not attaching to this video:', result.reason);
      }
      return result;
    }),
    onActive: guard((element) => {
      if (element === lab.videoElement) {
        lab.setActiveMedia('video');
        button.mount();
        button.refreshState();
      }
    }),
    onRemoved: guard((element) => {
      lab.detachVideoElement(element);
      button.mount();
      button.refreshState();
    }),
  });

  // Keep the button honest as playback moves between local and remote players.
  //
  // The instance that owns the audio graph is the one bootstrap.js created during
  // page parse, and it was constructed with EMPTY deps — it has to run before
  // pluginManager exists. jellyfin-web later constructs its own instance from the
  // registered class WITH the DI bag, but that is a different object, so the graph
  // owner never sees a playbackManager and the track-change wiring below is skipped
  // entirely. Symptom in production: the EQ works, loudness normalization silently
  // never applies. So resolve it here if it was not injected.
  const events = window.Events;

  function resolvePlaybackManager() {
    if (lab.deps && lab.deps.playbackManager) return lab.deps.playbackManager;
    try {
      let req = null;
      // String chunk id: a numeric one would permanently mark that chunk installed
      // and break lazy loading of hls.js.
      self.webpackChunk.push([['audiolab-resolve'], {}, (r) => { req = r; }]);
      for (const id of Object.keys(req.m)) {
        let src;
        try { src = req.m[id].toString(); } catch { continue; }
        if (/\[playbackmanager\]/i.test(src)) {
          const mod = req(id);
          const found = mod.f || mod.default || mod;
          if (found) { lab.deps.playbackManager = found; return found; }
        }
      }
    } catch { /* the scan is best-effort; the element-based path below still works */ }
    return null;
  }

  // The scan only sees modules webpack has ALREADY registered. At DOMContentLoaded
  // that is not guaranteed, and running it exactly once was a real defect on a live
  // server: it came up empty, playbackManager stayed missing for the whole session,
  // and the classifier — seeing no player — declared "nothing is playing" and greyed
  // the button out while a track played. So retry instead of giving up, and wire the
  // listeners the moment it appears. getStatus() calls this on every refresh.
  let wired = false;
  function wirePlaybackManager() {
    if (wired) return;
    const pbm = resolvePlaybackManager();
    if (!events || !pbm) return;
    wired = true;
    const refresh = guard(() => button.refreshState());
    ['playbackstart', 'playbackstop', 'playerchange', 'pause', 'unpause'].forEach((e) => {
      try { events.on(pbm, e, refresh); } catch { /* older shapes: ignore */ }
    });
    try {
      // Jellyfin triggers this as (event, player, state); currentItem REQUIRES the
      // player. Take it from the event rather than re-deriving it — during a player
      // switch getCurrentPlayer() can already point somewhere else.
      events.on(pbm, 'playbackstart', guard((ev, player) => {
        const p = player || (pbm.getCurrentPlayer && pbm.getCurrentPlayer());
        lab.onTrackChange(p);
        let item = null;
        try { item = p && pbm.currentItem ? pbm.currentItem(p) : null; } catch { item = null; }
        if (item) {
          Promise.resolve(lab.applyLoudnessFor(item)).catch((err) =>
            console.warn('[AudioLab] loudness could not be applied for this item', err));
        }
      }));
    } catch { /* ignore */ }
  }
  wirePlaybackManager();

  // Element-level refresh, independent of Jellyfin's event bus. When the
  // playbackManager cannot be resolved — which happens, and silently — these events
  // are the ONLY thing keeping the button in step with what the user is hearing.
  if (lab.element) {
    ['play', 'playing', 'pause', 'ended', 'emptied', 'loadeddata'].forEach((e) => {
      try { lab.element.addEventListener(e, guard(() => button.refreshState())); }
      catch { /* ignore */ }
    });
  }

  // Re-assert per-user state when Jellyfin switches user without a reload.
  try {
    const uid = currentUserId();
    if (uid) lab.takeOverNormalization(uid);
  } catch { /* ignore */ }

  console.info(`[AudioLab] ${VERSION} ready — claim path ${lab.claim ? lab.claim.path : '?'}`);
}

// The loader appends this module to <head> during parse, so the body and the
// now-playing bar may not exist yet.
const boot = () => start().catch((err) =>
  console.warn('[AudioLab] startup failed; Jellyfin playback is unaffected', err));

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
  boot();
}
