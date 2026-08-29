# AudioLab for Jellyfin

A 10-band equalizer, loudness normalization and a peak limiter for Jellyfin's **web
players for music, movies and series**. All audio processing happens in your browser;
the server only delivers the code.

Unofficial. Not affiliated with or endorsed by the Jellyfin project.

---

## Install

**As a Jellyfin plugin** — Dashboard → Plugins → Repositories → **+**:

```
https://raw.githubusercontent.com/souonata/jellyfin-audiolab/main/manifest.json
```

Install **AudioLab**, restart Jellyfin, hard-refresh the browser. The plugin never
writes to `jellyfin-web`: it adds its script tag to `index.html` as the response is
written, so a server upgrade cannot wipe it and a read-only web root (most Docker
installs) is not a problem.

**As a userscript** — install `audiolab.user.js` from the
[latest release](https://github.com/souonata/jellyfin-audiolab/releases) in Tampermonkey
or Violentmonkey. Same code, no server access required. This is the only option on a
server you do not administer.

## Use HTTPS

`AudioWorklet`, which the peak limiter is built on, exists only in a secure context.
Over plain `http://` the equalizer still works, but the limiter does not load — and
because headroom then falls back to a conservative peak-safe rule, **presets sound
audibly quieter** (measured: −2.6 LU versus −0.04 LU for the Rock preset).

## Global intensity

The equalizer panel has three compact intensity levels: **min**, **med** and **max**.
They apply the selected curve at 1×, 2× or 3× its distance from flat. `min` is the
default and is exactly the sound AudioLab used before this control existed.

Intensity is always calculated from a canonical 1× curve, so repeatedly switching
between the three levels never compounds the gain. Sliders and readouts show the value
you are actually hearing. If you edit a band while `med` or `max` is selected, AudioLab
updates the base curve by the inverse multiplier, making the edit fully reversible.

Bands remain inside the safe ±12 dB range. If a 2× or 3× curve reaches that limit, the
panel says how many bands were limited, draws the delivered response and preserves the
original base curve. Flat remains flat at every intensity.

## Movies and series (experimental)

AudioLab now follows Jellyfin's browser video player. When a film or episode starts,
the same equalizer button moves into the video OSD and controls an independent,
low-latency graph; the music curve is not carried into the soundtrack. The video graph
is released when Jellyfin destroys its short-lived `<video>` element and its settings
are restored for the next episode.

The preset list puts **Cinema**, **Dialogue Clarity**, **TV Series**, **Action Movie**
and **Night Listening (EQ only)** first while video is active. Dialogue Clarity shapes
the final decoded mix around speech frequencies; it cannot isolate a centre channel.
Night Listening is tonal shaping, not dynamic-range compression.

This first video release is available for local playback in Chromium and Firefox. It
fails closed for cast/remote playback, cross-origin streams without CORS, native MPV
players and Safari video. Safari is deliberately refused because Jellyfin assigns the
source after creating the element, while WebKit's HLS/Web Audio path can produce
irrecoverable digital silence.

---

## What it actually does

**The equalizer is not a row of independent filters.** Ten octave-spaced bands overlap,
so setting every slider to +6 dB in the naive way produces up to **+12.4 dB** at some
frequencies — a measured 6.4 dB error. AudioLab solves the interaction matrix with
Levenberg–Marquardt so the *measured* response matches the curve you drew: worst-case
deviation **0.0085 dB** across the audible band.

**Loudness is matched, not merely protected.** Automatic headroom used to come from the
peak of the response, which is the right question for clipping and the wrong one for
level — every preset came out several dB quieter than flat, and quieter reliably reads
as worse. Compensation is now computed the way BS.1770 hears it (K-weighting over a pink
spectrum). Measured against flat: Rock −0.04 LU, Pop −0.08 LU, Bass Boost +0.16 LU.

**The limiter is a real lookahead limiter**, not a clipper: min-filter → box-average →
one-pole release, with the delay line proven at L−1 samples. Its dynamic channel count
preserves stereo and 5.1/7.1 layouts until the browser performs the hardware downmix.
Zero samples above the ceiling on a full-scale sweep.

**It degrades honestly.** Casting, AirPlay, a CORS-tainted stream, HLS on Safari — the
button greys out and says why, rather than pretending to work. And if the graph ever
emits silence while playback continues, the watchdog abandons the chain and wires audio
straight through: you lose the equalizer, never your music.

Every number above is reproducible. `docs/EVIDENCE.md` records the measurement, the date
and the command for each one, including the ones that proved me wrong.

## What is NOT tested

Being specific matters more than sounding confident:

- **Real iOS Safari and real Android browsers.** Safari video is refused; emulated
  mobile passes the full suite;
  a user reported silence on a physical phone that I could not reproduce. The bypass
  above exists because of that report. If it happens to you, please open an issue.
- **Physical Chromecast / AirPlay hardware.** The classifier's remote-device paths are
  unit-tested against synthetic snapshots only.
- **Docker.** The request-time injection is designed for it and should work; nobody has
  run it there yet.
- **Jellyfin other than 10.11.x.** DOM anchors in `jellyfin-web` are a moving target.
- **Firefox spectral purity**: one assertion fails (−59.3 dBc against a −75 limit) and
  has not been investigated.
- **A/V sync on physical TVs/receivers.** Video uses an `interactive`-latency context
  and adds 127 limiter samples, but it has not been measured through HDMI hardware.

## Develop

```bash
npm install
node tests/run-matrix.mjs                    # DSP + unit suites, Chromium/Firefox/WebKit
node build/bundle.mjs                        # dist/audiolab.js and dist/audiolab.user.js
npm run build:plugin                         # bundle + dotnet build

# End-to-end against a REAL Jellyfin (staging only — it refuses production hosts)
node tests/e2e-playback.mjs                             # control: plain Jellyfin must pass
node tests/e2e-playback.mjs --expect-audiolab           # with AudioLab installed
node tests/e2e-playback.mjs --expect-audiolab --mobile  # phone layout
```

The end-to-end test exists because roughly 240 unit assertions across three engines
passed while this project broke playback on a live server — twice. Every defect was an
integration or ordering problem that no unit test was shaped to see. If you change
anything on the media path, that test is the one that matters.

## Changelog

Release notes are maintained in [CHANGELOG.md](CHANGELOG.md).

## Licence

MIT. See `LICENSE`.
