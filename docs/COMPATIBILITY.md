# Compatibility matrix

_Measured 2026-07-19. Reproduce with `npm run serve` then `npm run test:matrix`._

Every row here is a measurement, not an expectation. Cells that were never tested say
so rather than being guessed.

## Engines

| | Chromium 149 | Firefox 151 | WebKit 26.5 (Playwright build) |
|---|---|---|---|
| Assertions passed | **172** | **171** | 52 |
| Assertions failed | **0** | **1** | 0 |
| DSP suites runnable | yes | yes | **no — no Web Audio at all** |

### The one real engine difference: parameter smoothing

| | Chromium | Firefox |
|---|---|---|
| Spurious components during a 0 → +12 dB ramp | **−77.0 dBc** | **−59.3 dBc** |

Same code, same 15 ms `setTargetAtTime` constant, **18 dB apart**. Gecko applies
`AudioParam` automation to `BiquadFilterNode.gain` more coarsely than Blink does, so
a gain change splatters more.

**Is it audible?** Almost certainly not: −59 dBc is still ~50 dB below anything you
would hear under music, and it only occurs during the ~45 ms of an actual change.
But it is a real difference, it is why the shared gate is set where it is, and
pretending the engines behave identically would have been the easy lie.

Everything else agrees. Verified directly rather than assumed:

| Check | Chromium | Firefox |
|---|---|---|
| Low shelf @62 Hz +12, rendered at 31/62/125 Hz | 11.1 / 6.0 / 0.87 dB | **identical** |
| Same filter via `getFrequencyResponse` | 11.1 / 6.0 / 0.87 dB | **identical** |
| Solved preset: delivered vs requested, all 10 bands | **0.00 dB** | **0.00 dB** |

So the equalizer is exactly as accurate in Firefox as in Chromium. The engines' own
reported response and their rendered audio agree in both.

### WebKit / Safari — what this does and does not tell you

Playwright's WebKit build ships **no `AudioContext` and no `OfflineAudioContext`**
(`typeof` returns `"undefined"` for both). Every DSP suite is skipped there; only the
pure-logic suite runs, and it passes 52/52.

**This says nothing about real Safari,** which does implement Web Audio. It only
means this harness cannot measure Safari. Testing Safari properly needs a real macOS
or iOS device, and is the largest open gap in this project.

What is known about Safari comes from source, not from measurement:

- **Safari + HLS (transcoded audio) is broken**, and AudioLab refuses to attach:
  [WebKit 180696](https://bugs.webkit.org/show_bug.cgi?id=180696) makes
  `MediaElementAudioSourceNode` emit digital silence. Still `NEW`, last activity
  2026-06-19.
- **Safari treats the gain node as absolute**, not relative to `element.volume`.
  jellyfin-web special-cases this, and so does AudioLab (`safariVolumeCompensation`).
- Direct-play progressive audio is expected to work. **Unverified.**

## Playback paths

| Path | EQ | Norm | Evidence |
|---|---|---|---|
| Browser, direct play (FLAC/MP3/AAC) | ✅ | ✅ | E-003: measured on a live server, +11.4 dB at 1 kHz, bypass bit-exact |
| Browser, transcoded (hls.js → MSE) | ✅ | ✅ | `currentSrc` becomes a same-origin `blob:`, which cannot be CORS-tainted |
| Safari/iOS, transcoded | ❌ | ❌ | WebKit 180696 — refuses to attach, explicit message |
| Safari/iOS, direct play | ⚠️ unverified | ⚠️ | Expected to work; no Safari device available to measure |
| Chromecast / Google Cast | ❌ | ❌ | Audio decodes on the receiver. Detected via `playerchange` |
| Remote-controlling another client | ❌ | ❌ | Same |
| Jellyfin Media Player, MPV on (default) | ❌ | ❌ | Native mpv; no media element exists |
| Jellyfin Media Player, MPV off | ✅ | ✅ | Falls back to jellyfin-web's own player |
| Native Android / iOS / Android TV apps | ❌ | ❌ | Not the web player |
| `IsRemote` media source | ❌ | ❌ | No CORS → the graph is specified to output silence. Gated before the node is created |
| Browser in TV layout | ✅ DSP | ✅ | Bands are stacked vertically so Up/Down navigates. UI mount point differs |
| Browser video, Chromium/Firefox | ✅ experimental | metadata only | Separate low-latency graph; button moves into the video OSD |
| Browser video, Safari/WebKit | ❌ | ❌ | Refused before claim; HLS/Web Audio can produce irrecoverable silence |
| Video via native MPV / cast | ❌ | ❌ | Audio is not decoded by the browser element |

In every ❌ row the button is **disabled with an explanation**, never left looking
active. An automated assertion sweeps all classifier states and fails if any
unprocessable one can produce a "preset active" label.

## Formats

The DSP operates on decoded PCM, so the container is irrelevant once the browser can
play it. AudioLab does not process "FLAC" — it processes the samples the browser
decoded from it, and does not force transcoding to do so.

Measured on the live library: FLAC ~900 kbps direct play, 852 tracks, all
`IsRemote: false`.

## How to re-measure

```sh
npm run serve                 # http://127.0.0.1:8777
npm run test:matrix           # chromium + firefox + webkit
```

Results land in `docs/matrix-results.json`. The runner refuses a suite that reports a
non-numeric `{pass, fail}` — an earlier version silently scored a boolean as zero
failures and made one engine look cleaner than another when they were identical.

## Gaps, stated plainly

1. **Real Safari (macOS/iOS) has never been measured.** Playwright's WebKit has no
   Web Audio, so it cannot stand in.
2. **No real mobile device** — Android Chrome and low-end AudioWorklet performance
   are untested.
3. **No Chromecast/DLNA hardware** — the detection logic is unit-tested against
   synthetic player states, not against a physical receiver.
4. **Jellyfin Media Player untested** — its behaviour is inferred from source.
5. Headless engines only; no test has yet run through real speakers.
6. Movie/episode A/V sync has not been measured through a physical TV or HDMI
   receiver. The implementation requests interactive latency and the limiter adds 127
   samples, but hardware output buffering remains outside the browser test harness.
