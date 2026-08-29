/**
 * Decides whether AudioLab's DSP can actually reach the audio the user is hearing.
 *
 * This module exists so the UI can never claim the EQ is working when it is not.
 * It is deliberately pure: it takes a snapshot of the world and returns a verdict,
 * so every state below is unit-testable without a browser or a Jellyfin session.
 *
 * FAIL CLOSED. Anything unrecognised returns UNKNOWN, and UNKNOWN must be rendered
 * as "unavailable", never as "on".
 */

/** @enum {string} */
export const State = {
  /** Audio is decoded on another device. Browser DSP cannot touch it. */
  REMOTE: 'REMOTE',
  /** A local player is active, but not the one that owns our <audio> element. */
  NOT_AUDIO_ELEMENT: 'NOT_AUDIO_ELEMENT',
  /** Nothing is playing. Not an error. */
  LOCAL_IDLE: 'LOCAL_IDLE',
  /** Cross-origin media without CORS: the graph is specified to output silence. */
  CORS_TAINTED: 'CORS_TAINTED',
  /** WebKit bug 180696: MediaElementAudioSourceNode outputs zeros for HLS. */
  HLS_ON_WEBKIT: 'HLS_ON_WEBKIT',
  /** Video DSP is disabled on WebKit until direct play and HLS can be separated safely. */
  VIDEO_ON_WEBKIT: 'VIDEO_ON_WEBKIT',
  /** AirPlay / RemotePlayback route took the audio off this device. */
  REMOTE_ROUTE: 'REMOTE_ROUTE',
  /** The one state where DSP genuinely works. */
  LOCAL_HTML_AUDIO: 'LOCAL_HTML_AUDIO',
  /** Local movie/episode playback through the browser's video element. */
  LOCAL_HTML_VIDEO: 'LOCAL_HTML_VIDEO',
  /** Unrecognised. Fail closed. */
  UNKNOWN: 'UNKNOWN',
};

/** States in which the EQ genuinely affects what the user hears. */
export const isProcessable = (state) =>
  state === State.LOCAL_HTML_AUDIO || state === State.LOCAL_HTML_VIDEO;

/**
 * @typedef {object} Snapshot
 * @property {{id?:string, isLocalPlayer?:boolean}|null} [player] playbackManager.getCurrentPlayer()
 * @property {{isLocalPlayer?:boolean}|null} [playerInfo] playbackManager.getPlayerInfo()
 * @property {boolean} [hasAudioElement] document.querySelector('audio.mediaPlayerAudio') exists
 * @property {boolean} [hasVideoElement] an attached video.htmlvideoplayer exists
 * @property {'audio'|'video'} [elementKind] kind of the element represented below
 * @property {boolean} [elementPlaying] the element is decoding a real source right now
 * @property {string} [currentSrc] element.currentSrc
 * @property {string|null} [crossOrigin] element.crossOrigin
 * @property {string} [pageOrigin] location.origin
 * @property {{IsRemote?:boolean}|null} [mediaSource]
 * @property {boolean} [isSafari] browser.safari
 * @property {boolean} [hlsPlayerActive] player._hlsPlayer is set
 * @property {boolean} [remoteRouteActive] AirPlay / el.remote connected
 */

/** The player id that owns <audio class="mediaPlayerAudio">. */
const AUDIO_PLAYER_ID = 'htmlaudioplayer';
const VIDEO_PLAYER_ID = 'htmlvideoplayer';

function isCrossOrigin(src, pageOrigin) {
  if (!src || !pageOrigin) return false;
  // blob: and data: are same-origin by construction. hls.js attaches MSE and rewrites
  // currentSrc to a blob:, which is why transcoded playback stays safe in Chromium.
  if (/^(blob:|data:|mediastream:)/i.test(src)) return false;
  try { return new URL(src, pageOrigin).origin !== pageOrigin; }
  catch { return true; } // unparseable => treat as hostile
}

/**
 * @param {Snapshot} s
 * @returns {{state:string, canProcess:boolean, reason:string}}
 */
