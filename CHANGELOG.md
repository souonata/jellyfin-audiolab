# Changelog

## 0.2.2 — 2026-08-30

- Fixed the panel status lagging one selection behind the preset dropdown. The live
  staging check proved that the correct DSP curve was already applied; the UI now
  publishes the preset name before it renders the new status.

## 0.2.1 — 2026-08-30

- Fixed the video OSD button when Jellyfin creates its controls after playback has
  already started. The lifecycle observer now reasserts the active video on later DOM
  mutations and captures media events even when they race the insertion observer.
- Added a live-incident regression test for late OSD mounting and an explicit console
  diagnostic when the video Web Audio graph attaches successfully.

## 0.2.0 — 2026-08-30

- Added experimental equalizer support for locally played movies and episodes in the
  Jellyfin 10.11 web video player.
- Added a separate low-latency video graph whose curve and enabled state do not leak
  into music playback; the single AudioLab button follows the active player into the
  video OSD and returns to the music bar afterwards.
- Captured Jellyfin's short-lived video element at `loadstart`, after its real URL and
  CORS policy can be checked but before decoded audio starts flowing.
- Preloaded the video limiter in its own context so the completed graph can be wired
  synchronously without disconnecting live audio.
- Made the limiter's channel count dynamic and added 5.1 coverage, preventing centre
  or surround channels from being discarded before browser downmix.
- Added Cinema, Dialogue Clarity, TV Series and Action Movie presets; clarified that
  Night Listening is EQ only and that Dialogue Clarity cannot isolate a centre channel.
- Refused Safari video and cross-origin video without CORS before the irreversible
  Web Audio claim. Cast, remote players and native MPV remain explicitly unavailable.
- Expanded classifier, lifecycle, UI/OSD, surround and responsive tests.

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
