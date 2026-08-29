/** Per-user AudioLab UI settings. */

import { DEFAULT_INTENSITY, normalizeIntensity } from '../dsp/intensity.js';

const INTENSITY_PREFIX = 'audiolab.intensity:';

export const intensitySettings = Object.freeze({
  key: (userId) => `${INTENSITY_PREFIX}${userId}`,

  read(storage, userId) {
    if (!storage || !userId) return DEFAULT_INTENSITY;
    try { return normalizeIntensity(storage.getItem(this.key(userId))); }
    catch { return DEFAULT_INTENSITY; }
  },

  write(storage, userId, intensity) {
    if (!storage || !userId) return false;
    try {
      storage.setItem(this.key(userId), normalizeIntensity(intensity));
      return true;
    } catch { return false; }
  },
});