export function classify(s) {
  if (!s || typeof s !== 'object') {
    return { state: State.UNKNOWN, canProcess: false, reason: 'no snapshot' };
  }

  const player = s.player ?? null;
  const info = s.playerInfo ?? null;
  const playerKind = player && player.id === VIDEO_PLAYER_ID ? 'video'
    : player && player.id === AUDIO_PLAYER_ID ? 'audio'
    : null;
  const elementKind = playerKind || (s.elementKind === 'video' ? 'video' : 'audio');

  // 1. REMOTE first: it is the only signal that is trustworthy in the negative.
  //    registerPlayer force-sets isLocalPlayer=true for every player that does not
  //    explicitly opt out, so `isLocalPlayer === true` proves nothing — but
  //    `=== false` is set only by chromecast and sessionPlayer, and does prove this.
  if (info && info.isLocalPlayer === false) {
    return { state: State.REMOTE, canProcess: false, reason: 'audio is rendering on a remote device' };
  }
  if (player && player.isLocalPlayer === false) {
    return { state: State.REMOTE, canProcess: false, reason: 'audio is rendering on a remote device' };
  }

  // 2. No player object. That means one of two very different things, and conflating
  //    them shipped a broken build: on a live server the playbackManager lookup failed,
  //    so `player` was null while music played through our own element — and the EQ
  //    greyed itself out mid-track, insisting nothing was playing.
  //
  //    The element is the more direct evidence anyway. If it is decoding a real source
  //    right here, then the audio IS local and our graph IS in its path, whatever the
  //    playbackManager could not tell us. This does not weaken failing closed: casting
  //    stops the local element, so a playing element rules out a remote session, and
  //    every remaining check below (CORS, HLS, external route) still runs.
  if (!player) {
    if (!s.elementPlaying) {
      return { state: State.LOCAL_IDLE, canProcess: false, reason: 'nothing is playing' };
    }
  }

  // 3. Wrong player. Must read the real player id: mpvAudioPlayer advertises
  //    syncPlayWrapAs = 'htmlaudioplayer', so a SyncPlay-wrapped id would lie here.
  if (player && !playerKind) {
    return { state: State.NOT_AUDIO_ELEMENT, canProcess: false,
             reason: `player "${player.id ?? 'unknown'}" does not expose a supported web media element` };
  }

  // 4. The element must actually exist and be attached to our graph. An id alone is
  //    not enough — Jellyfin Media Player can report htmlaudioplayer while using mpv,
  //    and a video element may exist even when AudioLab refused an unsafe stream.
  const hasExpectedElement = elementKind === 'video' ? s.hasVideoElement : s.hasAudioElement;
  if (hasExpectedElement === false) {
    return { state: State.NOT_AUDIO_ELEMENT, canProcess: false,
             reason: `no processable ${elementKind} element is present for this player` };
  }

  // 5. CORS: checked BEFORE creating any node, because a tainted source makes the
  //    graph output silence and the element binding is irreversible.
  if (s.mediaSource && s.mediaSource.IsRemote === true) {
    return { state: State.CORS_TAINTED, canProcess: false,
             reason: 'remote media source cannot be processed without CORS' };
  }
  if (isCrossOrigin(s.currentSrc, s.pageOrigin) && !s.crossOrigin) {
    return { state: State.CORS_TAINTED, canProcess: false,
             reason: 'cross-origin stream without CORS would output silence' };
  }

  // 6. Video elements are created before Jellyfin assigns their source, so at claim
  //    time WebKit direct play cannot be distinguished safely from HLS. Refuse video
  //    on WebKit for now; the alternative can strand an entire movie in silence.
  if (elementKind === 'video' && s.isSafari) {
    return { state: State.VIDEO_ON_WEBKIT, canProcess: false,
             reason: 'video audio processing is not yet safe in Safari' };
  }

  // WebKit + HLS audio is total silence, not degraded audio. Refuse rather than attach.
  if (s.isSafari && (s.hlsPlayerActive === true || /\.m3u8(\?|#|$)/i.test(s.currentSrc || ''))) {
    return { state: State.HLS_ON_WEBKIT, canProcess: false,
             reason: 'Safari cannot process HLS audio (WebKit bug 180696)' };
  }

  // 7. Route moved off-device after playback started.
  if (s.remoteRouteActive === true) {
    return { state: State.REMOTE_ROUTE, canProcess: false,
             reason: 'audio was routed to an external device' };
  }

  return elementKind === 'video'
    ? { state: State.LOCAL_HTML_VIDEO, canProcess: true,
        reason: 'local movie or episode playback through the web video element' }
    : { state: State.LOCAL_HTML_AUDIO, canProcess: true,
        reason: 'local playback through the web audio element' };
}

/** User-facing status text. Never says "on" for a state that cannot process. */
export function statusText(state, { eqEnabled = false, presetName = '', analyzing = false } = {}) {
  switch (state) {
    case State.REMOTE:            return 'Equalizer unavailable — audio is playing on another device';
    case State.REMOTE_ROUTE:      return 'Equalizer unavailable — audio was routed to an external device';
    case State.NOT_AUDIO_ELEMENT: return 'Equalizer unavailable for this player';
    case State.CORS_TAINTED:      return 'Equalizer unavailable for this stream';
    case State.HLS_ON_WEBKIT:     return 'Equalizer unavailable for transcoded audio in Safari';
    case State.VIDEO_ON_WEBKIT:   return 'Equalizer unavailable for video in Safari';
    case State.LOCAL_IDLE:        return 'Equalizer ready';
    case State.UNKNOWN:           return 'Equalizer unavailable';
    case State.LOCAL_HTML_AUDIO:
    case State.LOCAL_HTML_VIDEO:
      if (analyzing) return 'Analyzing…';
      if (!eqEnabled) return 'EQ Off';
      return presetName ? `Preset: ${presetName}` : 'Manual EQ';
    default:                      return 'Equalizer unavailable';
  }
}
