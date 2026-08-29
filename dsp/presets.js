/**
 * Built-in presets, and the import/export contract for user presets.
 *
 * Design rules for this collection (the spec calls for musically reasonable curves,
 * not random exaggeration):
 *  - Gains are the *target response* at each band's label frequency, because the
 *    solver makes the sliders mean exactly that.
 *  - Boosts stay within ~+3 dB unless the preset's name promises otherwise
 *    ("Deep Bass", "Bass Boost", "Treble Boost", "Loudness").
 *  - Prefer cuts over boosts when the goal is to remove something, so the preset
 *    costs less headroom and pushes less signal at the limiter.
 *  - Preamp is NOT hardcoded. It is computed from the real magnitude response via
 *    autoHeadroom(), so it tracks the shipped topology and Q. A hardcoded number
 *    would silently become a lie the moment either changed.
 */

import { autoHeadroom, buildBands, CENTER_FREQUENCIES, clampGainDb } from './bands.js';

export const SCHEMA_VERSION = 1;

/** @typedef {{id:string,name:string,description:string,gainsDb:number[],strong?:boolean,media?:'video'}} Preset */

/** @type {Preset[]} */
export const BUILTIN_PRESETS = [
  { id: 'flat', name: 'Flat', description: 'No processing. Bit-exact transparent — the reference for any A/B comparison.',
    gainsDb: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },

  { id: 'balanced', name: 'Balanced', description: 'Very gentle smile. Adds a little weight and air without changing the character of the mix.',
    gainsDb: [1, 1, 0.5, 0, -0.5, 0, 0.5, 1, 1, 0.5] },

  { id: 'pop', name: 'Pop', description: 'Lifts the beat and the vocal presence, slightly clears the low mids where dense pop mixes congest.',
    gainsDb: [1, 2, 1, -1, -1, 0, 1.5, 2, 2, 1] },

  { id: 'rock', name: 'Rock', description: 'Adds controlled low-end impact and upper-mid presence for guitars and snare.',
    gainsDb: [2, 3, 2, 0, -1, 0, 1.5, 2.5, 2, 1] },

  { id: 'classic-rock', name: 'Classic Rock', description: 'Like Rock but warmer and easier on the top end, which suits older, brighter masters.',
    gainsDb: [2, 2.5, 2, 0.5, -0.5, 0, 1, 1.5, 1, 0] },

  { id: 'metal', name: 'Metal', description: 'Tight low end, scooped mids, articulate top so fast picking stays legible.',
    gainsDb: [1, 2.5, 1.5, -1, -2, -1, 1, 2.5, 2.5, 1] },

  { id: 'electronic', name: 'Electronic', description: 'Extends the sub and opens the top for synthetic material that has real content at both extremes.',
    gainsDb: [4, 3, 1.5, 0, -1, 0, 0.5, 2, 2.5, 2] },

  // Deliberately kept apart from Electronic: that one extends the sub and the air for
  // headphone listening, this one pushes the kick fundamental and presence the way a
  // club system does, with less sub and less top. An earlier draft had the two curves
  // 0.27 dB RMS apart, which is not a preset — it is the same preset twice.
  { id: 'dance', name: 'Dance', description: 'Club-style punch: the kick fundamental and vocal presence come forward, the deep sub and the very top stay restrained.',
    gainsDb: [3, 4, 1, -1.5, -2, -0.5, 1, 2.5, 3, 1.5] },

  { id: 'hip-hop', name: 'Hip-Hop', description: 'Sub-bass emphasis for 808s, with a small presence lift so the vocal stays in front of it.',
    gainsDb: [4.5, 3.5, 1.5, 0, -0.5, 0.5, 1.5, 1.5, 1, 0.5] },

  { id: 'rnb', name: 'R&B', description: 'Warm low end and smooth, forward vocals without the hard upper-mid edge.',
    gainsDb: [3, 2.5, 1.5, 0.5, 0, 0.5, 1.5, 1.5, 1, 0.5] },

  { id: 'jazz', name: 'Jazz', description: 'Nearly neutral. A touch of warmth for double bass and a little air for brushes and cymbals.',
    gainsDb: [1.5, 1.5, 1, 0.5, 0, 0, 0.5, 1, 1.5, 1.5] },

  { id: 'classical', name: 'Classical', description: 'Deliberately close to flat — well-recorded orchestral material rarely needs help. Slight air only.',
    gainsDb: [0, 0.5, 0.5, 0, 0, 0, 0.5, 1, 1.5, 2] },

  { id: 'acoustic', name: 'Acoustic', description: 'Body for the instrument plus string detail, for sparse and unprocessed recordings.',
    gainsDb: [1.5, 1.5, 1, 0, -0.5, 0.5, 1.5, 2, 2, 1.5] },

  { id: 'vocal', name: 'Vocal', description: 'Pushes the voice forward and removes rumble and mud around it. Mostly cuts, so it costs little headroom.',
    gainsDb: [-3, -2, -1, 0.5, 1.5, 2.5, 3, 2, 0.5, 0] },

  { id: 'spoken-word', name: 'Podcast / Spoken Word', description: 'Maximum intelligibility: strong rumble removal, midrange lift, softened sibilance.',
    gainsDb: [-6, -4, -2, 0, 1.5, 3, 3, 2, 0, -1] },

  // Movie and series curves deliberately stay conservative. The browser receives the
  // final decoded mix, not separate centre/effects channels, so "dialogue enhancement"
  // can only shape the frequency region where speech carries intelligibility; it must
  // never pretend to isolate a centre channel that is no longer available.
  { id: 'cinema', name: 'Cinema', media: 'video',
    description: 'A restrained cinema curve: a little impact and presence without changing the intent of a well-mixed soundtrack.',
    gainsDb: [1.5, 1.5, 0.5, 0, -0.5, 0, 1, 1.5, 0.5, 0] },

  { id: 'dialogue-clarity', name: 'Dialogue Clarity', media: 'video',
    description: 'Reduces rumble and low-mid masking, then lifts speech presence. It shapes the final mix; it does not isolate the centre channel.',
    gainsDb: [-4, -3, -1.5, -0.5, 1, 2.5, 3, 1.5, -0.5, -1.5] },

  { id: 'tv-series', name: 'TV Series', media: 'video',
    description: 'Gentle speech focus for episodic television, with less bass reduction than Dialogue Clarity.',
    gainsDb: [-2, -1, 0, 0.5, 1, 1.5, 2, 1.5, 0.5, 0] },

  { id: 'action-movie', name: 'Action Movie', media: 'video',
    description: 'Adds controlled low-end impact and effects detail while keeping the midrange from becoming crowded.',
    gainsDb: [3, 2.5, 1, -0.5, -1, 0, 1, 1.5, 1, 0.5] },

  { id: 'bass-boost', name: 'Bass Boost', description: 'Moderate, musical low-end lift that stops before the low mids get muddy.',
    gainsDb: [6, 5, 3.5, 1.5, 0, 0, 0, 0, 0, 0], strong: true },

  { id: 'deep-bass', name: 'Deep Bass', description: 'Strong sub emphasis. Needs real headroom and can overwhelm small speakers.',
    gainsDb: [9, 6.5, 3, 0.5, 0, 0, 0, 0, 0, 0.5], strong: true },

  { id: 'reduced-bass', name: 'Reduced Bass', description: 'Tames boom on desks, shelves and small rooms. All cuts — no headroom cost.',
    gainsDb: [-6, -5, -3, -1, 0, 0, 0, 0, 0, 0] },

  { id: 'treble-boost', name: 'Treble Boost', description: 'Opens up dull recordings and dark headphones.',
    gainsDb: [0, 0, 0, 0, 0, 0.5, 1.5, 3, 4, 4], strong: true },

  { id: 'reduced-treble', name: 'Reduced Treble', description: 'Softens harsh or fatiguing top end, and helps with bright masters.',
    gainsDb: [0, 0, 0, 0, 0, -0.5, -1.5, -3, -4, -4] },

  { id: 'warm', name: 'Warm', description: 'Tilts the balance downward: more body, less edge. Good for long listening sessions.',
    gainsDb: [2, 2, 1.5, 1, 0, -0.5, -1, -1.5, -1.5, -1] },

  { id: 'bright', name: 'Bright', description: 'Tilts the balance upward for clarity and detail at the cost of some weight.',
    gainsDb: [-1, -1, -0.5, 0, 0, 0.5, 1.5, 2.5, 3, 3] },

  { id: 'loudness', name: 'Loudness', description: 'Equal-loudness compensation for quiet listening, where the ear loses bass and treble first. Intended for LOW volume — it will sound exaggerated when loud.',
    gainsDb: [6, 4.5, 2, 0, -1, -1, 0, 1.5, 3, 4], strong: true },

  { id: 'small-speakers', name: 'Small Speakers', description: 'Removes sub-bass a small driver cannot reproduce anyway (and which only steals excursion), then rebuilds perceived warmth higher up.',
    gainsDb: [-6, -2, 2, 3, 1, 0, 0.5, 1.5, 1.5, 0] },

  { id: 'headphones', name: 'Headphones', description: 'A mild bass lift and gentle presence, approximating the tilt most listeners prefer over a flat headphone response.',
    gainsDb: [3, 2.5, 1, -0.5, -1, 0, 1, 1.5, 1, 0.5] },

  { id: 'night', name: 'Night Listening (EQ only)', media: 'video',
    description: 'Pulls back bass and treble while keeping voices intelligible. This is tonal shaping only, not dynamic-range compression.',
    gainsDb: [-6, -5, -2, 0, 1, 2, 2, 1, -1, -3] },

  { id: 'car', name: 'Car', description: 'Compensates road noise, which masks low mids and presence, and cuts the boom cabins add.',
    gainsDb: [-2, 1, 2.5, 1, -1, 0, 1.5, 2.5, 2, 1] },

  { id: 'custom', name: 'Custom', description: 'Your own curve. Starts flat; edit any band and it is saved per user.',
    gainsDb: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
];

const BUILTIN_IDS = new Set(BUILTIN_PRESETS.map((p) => p.id));
export const isBuiltin = (id) => BUILTIN_IDS.has(id);

/**
 * Preamp a preset needs so its boosts cannot clip, computed from the real response.
 * @param {Preset} preset @param {number} sampleRate
 * @returns {{preampDb:number, peakDb:number, peakFreqHz:number}}
 */
export function presetPreamp(preset, sampleRate) {
  const bands = buildBands();
  return autoHeadroom(bands, preset.gainsDb, sampleRate);
}

// Keys that can poison Object.prototype if assigned during a naive merge.
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Validate an imported preset. Preset files are untrusted input — they can arrive
 * from anywhere — so this is a security boundary, not a convenience.
 *
 * @param {unknown} input
 * @returns {{ok:true, preset:Preset}|{ok:false, error:string}}
 */
export function validatePreset(input) {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return { ok: false, error: 'preset must be a JSON object' };
  }
  for (const k of Object.keys(input)) {
    if (FORBIDDEN_KEYS.has(k)) return { ok: false, error: `forbidden key: ${k}` };
  }

  const v = /** @type {Record<string, unknown>} */ (input);

  if (v.schemaVersion !== undefined) {
    const sv = Number(v.schemaVersion);
    if (!Number.isInteger(sv) || sv < 1) return { ok: false, error: 'invalid schemaVersion' };
    if (sv > SCHEMA_VERSION) return { ok: false, error: `schemaVersion ${sv} is newer than supported (${SCHEMA_VERSION})` };
  }

  const name = typeof v.name === 'string' ? v.name.trim() : '';
  if (!name) return { ok: false, error: 'name is required' };
  if (name.length > 60) return { ok: false, error: 'name too long (max 60)' };

  // Accept either the flat [{frequencyHz,gainDb}] form from the spec or a bare array.
  let gains;
  if (Array.isArray(v.bands)) {
    if (v.bands.length !== CENTER_FREQUENCIES.length) {
      return { ok: false, error: `expected ${CENTER_FREQUENCIES.length} bands, got ${v.bands.length}` };
    }
    gains = v.bands.map((b) => (b && typeof b === 'object' ? Number(b.gainDb) : NaN));
  } else if (Array.isArray(v.gainsDb)) {
    if (v.gainsDb.length !== CENTER_FREQUENCIES.length) {
      return { ok: false, error: `expected ${CENTER_FREQUENCIES.length} gains, got ${v.gainsDb.length}` };
    }
    gains = v.gainsDb.map(Number);
  } else {
    return { ok: false, error: 'missing bands[] or gainsDb[]' };
  }

  if (gains.some((g) => !Number.isFinite(g))) return { ok: false, error: 'all gains must be finite numbers' };

  // Clamp rather than reject: an out-of-range gain is a difference of intent, not an
  // attack, and silently discarding the user's whole preset would be worse.
  const gainsDb = gains.map(clampGainDb);

  const rawId = typeof v.id === 'string' ? v.id : '';
  const id = /^[a-z0-9-]{1,40}$/.test(rawId) ? rawId : `user-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32) || 'preset'}`;

  const description = typeof v.description === 'string' ? v.description.slice(0, 300) : '';

  return { ok: true, preset: { id, name, description, gainsDb } };
}

/**
 * Serialise in the documented, human-readable format.
 * @param {Preset} preset @param {number} [sampleRate=48000]
 */
export function exportPreset(preset, sampleRate = 48000) {
  const { preampDb } = presetPreamp(preset, sampleRate);
  return {
    schemaVersion: SCHEMA_VERSION,
    id: preset.id,
    name: preset.name,
    description: preset.description,
    preampDb: Number(preampDb.toFixed(2)),
    bands: CENTER_FREQUENCIES.map((frequencyHz, i) => ({ frequencyHz, gainDb: preset.gainsDb[i] })),
  };
}
