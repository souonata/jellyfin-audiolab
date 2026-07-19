/**
 * Loudness normalization — resolving how much gain a track should get.
 *
 * This is deliberately NOT the equalizer, not a compressor, and not a limiter.
 * Conflating them is how "normalization" ends up meaning "everything is loud now".
 * All this module does is decide a single gain in dB; ramping it is the graph's job.
 *
 * SOURCE OF TRUTH
 * Jellyfin already scans loudness. `AudioNormalizationTask` runs
 * `ffmpeg -af ebur128` and `DtoService` emits `BaseItemDto.NormalizationGain =
 * -18 - LUFS`. So the field is *already* an offset that lands the track at
 * -18 LUFS, and every other target is that value plus a constant.
 *
 * `albumNormalizationGain` is NOT a server field — jellyfin-web invents it by
 * fetching the album item and reading its NormalizationGain. We do the same, but
 * cache per album id, because doing it per track is one HTTP request per track for
 * a value that cannot change within an album.
 */

/** The reference the server's NormalizationGain is expressed against. */
export const SERVER_REFERENCE_LUFS = -18;

export const Mode = { OFF: 'off', TRACK: 'track', ALBUM: 'album', SMART: 'smart' };

/**
 * Targets, as integrated-loudness goals.
 *
 * `requiresCompressor` is not decoration. A night mode that only raises the target
 * makes everything louder, which is the opposite of what night listening needs —
 * the point is to lift quiet passages *without* lifting peaks, and that needs
 * dynamic range compression. AudioLab v1 ships a limiter, not a compressor, so the
 * night target is declared and refused rather than silently mis-implemented.
 */
export const TARGETS = {
  broadcast: { lufs: -23, name: 'Broadcast (EBU R128)', description: 'Quietest. Matches broadcast delivery.' },
  reference: { lufs: -18, name: 'Reference',            description: 'The value Jellyfin scanned against. No extra offset.' },
  balanced:  { lufs: -16, name: 'Balanced',             description: 'A little louder than reference. Good default for headphones.' },
  streaming: { lufs: -14, name: 'Streaming',            description: 'Matches Spotify/YouTube levels. Louder; costs headroom.' },
  night:     { lufs: -12, name: 'Night', requiresCompressor: true,
               description: 'Lifts quiet passages for low-volume listening. Needs dynamic range compression, which is not in this version.' },
};

export const DEFAULT_TARGET = 'reference';

/** Guard against a preset or an imported profile asking for something absurd. */
const MAX_ABS_GAIN_DB = 24;

/**
 * Is a normalization value real data?
 *
 * Zero is a legitimate measurement: a track mastered at exactly -18 LUFS gets
 * NormalizationGain = 0. jellyfin-web tests it with `r ? ... : ...`, so a real 0
 * falls into its "no data" branch. That happens to be harmless there (both branches
 * end at unity gain) but it is wrong as a *classification*, and we depend on the
 * classification: "unscanned" is what decides whether to fall back to an estimator
 * or to report a gap in the library. Treating a measured 0 as missing would apply an
 * estimator to a track that was already perfectly measured.
 */
export const hasGain = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * @typedef {object} Resolution
 * @property {number} gainDb  what to apply, already including the target offset
 * @property {'track'|'album'|'none'} source
 * @property {boolean} scanned whether the server had real data
 * @property {string} explanation human-readable, for the diagnostics panel
 */

/**
 * Decide the gain for one track.
 *
 * @param {object} args
 * @param {{NormalizationGain?:number|null, Name?:string}} args.item
 * @param {{NormalizationGain?:number|null}|null} [args.albumItem]
 * @param {string} [args.mode]
 * @param {string} [args.target] key into TARGETS
 * @returns {Resolution}
 */
