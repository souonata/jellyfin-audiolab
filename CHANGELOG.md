# Changelog

## 0.1.10 — 2026-08-29

- Added a compact global intensity control with `min` (1×), `med` (2×) and `max`
  (3×) levels. `min` remains the default, so existing users keep the previous sound.
- Kept a canonical 1× curve so switching intensity never compounds the gains.
- Made manual edits reversible at every intensity: sliders always show the audible
  value, while the base curve is updated by the inverse multiplier.
- Added honest ±12 dB limiting. When scaling reaches the safe band range, the panel
  reports the affected bands and keeps the unclipped base curve for later use.
- Persisted intensity per Jellyfin user with a backward-compatible `min` fallback.
- Extended DSP, persistence, UI, responsive and live-playback coverage, including the
  three controls in desktop and mobile end-to-end tests.
- Made `npm run build:plugin` cross-platform by replacing its Unix-only `cp` step with
  a Node staging script.

## 0.1.9 — 2026-07-19

- Contained every callback handed to Jellyfin so AudioLab failures cannot reject the
  playback manager's own promise chain.
- Fixed playback-start item resolution by passing the active player to
  `playbackManager.currentItem()`.
- Hardened player discovery, cache invalidation, panel sizing and active-state styling
  after live staging and production findings.
