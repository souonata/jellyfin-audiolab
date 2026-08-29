/**
 * Global equalizer intensity.
 *
 * The base curve is the canonical user intent. Intensity is always derived from it,
 * never from the currently audible curve, so min -> max -> med -> max cannot compound.
 * The audible curve remains inside the public +/-12 dB band contract; when scaling
 * reaches that boundary we report the affected bands so the UI can be honest.
 */

import { GAIN_MIN_DB, GAIN_MAX_DB, clampGainDb } from './bands.js';

export const INTENSITIES = Object.freeze([
  Object.freeze({ id: 'min', multiplier: 1 }),
  Object.freeze({ id: 'med', multiplier: 2 }),
  Object.freeze({ id: 'max', multiplier: 3 }),
]);

export const DEFAULT_INTENSITY = 'min';

const BY_ID = new Map(INTENSITIES.map((entry) => [entry.id, entry]));

/** Unknown/corrupt persisted values fail safely to the legacy 1x behaviour. */
export function normalizeIntensity(value) {
  return BY_ID.has(value) ? value : DEFAULT_INTENSITY;
}

export function intensityMultiplier(value) {
  return BY_ID.get(normalizeIntensity(value)).multiplier;
}

/**
 * Scale a canonical curve into the curve the graph and UI will actually use.
 * @param {number[]} baseDb
 * @param {string} intensity
 */
export function applyIntensity(baseDb, intensity) {
  const id = normalizeIntensity(intensity);
  const multiplier = intensityMultiplier(id);
  const canonicalDb = Array.from(baseDb || [], clampGainDb);
  const rawDb = canonicalDb.map((db) => db * multiplier);
  const effectiveDb = rawDb.map(clampGainDb);
  const clampedIndices = [];

  rawDb.forEach((db, i) => {
    if (db < GAIN_MIN_DB || db > GAIN_MAX_DB) clampedIndices.push(i);
  });

  return { id, multiplier, canonicalDb, rawDb, effectiveDb, clampedIndices };
}

/**
 * Manual edits are expressed in audible dB. Divide by the selected multiplier to
 * update the canonical curve, making the edit reversible across intensity changes.
 */
export function baseGainFromEffective(effectiveDb, intensity) {
  return clampGainDb(clampGainDb(effectiveDb) / intensityMultiplier(intensity));
}