export function resolveGain({ item, albumItem = null, mode = Mode.TRACK, target = DEFAULT_TARGET }) {
  const t = TARGETS[target] || TARGETS[DEFAULT_TARGET];
  const offset = t.lufs - SERVER_REFERENCE_LUFS; // e.g. -14 target => +4 dB

  if (mode === Mode.OFF) {
    return { gainDb: 0, source: 'none', scanned: false, explanation: 'Loudness normalization is off.' };
  }
  if (t.requiresCompressor) {
    return { gainDb: 0, source: 'none', scanned: false,
             explanation: `The ${t.name} target needs dynamic range compression, which this version does not include. No gain applied.` };
  }

  const trackGain = item ? item.NormalizationGain : null;
  const albumGain = albumItem ? albumItem.NormalizationGain : null;

  let base = null, source = 'none';
  if (mode === Mode.ALBUM) {
    // Album first, and fall back to the track only so a single unscanned album does
    // not silently disable normalization for the whole record.
    if (hasGain(albumGain)) { base = albumGain; source = 'album'; }
    else if (hasGain(trackGain)) { base = trackGain; source = 'track'; }
  } else if (mode === Mode.SMART) {
    // Smart = album when we have it (preserves the record's internal dynamics),
    // track otherwise.
    if (hasGain(albumGain)) { base = albumGain; source = 'album'; }
    else if (hasGain(trackGain)) { base = trackGain; source = 'track'; }
  } else {
    if (hasGain(trackGain)) { base = trackGain; source = 'track'; }
    else if (hasGain(albumGain)) { base = albumGain; source = 'album'; }
  }

  if (base === null) {
    return { gainDb: 0, source: 'none', scanned: false,
             explanation: 'This track has no loudness data on the server, so it plays at its original level.' };
  }

  const gainDb = Math.max(-MAX_ABS_GAIN_DB, Math.min(MAX_ABS_GAIN_DB, base + offset));
  const dir = gainDb === 0 ? 'unchanged' : gainDb > 0 ? `+${gainDb.toFixed(1)} dB` : `${gainDb.toFixed(1)} dB`;
  return {
    gainDb, source, scanned: true,
    explanation: `${source === 'album' ? 'Album' : 'Track'} loudness ${base.toFixed(1)} dB from ${SERVER_REFERENCE_LUFS} LUFS; `
      + `target ${t.lufs} LUFS ⇒ ${dir}.`,
  };
}

/**
 * Caches album items so album mode costs one request per album, not per track.
 *
 * jellyfin-web refetches the album on every track. On a 12-track record that is 12
 * requests for one number.
 */
export class AlbumGainCache {
  /** @param {(albumId:string) => Promise<any>} fetchAlbum */
  constructor(fetchAlbum) {
    this._fetch = fetchAlbum;
    this._cache = new Map();   // albumId -> item (or null when it genuinely has none)
    this._inflight = new Map();
    this.requestCount = 0;     // asserted by the tests
  }

  async get(albumId) {
    if (!albumId) return null;
    if (this._cache.has(albumId)) return this._cache.get(albumId);
    // Collapse concurrent misses: a queue change can ask for the same album from
    // several code paths within one tick.
    if (this._inflight.has(albumId)) return this._inflight.get(albumId);

    const p = (async () => {
      this.requestCount++;
      let item = null;
      try { item = await this._fetch(albumId); }
      catch { item = null; }         // a failed lookup must not break playback
      this._cache.set(albumId, item);
      this._inflight.delete(albumId);
      return item;
    })();
    this._inflight.set(albumId, p);
    return p;
  }

  clear() { this._cache.clear(); this._inflight.clear(); this.requestCount = 0; }
}

/**
 * Library-wide diagnostics: how much of the library actually carries loudness data.
 * @param {Array<{NormalizationGain?:number|null}>} items
 */
export function libraryCoverage(items) {
  let scanned = 0;
  for (const it of items) if (hasGain(it && it.NormalizationGain)) scanned++;
  const total = items.length;
  return {
    total, scanned, missing: total - scanned,
    percent: total ? Math.round((scanned / total) * 1000) / 10 : 0,
    hint: total && scanned < total
      ? 'Tracks without data play at their original level. Enable LUFS scanning for the library and run the "Audio Normalization" scheduled task to fill the gaps.'
      : 'Every track has loudness data.',
  };
}
