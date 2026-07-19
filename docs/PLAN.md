# JELLYFIN AUDIOLAB — IMPLEMENTATION PLAN v1.0

Target: Jellyfin **10.11.11+deb13** (server, web, metapackage all pinned; verified `dpkg -l` in CT 203, 2026-07-19).

---

## A. REPOSITORY ASSESSMENT

### A.1 What exists

`C:\projetos\Jellyfin\jellyfin-audiolab` is an **empty scaffold** — four directories (`dsp/`, `web-extension/`, `tests/`, `docs/`), zero files. There is no build system, no package.json, no code. Everything below is greenfield.

The only real assets today are recon artifacts in the session scratchpad, which should be **moved into the repo as the seed of `dsp/`**:
- `…\scratchpad\eq.js` (1640 B) — Chromium-exact RBJ coefficient math + magnitude evaluator
- `…\scratchpad\lin.js` (500 B) — linear solver used for the interaction matrix
- `…\scratchpad\hap-release-10.11.z.js` — unminified upstream `htmlAudioPlayer/plugin.js` for 10.11.z (the authoritative reference for the integration surface)
- `…\scratchpad\hmh.js` — unminified `htmlMediaHelper.js` (`getCrossOriginValue`)
- `…\scratchpad\{chrome_biquad.cc, bfh.cc, aph.cc, dcn.cc, mes.cc}` — Blink sources backing every DSP claim

### A.2 Target system

| | |
|---|---|
| Server | Jellyfin 10.11.11+deb13, Debian 13, LXC CT 203, apt repo `repo.jellyfin.org/debian trixie main` |
| Reachable | `http://production.example:8096` (LAN) and `https://jellyfin.example` (Cloudflare Tunnel → cloudflared on VM 200 → **direct** to production.example:8096, no body-rewriting proxy in path) |
| Web root | `/usr/share/jellyfin/web`, `root:root 0755`; `index.html` `root:root 0644`, 5331 bytes |
| Process | `jellyfin` uid 102, **all capability sets zero** (verified `/proc/<pid>/status`) — cannot write the web root |
| Upgrades | Manual only — `unattended-upgrades` not installed |
| Library | 852 Audio items, 851 with a usable normalization gain (711 from LUFS scan, 140 from embedded ReplayGain tags, 1 with neither); 31 albums, 30 with album LUFS |

### A.3 Player architecture (this is the load-bearing part)

- jellyfin-web is a **webpack-bundled React SPA**, but the audio player, the now-playing bar, the `#/queue` page and the video OSD are **legacy imperative Emby-era code**. React renders only empty container divs for those regions.
- `htmlAudioPlayer` uses **one persistent `<audio class="mediaPlayerAudio hide">`** appended directly to `document.body`, created lazily, reused for every track, never removed (`destroy()` only unbinds + `resetSrc`).
- The now-playing bar lives in `.appfooter`, also a direct `document.body` child, **outside `#reactRoot`** — React can never reconcile it away.
- Web Audio graph is built **lazily inside `play()`, in a dynamic-import `.then()`**, only when audio normalization is `TrackGain`/`AlbumGain`. `selectAudioNormalization()` returns `"TrackGain"` when unset → **normalization is ON by default**.

### A.4 Available extension points (ranked by how supported they are)

1. **`config.json` `plugins[]` + a `window` global** — `pluginManager.loadPlugin(name)` checks `if (name in window)`, awaits `window[name]()`, and constructs the returned class with a DI bag: `{events, loading, appSettings, playbackManager, globalize, appHost, appRouter, inputManager, toast, confirm, dashboard, ServerConnections}`. Runs **before `renderApp()`**. `config.json` is the **only dpkg conffile in jellyfin-web** (verified, md5 `e35e5341c3e179ae85dff5ea3664a242`). Verified today: `plugins[]` has 14 entries ending `"syncPlay/plugin"`.
2. **Public globals** — `window.ApiClient`, `window.Events` (on/off/trigger bus), `window.Dashboard` (incl. `dialogHelper`, `pageClassOn`, `pageIdOn`), `window.Emby.Page`, `window.CustomElements`. **No `window.playbackManager`.**
3. **Legacy page events** — `viewbeforeshow`/`viewshow`/`pageshow`/`viewhide`/`viewdestroy`, bubbling CustomEvents; `Dashboard.pageClassOn(evt, className, fn)`.
4. **Server DisplayPreferences `CustomPrefs`** — per-user, `[Authorize]`-only (not admin), unbounded TEXT values. This is exactly how jellyfin-web's own `userSettings` works.
5. **Server-side loudness** — `AudioNormalizationTask` already runs `ffmpeg -af ebur128=framelog=verbose`; `DtoService` emits `NormalizationGain = -18f - LUFS` (ReplayGain 2.0 reference).
6. **NOT an extension point** — there is no server-side JS injection API. Verified across all 409 shipped DLLs: no `IWebFileTransformation`/`IFileTransformation`/`ITransformation`. Upstream PR jellyfin/jellyfin#9095 that would have added it was closed unmerged in 2023. Custom CSS is rendered as React `<style>{text}</style>` (a text node) — **JS execution via CSS is impossible, settled**.

### A.5 Build & test commands (to be created)

```
npm run build         # esbuild → web-extension/dist/audiolab.bundle.js (single file, no CDN)
npm run test:unit     # Node — coefficient math, solver, classifier (pure JS oracle)
npm run test:dsp      # Playwright headless Chromium → OfflineAudioContext suite (real Blink)
npm run test:e2e      # Playwright → live/staging Jellyfin, real playback
npm run test:matrix   # same suite × chromium|firefox|webkit
npm run userscript    # dev build with ==UserScript== banner for Violentmonkey
sudo ./packaging/install.sh | verify.sh | uninstall.sh
```

**Every DSP assertion must run in real Blink**, not Node — all our implementation evidence (double-precision biquad state, per-sample coefficient recompute, `kTimeConstantsToConverge = 10`, output clamp at ±1.0) is Chromium-source-derived.

### A.6 Major risks up front

1. `index.html` is **not** a conffile — every `apt upgrade jellyfin-web` silently destroys any patch.
2. `createMediaElementSource()` is one-shot, irreversible, and Jellyfin's default-on normalization competes for it.
3. Safari + HLS → digital silence (WebKit bug 180696, still `NEW`, last activity 2026-06-19).
4. jellyfin-web is mid-React-migration; every DOM anchor is a 10.12 liability.

---

## B. ARCHITECTURAL DECISION

### B.1 Where the DSP runs

**100% in the browser, in the Web Audio graph on `<audio class="mediaPlayerAudio">`.** No server DSP, ever.

Engine:
- **10 native `BiquadFilterNode`s** — bands 1–9 peaking, band 10 highshelf. Blink implements Biquad in Direct Form I with **double-precision coefficients AND double-precision state** (`AudioDoubleArray b0_…a2_; double x1_,x2_,y1_,y2_;`), so the usual "float32 conditioning at 31 Hz" argument for a custom worklet does not apply. An AudioWorklet EQ would be strictly worse.
- **Exactly one `AudioWorklet`** — the lookahead limiter. `DynamicsCompressorNode` is disqualified on three independent grounds from Blink source: `kMaxRatioValue = 20.0f` (no ∞:1), `constexpr float kPreDelay = 0.006f` (6 ms you cannot disable), and an undocumented perceptual makeup `powf(1/Saturate(1,k), 0.6f)` that raises output after compression. It cannot guarantee a ceiling.
- **`IIRFilterNode` only for fixed kernels** (BS.1770 K-weighting, true-peak interpolation) — its coefficients are immutable after construction, so it is unusable for sliders.

Signal chain (single `AudioContext`, built once, never torn down):

```
<audio class="mediaPlayerAudio">
  → MediaElementAudioSourceNode
  → volCompGain      (Safari only: element.volume, since Safari's gain is absolute)
  → normGain         (loudness normalization, ramped)
  → headroomGain     (auto: −(max(0, analyticPeak_dB) + 1.0) dB)
  → BQ1 … BQ10       (peaking ×9 + highshelf)
  → makeupGain
  → limiterWorklet   (lookahead 128 frames, ceiling −1.0 dBFS)
  → analyser         (silence watchdog tap)
  → ctx.destination
```

Context creation: `new AudioContext({ latencyHint: 'playback' })` — **no `sampleRate` option**. Blink only instantiates a `MultiChannelResampler` in `MediaElementAudioSourceHandler` when source rate ≠ context rate; forcing 44100 on 48 kHz hardware adds a *second* resample. All coefficients are computed from `ctx.sampleRate` at graph-build time. Do not pin `channelCount` on filters (`src` changes can change channel count mid-session).

Concrete parameter set (every number traceable to a measurement in the dossier):

| Parameter | Value |
|---|---|
| Centers | 31, 62, 125, 250, 500, 1k, 2k, 4k, 8k, 16k Hz |
| Q (bands 1–9) | **1.0** — ripple-optimal (independently found by both the recon and its adversary: minimum ripple at Q ≈ 0.9–1.0), matrix condition number 4.0 (1-norm) |
| Band 10 | highshelf (Q ignored by spec: `S = 1` is normative, `alpha_S` fixed) |
| Band 1 | **peaking, not lowshelf** — a 31 Hz lowshelf has +12.00 dB at DC and delivers only +0.15 dB at 100 Hz vs peaking's +1.54 dB. Useless as a bass control *and* a headroom/excursion hazard |
| User range | −12 … +12 dB |
| Solver | 10×10 interaction matrix built at a 12 dB probe + **2 Newton refinements** (center error 0.366 → 0.000 dB) |
| Gain ceiling | ±24 dB via **box-constrained projected least squares**, justified on UI coherence and filter ringing — **not** on clipping or numerics (cond ≈ 3.4; Tikhonov damping is a misdiagnosis and provably inert below λ=0.3) |
| Smoothing | `cancelScheduledValues(now); setValueAtTime(p.value, now); linearRampToValueAtTime(target, now+0.03)` |
| Limiter | ceiling −1.0 dBFS, lookahead 128 samples (2.67 ms @48k = exactly one render quantum), attack = lookahead, release 100 ms |
| Headroom | `−(max(0, analyticMagnitudePeak_dB) + 1.0)` dB; the **limiter**, not this number, is the peak guarantee (L1 norm of "all +12" is 20.17 dB vs 12.21 dB magnitude peak) |

Three corrections to the raw recon that this plan adopts:
- **Q is not the overshoot lever.** No Q eliminates the +18 dB overshoot at "all sliders +12" (Q=4.32 still gives +12.89; asymptote ≈ +12.4). Overshoot is a gain-staging problem solved by `headroomGain`; raising Q trades a correctable level offset for uncorrectable comb-filter timbre (ripple 4.93 dB at Q=1.0 → 10.30 dB at Q=4.32).
- **Do not claim bit-exact flat mode.** At 0 dB the RBJ coefficients collapse to `b0=1, b1==a1, b2==a2`, and the recon measured exactly 0.0 error in its own JS sim — but whether Chromium's evaluation order yields bit-exactness is **UNVERIFIED**. Tests assert **≤ −100 dBFS after a 500 ms settle** (measured: −34 dBFS @20 ms, −59 @50 ms, −100.7 @100 ms), which is sufficient for every design decision below.
- **`setTargetAtTime` is rejected for CPU, not exactness.** Chromium *does* slam exactly to target (`default_value = last_event->Value()`; `std::ranges::fill(..., target)`) — but only after 10·τ, keeping the param on the varying path ~200 ms vs ~30 ms, which on 10 biquads × 2 channels means per-frame `fdlibm::sin/cos/pow` coefficient recomputation for 6.7× longer. **`cancelAndHoldAtTime` support is UNVERIFIED across engines** — use the `cancelScheduledValues` + `setValueAtTime` anchor form, which is universal.

Absolute rules: **never change `BiquadFilterNode.type` at runtime** (Blink's `Process()` uses `AutoTryLock` and outputs a full quantum of silence on failure — a 2.67 ms audible dropout). **Never call `AudioContext.close()`** (the element can never be re-sourced afterwards). **Never set `gain.automationRate = 'k-rate'`** as an optimization — that quantizes changes to 2.67 ms steps, which *is* the zipper artifact.

### B.2 Frontend ↔ server interaction

**No server component in v1.** All three data needs are already served by core APIs:

| Need | Mechanism |
|---|---|
| Track loudness | `BaseItemDto.NormalizationGain` (dB relative to −18 LUFS) — already on the item |
| Album loudness | `GET /Items/{AlbumId}` → its `NormalizationGain`, **cached per AlbumId** (one GET per album, not per track) |
| Per-user settings | `GET/POST /DisplayPreferences/audiolab?userId=…&client=audiolab` → `CustomPrefs` |

DisplayPreferences hazards, all mandatory:
- Use a **dedicated id `audiolab`** (non-GUID ids are hashed: `itemId = displayPreferencesId.GetMD5()`), never `usersettings`. `SetCustomItemDisplayPreferences` does `ExecuteDelete()` on `(UserId, ItemId, Client)` then re-inserts — writing into `usersettings` would **delete every jellyfin-web preference**, and jellyfin-web's debounced re-POST of its cached DTO would erase ours.
- Prefix every key `audiolab.` (e.g. `audiolab.eq.v1`). **Never** use `chromecastVersion`, `enableNextVideoInfoOverlay`, `skipBackLength`, `skipForwardLength`, `dashboardTheme`, `tvhome` (stripped and re-synthesized in *every* namespace), `landing-*` (silently dropped), or anything starting `homesection` (`int.Parse` on the suffix → unhandled `FormatException` → HTTP 500).
- There is no per-key write: every save is a full GET→POST read-modify-write. Debounce ≥ 500 ms, mirror to `localStorage` for instant reads, tolerate cross-tab lost updates.

**Resolved contradiction (investigators disagreed):** one verdict concluded `albumNormalizationGain` "does not exist in 10.11.11 and AlbumGain is a no-op" by grepping *server* DLLs. That is a category error — `albumNormalizationGain` is a **client-invented property**, assigned by playbackManager from the album item's `NormalizationGain` (verbatim in the shipped bundle: `null != r.AlbumId ? t.getItem(t.getCurrentUserId(), r.AlbumId).then(e => (a.albumNormalizationGain = e.NormalizationGain, a)) : a`). Album LUFS *is* stored (30/31 albums on this server) and `DtoService` converts it. AudioLab fetches the album item itself anyway, because jellyfin-web skips this in the LiveStream branch and when `AlbumId` is null. **Phase 1 logs the real value to close this empirically.**

### B.3 Injection mechanism (chosen)

**Exactly two lines change in jellyfin-web. Nothing else.**

1. `/usr/share/jellyfin/web/index.html` — insert **before** `</body>` (non-`defer`, so it runs during parse, ahead of every deferred bundle and ahead of the async `config.json` fetch):
   ```html
   <script src="audiolab/1.0.0/bootstrap.js"></script><!--audiolab-->
   ```
2. `/usr/share/jellyfin/web/config.json` — add `"JellyfinAudioLab"` to `plugins[]` via a **JSON merge** (never a blind append).

All real code lives in `/usr/share/jellyfin/web/audiolab/<version>/` — a directory dpkg does not know about and will never touch.

`bootstrap.js` sets `window.JellyfinAudioLab = async () => class AudioLab { constructor(deps) { … } }`. jellyfin-web then constructs it **before `renderApp()`** with `{playbackManager, events, appSettings, appRouter, toast, dashboard, ServerConnections, …}`.

Why registration is worth the conffile edit: it **eliminates the webpack-internals hack entirely**. Without it, reaching `playbackManager` requires `self.webpackChunk.push([["audiolab-probe"],{},r=>req=r])` plus scanning `req.m[id].toString()` for `"[playbackmanager]"` — workable but with real footguns (pushing a *numeric* chunk id permanently marks that chunk installed and silently breaks lazy loading of e.g. hls.js). Registration replaces that with a supported-shape API. Note: `config.json`'s `plugins[]` is a **registration** mechanism only, not a delivery one — webpack context module 11167 is a static `hasOwnProperty` lookup over a literal key→chunk map, so URLs and paths reject with `MODULE_NOT_FOUND`. The `<script>` tag is non-negotiable.

Failure containment (verified): `loadPlugins()` is wrapped — `case 4: console.warn("failed loading plugins", n)`. A throwing AudioLab does **not** white-screen the app, and sibling plugins (already started by `Promise.all`'s map) still register.

#### Upgrade safety

`index.html` is **not** a conffile (jellyfin-web declares exactly one: `web/config.json`), so `apt upgrade jellyfin-web` overwrites it with no prompt and no `.dpkg-old`. Mitigation:

- `/etc/apt/apt.conf.d/99-audiolab-reinject` with `DPkg::Post-Invoke` running an idempotent re-inject that (a) checks for the `<!--audiolab-->` marker, (b) re-appends the line to the **fresh upstream** `index.html`, (c) JSON-merges the config.json entry, (d) logs to `/var/log/audiolab-install.log`.
- A systemd `path` unit watching `index.html` mtime as belt-and-braces.
- `verify.sh` for monitoring/cron: exits non-zero if either edit is missing.
- Upgrades here are manual (no `unattended-upgrades`), so the exposure window is small and observable.

**Explicitly rejected: `--webdir` pointing at a private copy, and `dpkg-divert` on `index.html`.** The dossier assumed these were safe because "bundle hashes are query strings, not filenames." **I verified this today and it is false.** `index.html` references **content-hashed CSS filenames**:
```
<link href="46967.03edf3bb7ee048ee10be.css?4c3e5ec610f9c71cad1c" rel="stylesheet">
<link href="main.jellyfin.f725276386e5b19afe0c.css?4c3e5ec610f9c71cad1c" rel="stylesheet">
```
plus hashed `touchicon.f5bbb798cb2c65908633.png` and `favicon.bc8d51405ec040305a87.ico`. A frozen or diverted `index.html` would, after any jellyfin-web upgrade, reference stylesheets dpkg has deleted → **404 → completely unstyled application**. The JS tags use a shared build-id query (`?4c3e5ec610f9c71cad1c`) on stable filenames, which is where that claim came from — but the CSS refutes it. **Never freeze `index.html`; always re-patch the fresh one.**

Permissions are a non-issue for this design: the installer runs as root in CT 203. The `root:root` web root only blocks *in-process plugin* writes.

#### Rollback

```
./uninstall.sh
  → strip the marked <script> line from index.html
  → JSON-remove "JellyfinAudioLab" from config.json
  → rm -rf /usr/share/jellyfin/web/audiolab
  → rm /etc/apt/apt.conf.d/99-audiolab-reinject, disable the path unit
Full reset: apt install --reinstall jellyfin-web
Verify:     dpkg --verify jellyfin-web   (must report zero md5 mismatches)
```
Worst case at runtime (broken JS) the app still renders and plays; AudioLab is simply absent.

### B.4 Coexistence with Jellyfin's normalization — the one-shot problem

**AudioLab takes exclusive ownership. It does not coexist.** Justification is not territorial: Jellyfin writes `gainNode.gain.value` with **no ramp** on every track start (including hard `= 1` when the track has no data → discontinuity at every boundary), applies **positive gain with no limiter and no true-peak knowledge** (up to +4.6 dB observed on this library), and on Safari rewrites the same node on **every `volumechange`** through a handler guarded only by `browser.safari && t.gainNode` — never by the normalization setting. Sharing that node is not viable.

Path A (primary — we claim first):
1. At parse time (before any deferred bundle), create `<audio class="mediaPlayerAudio hide">` and append to `document.body`. Jellyfin's lazy `document.querySelector(".mediaPlayerAudio")` then adopts *our* element.
2. As soon as the user id is known (DI `dashboard.getCurrentUserId()` / `ApiClient`), set `localStorage["<userId>-selectAudioNormalization"] = "Off"`. With `"Off"`, htmlAudioPlayer hits `return void console.debug("normalization disabled")` **before** any `AudioContext` is constructed. Re-assert on `playerchange`/`playbackstart`. Note the read is `this.get(…) || "TrackGain"` — **absent means ON**, so never treat a missing key as "off". The user id is dashless 32-hex; if unavailable, scan `Object.keys(localStorage)` for `/-selectAudioNormalization$/`.
3. On the **first user gesture** (captured once), create the `AudioContext`, `await ctx.resume()`, call `createMediaElementSource()` exactly once, build the chain to `destination`.
4. Show a one-time dismissible notice: *"AudioLab has taken over loudness normalization; Jellyfin's built-in setting was disabled,"* with a **Restore Jellyfin default** button (sets the key back and prompts reload).

No prototype monkey-patching is required. If Jellyfin ever does reach `createMediaElementSource` on our claimed element, the **native** `InvalidStateError` fires inside Jellyfin's existing `try/catch`; `t.gainNode` stays undefined; the enclosing `(t.gainNode||(…,t.gainNode)) && (…)` short-circuits; playback continues unharmed through our graph.

Path B (fallback — Jellyfin got there first, e.g. AudioLab enabled mid-session):
Detect by attempting `createMediaElementSource` and catching `InvalidStateError`. Then splice **downstream** inside Jellyfin's own context, reachable via `playbackManager.getCurrentPlayer().gainNode.context`:
```js
jfGain.disconnect(); jfGain.connect(eqIn); eqOut.connect(ctx.destination);
```
Treat `jfGain.gain` as an **uncontrolled upstream trim we measure and never write** (Jellyfin owns it, and Safari's volumechange handler rewrites it). Because `destroy()` never nulls or disconnects `gainNode`, the splice survives track changes — but AudioLab must re-assert its connection on each track start, since Jellyfin's async `.then()` can run after ours.

Path C: if neither works → state `UNKNOWN`, build nothing, show an honest disabled state, offer reload.

**Bypass** is implemented as: ramp all band gains to 0 dB over 30 ms, then optionally hard-switch to a true dry path **≥500 ms later**, when the chain has measurably converged to ≤ −100 dBFS error and the switch is inaudible regardless of bit-exactness. Never dry/wet crossfade (the chain has **8.90 ms group delay at 31 Hz** → first comb null near 56 Hz → audible bass phasing on every toggle). Never `disconnect()` while processing (truncates a 98–172 ms impulse tail = a click). Never `close()` the context.

### B.5 Supported clients — and why

| Client | Reachable? | Why |
|---|---|---|
| Browser + `htmlaudioplayer` | **Yes** | The only player that owns an `<audio class="mediaPlayerAudio">` |
| `htmlvideoplayer` | No (v1) | Separate `<video>` element, zero `AudioContext` references in its chunk, second independent graph + A/V-sync risk |
| `youtubeplayer` | No | Cross-origin iframe |
| `chromecast`, `remoteplayer` | No | `isLocalPlayer:false`; audio is decoded on another device. DLNA renderers surface as `remoteplayer` sessions (no DLNA assembly ships in 10.11) |
| `mpvaudioplayer` (Jellyfin Media Player) | No | Native mpv via `window.api.player.*`; no media element exists |
| Android/iOS/TV native apps | No | Not jellyfin-web |
| Browser in TV layout | No bar, DSP fine | Chunk 14245 is gated on **user-agent** (`!browser.tv && !browser.xboxOne && !browser.ps4`) and the bar module *additionally* refuses to render under `layoutManager.tv`. `htmlAudioPlayer/plugin` is registered unconditionally, so the graph still works — only the mount point is missing |

**Critical gate:** `isLocalPlayer` is **not** a valid feature test. `registerPlayer` force-sets `!1 !== e.isLocalPlayer && (e.isLocalPlayer = !0)`; only `chromecast` and `sessionPlayer` opt out, so `htmlvideoplayer`, `youtubeplayer`, `bookplayer`, `pdfplayer`, `photoplayer` and `mpvaudioplayer` are all "local." Gate on `player.id === 'htmlaudioplayer'` **AND** the actual presence of `audio.mediaPlayerAudio`. Note `mpvAudioPlayer` sets `syncPlayWrapAs = 'htmlaudioplayer'`, so id checks must read `playbackManager.getCurrentPlayer()`, not a SyncPlay-wrapped id.

**Is jellyfin-web modification required? Yes — one `<script>` tag.** There is no supported alternative.

### B.6 Rejected alternatives

| Rejected | Why |
|---|---|
| **File Transformation plugin** (IAmParadox27) | Harmony-patches `Startup.Configure` located by scanning all assemblies for a type merely *named* "Startup", reflects private `_serverConfigurationManager`/`_serverApplicationHost`, side-loads DLLs via a custom `AssemblyLoadContext` with `MONOMOD_HelperDropPath`. Ships per-version `JellyfinVersionSpecific/10.11/` code paths and is "strictly 1 version compatible." **Already caused fatal server-startup failure in the field** (issue #46, "v2.5.4.0 fails to start in Jellyfin 10.11.6", `No service for type 'IWebFileTransformationReadService'`), taking dependent plugins down with it. Non-destructive and permission-proof — but a whole-server availability risk for an EQ. Document as an optional v2 migration target, never a dependency. |
| **`--webdir` private copy** / **`dpkg-divert index.html`** | Refuted today by direct inspection: `index.html` references content-hashed CSS filenames that dpkg deletes on upgrade → unstyled app. Also freezes the entire 2262-file web root and permits server/web skew (`--webdir` is a bare path with **no version negotiation**). `/etc/default/jellyfin` being a conffile does not save it: `--force-confnew` silently reverts the pointer, `--force-confold` silently drops new maintainer settings. |
| **Server plugin doing the injection** | Impossible. `IPluginServiceRegistrator` gives only `IServiceCollection` — no `IApplicationBuilder`, no `IFileProvider`. Core devs on record: *"No, that is not supported."* On-disk-rewrite plugins additionally fail EACCES here (verified `runuser -u jellyfin -- test -w …` → rc=1 on both file and directory). |
| **Custom CSS (branding or per-user)** | Rendered as `jsx("style", {children: cssText})` — a React **text node**. No tag breakout. Settled, not "probably." |
| **Plugin dashboard config page** | Does execute inline `<script>` in the main SPA document (jQuery `appendTo` after the `<!--<script` un-commenting), but only when an **admin visits that page** and dies on F5. Useful as an installer UI / debug console; useless as delivery. |
| **nginx `sub_filter` / Cloudflare Worker `HTMLRewriter`** | Both upgrade-proof, both **split-brain**: `cloudflared` (2026.6.1) does ingress routing only and cannot rewrite bodies, and `jellyfin.example` goes straight to `production.example:8096`. Patching only the tunnel leaves LAN clients un-injected — a debugging tax with no benefit. |
| **Fork jellyfin-web** | Only justified if the EQ provably cannot coexist with `htmlAudioPlayer`. It can (Path A + B). Highest ongoing cost: inherit the whole 10.11.x → 10.12 rebase. |
| **Server-side FFmpeg `-af` fallback for cast targets** | No supported hook (`-af` is emitted by `EncodingHelper.GetAudioFilterParam`; compiled audio-filter literals are `volume=`, 19 × `pan=`, `asetpts=` — plus a second `-af ebur128` site in the normalization task). Forcing it via an `EncoderAppPath` wrapper or Harmony patch **defeats direct play** (lossy re-encode of FLAC on a box with `HardwareAccelerationType=none`), gives **no realtime control** (every slider move restarts the stream), scales per-listener, and — decisively — **EQ settings cannot contribute to the transcode cache key**, so one user's EQ would be served to another from `/var/cache/jellyfin/transcodes`. **Hard out of scope; documented as a non-goal.** |

---

## C. COMPATIBILITY MATRIX

Legend: ✅ works · ⚠️ works with caveat · ❌ blocked · n/a not applicable. "EQ" = the 10-band biquad chain; "Norm" = AudioLab loudness normalization; "AutoEQ" = target-curve/adaptive layer (follows EQ).

| Environment | EQ | Norm | AutoEQ | Notes / evidence |
|---|---|---|---|---|
| Chrome/Edge/Opera desktop — direct play | ✅ | ✅ | ✅ | Reference platform. All Blink evidence applies directly. |
| Chrome/Edge/Opera desktop — transcoded (HLS) | ✅ | ✅ | ✅ | `enableHlsJsPlayer` → true; hls.js attaches MSE to the same element; `elem.src` becomes a same-origin `blob:` → can never be CORS-tainted. |
| Firefox desktop | ⚠️ | ⚠️ | ⚠️ | hls.js path fine (no native HLS → MSE). **UNVERIFIED:** whether Gecko's biquad uses float32 state (would resurrect 31 Hz conditioning) and whether it clamps output at ±1.0. Must be measured in Phase 9, not assumed. |
| Chrome Android | ⚠️ | ✅ | ⚠️ | AudioWorklet reliability/throttling on low-end devices **UNVERIFIED**; limiter has a documented fallback. Solver on slider drag must be debounced 16–32 ms. |
| Safari macOS — direct play | ⚠️ | ⚠️ | ⚠️ | Progressive same-origin mp3/aac/m4a **do** work through `createMediaElementSource`. Must implement Safari's absolute-gain compensation (`gain *= elem.volume`) ourselves. **UNVERIFIED:** whether Safari disables AirPlay once a source node exists (widely reported, no primary source). |
| Safari macOS — transcoded (HLS) | ❌ | ❌ | ❌ | `enableHlsJsPlayer` returns false (native HLS + truthy runTimeTicks) → raw HLS src → **WebKit 180696**: `MediaElementAudioSourceNode` outputs zeros. Status `NEW`, last activity **2026-06-19**; not fixed in Safari 26.0 or the 27 beta. **Refuse to attach.** |
| iOS Safari — direct play | ⚠️ | ⚠️ | ⚠️ | As macOS. Additionally `appHost.supports(PhysicalVolumeControl)` → `elem.volume` writes are ignored. AudioContext re-suspension after gesture reported on modern iOS (**UNVERIFIED**, blog-sourced) — active re-detection required. |
| iOS Safari — transcoded | ❌ | ❌ | ❌ | `enableHlsJsPlayer` hard-returns `!1` for iOS → native HLS → WebKit 180696. |
| Any browser, `IsRemote` media source | ❌ | ❌ | ❌ | `getCrossOriginValue` returns `null` for `IsRemote`, and the player only assigns when truthy → element loads cross-origin no-CORS → **spec MUST: node outputs silence**. Chromium logs *"MediaElementAudioSource outputs zeroes due to CORS access restrictions."* Must be gated **before** creating the node. |
| Browser in TV layout (`layout-tv`) | ✅ | ✅ | ✅ | DSP unaffected (`htmlAudioPlayer/plugin` registered unconditionally). No now-playing bar (chunk 14245 UA-gated + layout-gated) → UI must live on `#/queue` or an own container. Sliders need `.focusable` + `tabindex="-1"`; **horizontal only** (ArrowUp/Down are unconditionally consumed by spatial nav). |
| Real TV / console UA (Tizen, webOS, Xbox, PS4) | ⚠️ | ⚠️ | ⚠️ | DSP path exists; chunk 14245 never loads → no `.appfooter`; actionsheet/dialog helpers from that chunk unavailable. **Out of scope for v1.** |
| Jellyfin Media Player, MPV **enabled** (default) | ❌ | ❌ | ❌ | `mpvaudioplayer` (priority 0, sorts ahead of htmlaudioplayer's 1) plays via native mpv; no media element exists anywhere in its 366 lines. |
| Jellyfin Media Player, MPV **disabled** | ✅ | ✅ | ✅ | `nativeshell.js` returns only base plugins; jellyfin-web's own htmlaudioplayer runs in QtWebEngine/Chromium. |
| Chromecast / Google Cast active | ❌ | ❌ | ❌ | `isLocalPlayer:false`; audio decoded on the receiver. Detected via `playerchange` + `getPlayerInfo()`. |
| Remote-controlling another session (`remoteplayer`) | ❌ | ❌ | ❌ | Same. Covers other Jellyfin apps and DLNA-via-plugin sessions. |
| AirPlay / RemotePlayback route | ⚠️→❌ | ⚠️→❌ | ⚠️→❌ | jellyfin-web never uses the standard RemotePlayback API and never listens for route changes; `document.AirPlayEnabled`/`AirplayElement` are native-shell globals, undefined in browsers. AudioLab must add its own `el.remote` (Chromium) and `webkitcurrentplaybacktargetiswirelesschanged` (WebKit) listeners and disengage. |
| Video playback (`htmlvideoplayer`) | ❌ (v1) | ❌ | ❌ | Separate element/graph; also `isNowPlayingBarEnabled:false` on video routes. Core normalization is audio-only too (65 movies / 319 episodes: zero LUFS despite `EnableLUFSScan=true`). |
| Backgrounded tab (audible) | ✅ | ✅ | ✅ | Native nodes run on the audio thread; audible tabs are exempt from Chrome timer throttling. **Never** drive DSP from `setInterval`/`rAF`. |

---

## D. MILESTONE PLAN

Every phase is gated on **measurable** criteria. "Measured" means an assertion in an automated suite unless stated.

### Phase 0 — Lab, harness, and the ability to break things safely
**Objective:** be able to develop and test without ever touching CT 203.
**Deliverables:** repo skeleton (esbuild, eslint, Playwright with chromium/firefox/webkit); pure-JS coefficient oracle ported from `scratchpad/eq.js` + `lin.js` into `dsp/`; a userscript dev harness (Violentmonkey, `@run-at document-start`, matching `production.example:8096` and `jellyfin.example`); a **throwaway staging LXC** installed from the same apt repo pinned to `10.11.11+deb13`; `docs/EVIDENCE.md` recording every verbatim quote this plan depends on with its file path.
**Done when:**
1. `npm run test:dsp` boots headless Chromium, renders an `OfflineAudioContext`, exits 0.
2. The userscript logs a version fingerprint on the live server (`jellyfin-web` build id parsed from a `<script src>` query, presence of `#reactRoot`, `.appfooter`, `audio.mediaPlayerAudio`) with **zero server modification**.
3. On staging, `apt install --reinstall jellyfin-web` is scripted and demonstrated to restore a pristine `index.html` (`dpkg --verify jellyfin-web` clean) — i.e. the test for the upgrade hazard exists *before* the mitigation does.

### Phase 1 — DSP proof-of-processing spike ← **the go/no-go gate**
**Objective:** prove, by measurement, that AudioLab can take exclusive control of Jellyfin's real audio path on the real server and demonstrably alter the signal.
**Deliverables:** `web-extension/spike/` userscript implementing Path A steps 1–3 with a **single** peaking biquad at 1 kHz plus pre- and post-filter `AnalyserNode`s exposed as `window.__audiolabProbe`; a Playwright script that logs in, plays known tracks, and captures spectra; a spike report in `docs/`.
**Done when — all of these, on ≥3 real library tracks:**
1. **Ownership.** `createMediaElementSource()` succeeds from AudioLab and the console contains **zero** occurrences of `"Web Audio API is not supported in this browser"` (Jellyfin's catch message) and zero `InvalidStateError`.
2. **Processing.** With the filter at +12 dB: post/pre energy ratio in the 900–1100 Hz bins ≥ **+10.0 dB**, and |ratio| ≤ **1.0 dB** at 100 Hz and 8 kHz.
3. **Transparency.** With the filter at 0 dB: |post/pre| ≤ **0.2 dB** across 20 Hz–16 kHz.
4. **Not-silent.** Post-analyser RMS > −60 dBFS for ≥95% of 1 s windows over 30 s (this *is* the watchdog predicate, exercised for real).
5. **Both hosts.** Reproduced on `production.example:8096` **and** `jellyfin.example` — proving the Cloudflare Tunnel introduces no cross-origin taint.
6. **Metadata reality check.** Logged for each track: `item.NormalizationGain`, `mediaSource.albumNormalizationGain`, `mediaSource.IsRemote`, resolved `elem.currentSrc`, whether it ends `.m3u8`, and whether `player._hlsPlayer` is set. This closes the album-gain contradiction and establishes the real direct-play/transcode ratio of this library.
7. **Transcode case.** Repeat with a bitrate cap forcing transcode; record per browser.
**Kill criterion:** if (2) cannot be achieved in Chromium on the live server, stop and re-plan the architecture.

### Phase 2 — EQ engine, solver, offline suite
**Objective:** a correct, measured 10-band engine independent of Jellyfin.
**Deliverables:** `dsp/bands.js`, `dsp/coeffs.js`, `dsp/solver.js` (interaction matrix + 2 Newton refinements + box-constrained projection), `dsp/graph.js`, `dsp/presets.js`; `tests/dsp/` (8 suites).
**Done when:**
1. **Center accuracy** ≤ **0.25 dB** at all 10 centers for 12 presets (all +12, all −12, V, inverted-V, alternating ±12, bass boost, single-band ×5, flat).
2. **Ripple** 62 Hz–8 kHz ≤ **1.5 dB** for "all +12".
3. **Analytic model vs `getFrequencyResponse()`** ≤ **0.01 dB** max deviation over 200 log-spaced points (sampled only after ramps complete — `getFrequencyResponse` reads *current* values).
4. **Flat transparency** ≤ **−100 dBFS** max |out−in| after a 500 ms settle (pink noise, 1 s).
5. **Zipper-free** — 0→+12 dB over 30 ms on a 1 kHz sine: no FFT component above **−80 dBc** outside 1 kHz ±100 Hz.
6. **Tail** — impulse response below −100 dB within **250 ms** for all presets.
7. **Solver bounds** — worst-case solved band gain reported; ≤ **+24 dB** after projection; residual center error reported per preset (alternating ±12 is expected to be the worst case, ~26 dB unprojected).
8. **CPU** — `OfflineAudioContext` wall-clock for 60 s stereo @48 kHz with a-rate automation active vs static, ratio recorded (the recon's JS microbenchmark was invalid and is discarded). Gate: automation render < 5 s on the dev machine.
9. Runs green in chromium; firefox/webkit results recorded as **data**, not as a gate.

### Phase 3 — Player integration, lifecycle, fail-closed classifier, watchdog
**Objective:** the engine attaches to the real player, and never lies about whether it is working.
**Deliverables:** `bootstrap.js` (plugin class + DI), `integration/claim.js` (Path A/B/C), `integration/classifier.js`, `integration/watchdog.js`, `integration/status.js` (the honest status strings).
**Classifier order (first match wins):** REMOTE (`info && !info.isLocalPlayer`) → NOT_AUDIO_ELEMENT (`player.id !== 'htmlaudioplayer'`) → LOCAL_IDLE (`!player`) → CORS_TAINTED (`mediaSource.IsRemote` or cross-origin `currentSrc` with falsy `crossOrigin`) → HLS_ON_WEBKIT (`browser.safari && (src endsWith .m3u8 || _hlsPlayer set)`) → AIRPLAY/REMOTE_ROUTE → LOCAL_HTML_AUDIO. Anything unrecognised → UNKNOWN, **fail closed**.
**Done when:**
1. Classifier unit tests: **10/10** synthetic states correct (htmlaudioplayer, htmlvideoplayer, youtubeplayer, mpvaudioplayer, chromecast, remoteplayer, null, unknown-id, IsRemote, Safari+HLS); all unknowns fail closed.
2. E2E 20 consecutive tracks (mixed direct-play/transcode): **exactly 1** `AudioContext`, **exactly 1** `MediaElementAudioSourceNode`, AudioNode count constant from track 2 onward, zero console errors.
3. Cast: starting a Chromecast session flips status to REMOTE within **500 ms** of `playerchange`; disconnect flips back.
4. Watchdog: forcing silence (disconnect the chain) raises the alarm within **3 s**, the UI shows the correct message, and the recovery path (new element + restart at saved `currentTime`) is offered — never performed silently.
5. Setting takeover: `localStorage["<uid>-selectAudioNormalization"]` reads `"Off"` before first play in 10/10 fresh-session runs; the restore button round-trips.
6. Route-change events (`el.remote` connect/disconnect on Chromium) disengage the graph.

### Phase 4 — Loudness normalization (AudioLab-owned)
**Deliverables:** gain resolver (item → album via cached `getItem(AlbumId)`), modes `Off | Track | Album | Smart`, targets as offsets from −18 (`applied = NormalizationGain + (targetLUFS + 18)`): −18 Reference (0), −16 Balanced (+2), −14 Streaming (+4), −23 Broadcast (−5), Night (−12…−10 **paired with a compressor**, never gain alone); ramping; Safari volume compensation; opt-in estimator for unscanned items; diagnostics panel.
**Done when:**
1. Offline: 10 real tracks rendered at target −18 measure within **±0.5 LU** of target for ≥9/10, using an in-harness BS.1770 implementation **validated against `ffmpeg -af ebur128` on the same files** (≤0.2 LU agreement).
2. `NormalizationGain === 0` is treated as data, not as missing (Jellyfin's own `r ?` truthiness bug is not reproduced) — unit test.
3. Album mode on a 12-track album: applied gain variance across tracks = **0.0 dB**, and equal to album `NormalizationGain` + offset.
4. **One** `GET /Items/{AlbumId}` per album across a 12-track playthrough (request count asserted), not one per track.
5. Track-boundary transitions: max sample-to-sample delta ≤ the source's own max slew (no step).
6. Safari (WebKit): element volume changes reflected 1:1 in output level within **±0.2 dB**.
7. Diagnostics correctly reports the 141/852 split and explains both server-side causes (library `EnableLUFSScan` off; pre-existing `NormalizationGain` blocking the LUFS scan via `!NormalizationGain.HasValue && !LUFS.HasValue`).

### Phase 5 — Limiter worklet + auto headroom
**Deliverables:** `dsp/limiter-worklet.js` (128-frame lookahead delay line, sample-peak detect over the window, attack = lookahead, branching release 100 ms, one-pole gain smoother, gain applied to the **delayed** signal, ceiling −1.0 dBFS); BS.1770-4 true-peak **detection** (4× oversample, half-polyphase length 12, 80 dB stopband ≈ 48 taps ≈ 4.6 M MAC/s stereo @48 k); auto-headroom; no-worklet fallback.
**Done when:**
1. **Peak safety:** 12 presets × {full-scale square, full-scale 20 Hz–20 kHz sweep, 10 real tracks} → **zero** output samples exceed `10^(−1/20) = 0.8913`. Blink hard-clips at ±1.0 on the way to the OS (`Float32SampleTypeTraits::FromFloat`), so a miss is audible clipping, not float overshoot.
2. **Transparency:** −20 dBFS input → gain reduction exactly 0.000 dB, output equals input to ≤ **−120 dBFS**.
3. **Distortion:** 100 Hz sine 6 dB over ceiling → THD of limited output < **1%**.
4. **Latency:** measured added latency = **128 samples exactly** (impulse arrival index).
5. **Fallback:** with `AudioWorklet` stubbed absent, the engine still runs, positive gain is hard-capped, and presets whose analytic peak exceeds the cap are refused with an explicit message.
6. True-peak detection reports dBTP within **±0.3 dB** of `ffmpeg -af ebur128` `Peak:` on 10 files.

### Phase 6 — UI, theming, persistence
**Deliverables:** EQ button on `.nowPlayingBarRight` (desktop) and `.nowPlayingSecondaryButtons` on `#/queue` (mobile/primary); panel via `Dashboard.dialogHelper`; 10 **horizontal** sliders (`<input type="range" is="emby-slider" class="mdl-slider focusable" tabindex="-1">` + `CustomElements.upgradeSubtree`); canvas response curve; settings section appended to `.settingsContainer` on `#/mypreferencesplayback` next to `#selectAudioNormalization`; persistence per B.2.
**Done when:**
1. **Idempotency:** 30 route navigations → `querySelectorAll('#audiolab-eq-btn').length === 1` at all times (bar injection is one-shot since `.appfooter` is outside `#reactRoot`; page injection is re-applied per `pageshow` **and guarded**, because viewContainer's 3-slot ring cache restores previously-injected views).
2. **Theming:** across all 6 themes, `getComputedStyle(ourButton).color === getComputedStyle(nativeSibling).color` exactly. Canvas colors read from a hidden probe element at runtime (Jellyfin publishes **zero** CSS custom properties beyond Swiper's three; only classes in the 110-selector all-theme intersection are reused; `#00a4dc` is never hardcoded because server `CustomCss` can repaint it).
3. **Persistence:** set preset → reload → restored; jellyfin-web's own `usersettings` CustomPrefs byte-identical before/after; GET on `audiolab` parsed defensively past the 6 synthesized reserved keys.
4. **TV:** with layout forced to TV, all 10 sliders focusable and adjustable with Arrow Left/Right; no `focuscontainer-x` on the slider row (it is inert — Left/Right are handed back to the browser for range inputs); panel opens fullscreen.
5. **Mobile:** button present and visible on `#/queue` with **no `!important` CSS override**; mini-bar placement off by default.
6. Click handler calls `stopPropagation()` (the whole `.nowPlayingBar` has a delegated navigate-to-now-playing handler); panels render into `document.body` via dialogHelper (the bar sets `contain: layout style`).

### Phase 7 — Packaging & delivery
**Deliverables:** `packaging/{install.sh, uninstall.sh, verify.sh, reinject.sh}`, `/etc/apt/apt.conf.d/99-audiolab-reinject`, `audiolab-reinject.path` + `.service`, versioned asset dir, `docs/INSTALL.md` with the rollback table.
**Done when (on staging, not CT 203):**
1. `apt install --reinstall jellyfin-web` → hook restores the script tag within **2 s**; `verify.sh` exits 0. **5/5 runs pass.**
2. `install.sh` run 3× → exactly one `<script>` tag, exactly one `config.json` entry (JSON merge, not append).
3. `uninstall.sh` → `dpkg --verify jellyfin-web` reports **zero** md5 mismatches and `/usr/share/jellyfin/web/audiolab` is gone.
4. **Failure containment:** with `bootstrap.js` deliberately throwing, the app renders, `htmlaudioplayer` still plays, `chromecastPlayer` and `syncPlay` still register.
5. **Anti-freeze assertion:** the test suite asserts `index.html` is never copied or diverted, and that after a simulated upgrade every `<link href="*.css">` filename referenced by `index.html` exists on disk (guards the content-hash trap found in this review).
6. `verify.sh` is wired to a cron/monitor and alerts on drift.

### Phase 8 — Conservative Auto EQ
**Recommended v1 meaning: target-curve fitting.** Ingest an AutoEQ-style parametric preset (Peaking/LowShelf/HighShelf, corners typically ~105 Hz / ~10 kHz — legitimate there, unlike our fixed band 1) and fit it onto the 10 band gains using the **same** interaction-matrix solver. Optional, flag-gated: content-adaptive tilt.
**Done when:**
1. **Fit quality:** for 5 known headphone presets, the 10-band fit deviates ≤ **2.0 dB RMS** and ≤ **3.0 dB max** from the target over 40 Hz–10 kHz.
2. **Import safety:** malformed/hostile preset files are rejected without throwing; no filtergraph-style string is ever concatenated anywhere.
3. **Conservatism (adaptive mode, if shipped):** correction clamped to **±3.0 dB**, time constant ≥ **10 s**, computed **per album not per track**; on a 60-track shuffle the applied correction changes at most once per album and never exceeds 3 dB (asserted).
4. **Null test:** Auto EQ disabled → output identical to Phase 2 flat within **−100 dBFS**.

### Phase 9 — Hardening, matrix validation, release
**Done when:**
1. Every cell of Section C carries a **dated measurement** — browser build, evidence artifact, pass/fail — replacing every ⚠️/UNVERIFIED with data or an explicit "not supported."
2. **4-hour soak:** 200 tracks, heap growth < **5 MB**, AudioNode count constant, **zero** AudioContext recreations (Chromium caps at 6 per page).
3. **Version fingerprint check** at boot: asserts `.appfooter`, `#nowPlayingPage`, `.material-icons`, `audio.mediaPlayerAudio`, and the `pluginManager` DI shape; on mismatch it **no-ops with one console warning** rather than injecting.
4. Docs: README states plainly that AudioLab is **unofficial and not endorsed by or affiliated with the Jellyfin project**; `docs/NON-GOALS.md` records the server-FFmpeg rejection with evidence; `docs/EVIDENCE.md` is complete.

---

## E. RISK REGISTER

| # | Risk | L | I | Mitigation | Early signal it is materializing |
|---|---|---|---|---|---|
| 1 | **10.12 React migration** removes `.nowPlayingBar` / `.appfooter` / legacy `#/queue`, or changes `pluginManager`'s DI bag | M | H | Anchor DSP **only** to `audio.mediaPlayerAudio` (stable across the migration); UI anchors behind the boot fingerprint check that no-ops on mismatch; keep UI code isolated in one module | jellyfin-web `master`/10.12 beta bundle no longer contains `nowPlayingBar` insertAdjacentHTML, or `loadPlugin`'s `t in window` branch disappears |
| 2 | **`index.html` patch destroyed by `apt upgrade jellyfin-web`** | H (certain on upgrade) | M (feature silently absent) | APT post-invoke hook + systemd path unit + `verify.sh` in cron; upgrades are manual here | `/var/log/dpkg.log` shows a jellyfin-web unpack; `verify.sh` non-zero; `dpkg --verify jellyfin-web` clean when it should show our edit |
| 3 | **`createMediaElementSource` contention** — user re-enables Jellyfin normalization mid-session, another extension claims the element, or AudioLab loads late | M | H (silent EQ or total silence) | Path A claims at first gesture; setting forced to `"Off"` and re-asserted; Path B splices downstream of `player.gainNode`; Path C fails closed and offers reload | Console `"Web Audio API is not supported in this browser"` (Jellyfin's catch) or an `InvalidStateError` from our own call |
| 4 | **Safari/iOS + HLS → digital silence** (WebKit 180696) | H on that combination | H | Refuse to attach when `browser.safari && (m3u8 \|\| _hlsPlayer)`; explicit UI message; direct-play still works | Watchdog alarm correlating 1:1 with `.m3u8` sources on WebKit; bug still `NEW` at release time |
| 5 | **CORS-tainted (`IsRemote`) source → silence** | L on this library (all `Protocol=File`) | H | Gate on `mediaSource.IsRemote` and on cross-origin `currentSrc` with falsy `crossOrigin` **before** creating the node; watchdog as backstop | Chromium console *"MediaElementAudioSource outputs zeroes due to CORS access restrictions"*; alarms clustered on `.strm`/URL/LiveTV items |
| 6 | **AudioWorklet unavailable, starved, or throttled** (low-end Android, backgrounded) → limiter dropouts | M | M | Native-node fallback with a hard positive-gain cap and preset refusal; measure on a real low-end device before shipping the worklet as default | `onprocessorerror` fires; `ctx.outputLatency` grows; watchdog RMS dips while `elem.currentTime` advances |
| 7 | **Solver/UI CPU during slider drag on mobile** | M | L | Precompute the matrix; debounce solves to 16–32 ms; parameter changes as AudioParam automation only, never JS timers | Phase 2 CPU measurement shows a high a-rate/static ratio; dropped frames during drag |
| 8 | **DisplayPreferences lost updates / reserved-key landmine** | M | M | Dedicated `audiolab` id + `audiolab.` prefix; never `homesection*` (unhandled `FormatException` → 500) or `landing-*`; debounce ≥500 ms; localStorage mirror; defensive parse | HTTP 500 from `POST /DisplayPreferences`; settings silently reverting across tabs |
| 9 | **AudioContext leak** → Chromium's 6-context-per-page cap | L | H (playback dies on the 7th track) | Single context, built once, never closed; asserted in the Phase 9 soak | `"The number of hardware contexts provided (6) is greater than or equal to the maximum bound (6)"` |
| 10 | **Auto EQ scope creep** into a subjective, untestable feature | M | M | Define v1 as deterministic target-curve fitting with a numeric fit criterion; adaptive mode flag-gated with hard clamps | Phase 8 acceptance criteria being renegotiated rather than met |
| 11 | **Firefox/WebKit DSP divergence** (float32 biquad state, output clamping, `cancelAndHoldAtTime`) | M | M | All engine-behaviour claims re-measured in Phase 9; use the universally-supported anchor idiom; no Chromium-only assumptions in engine code | Phase 2 suite run under firefox/webkit shows >0.25 dB center error or ripple regression at 31 Hz |
| 12 | **Building on a contradicted recon claim** (album gain, bit-exact flat, iOS re-suspension) | M | M | Each is explicitly flagged UNVERIFIED and closed by a Phase 1/2/9 measurement, not by argument | Phase 1 log shows `albumNormalizationGain === undefined` on a real album track |
| 13 | **Endorsement/trademark implication** | L | M | README disclaimer; product name never uses the Jellyfin mark as a prefix in a way implying official status | — |

---

## F. OPEN DECISIONS FOR THE USER

1. **Take over Jellyfin's loudness normalization, or coexist?**
   *Recommend: take over.* Force `selectAudioNormalization` to `"Off"`, own the whole chain, show a one-time notice with a **Restore Jellyfin default** button. Coexistence means sharing a gain node that Jellyfin stomps on every track start and (on Safari) every volume change, and it forfeits ramping, selectable targets, and the limiter — which are three of the four reasons to build this.

2. **Edit `config.json` (a dpkg conffile) to register as a frontend plugin?**
   *Recommend: yes.* It buys `playbackManager` and the rest of the DI bag through jellyfin-web's own loader, replacing the `self.webpackChunk` module-scanning hack (which works but has genuine footguns). Cost: dpkg will **prompt** on upgrade if upstream changes `config.json`, and answering "install the maintainer's version" silently drops our entry. The APT hook JSON-merges it back — but you should know a prompt can appear.

3. **Scope: audio-only for v1, or include video?**
   *Recommend: audio-only.* `htmlVideoPlayer` has zero `AudioContext` references, uses a separate element, needs a second independent graph, and adds A/V-sync risk. Core Jellyfin normalization is audio-only too (zero movies/episodes carry LUFS despite `EnableLUFSScan=true`). Video is a clean v2.

4. **Safari/iOS on transcoded audio: refuse to attach, or attach and rely on the watchdog?**
   *Recommend: refuse.* WebKit 180696 is unfixed and produces **total silence**, not degraded audio, and the element binding is irreversible — a wrong call there means the user's music stops until reload. Refusing gives an honest "EQ unavailable for transcoded audio in Safari" and keeps direct-play working.

5. **What does "conservative Auto EQ" mean to you?**
   (a) **Headphone target-curve fitting** — import an AutoEQ parametric preset and least-squares-fit it onto the 10 bands. Deterministic, testable, ships in Phase 8.
   (b) **Content-adaptive spectral tilt** — measure the track/album's long-term average spectrum and gently correct it.
   *Recommend (a) as the v1 definition, with (b) behind a flag, clamped to ±3 dB with a ≥10 s time constant and per-album (not per-track) analysis.* (b) alone is hard to make non-annoying and much harder to prove correct.

6. **Mobile: fight the CSS to put a button in the mini-bar, or ship only on `#/queue`?**
   *Recommend `#/queue` only.* The rule (`.layout-mobile .nowPlayingBarRight button:not(.playPauseButton):not(.nextTrackButton) { display:none }`) carries no `!important` so it *can* be overridden — but it exists to de-duplicate controls in an already-cramped 4.2 em bar, and `#/queue` is the natural full-screen surface on a phone anyway.

7. **Ship a server plugin now, or later?**
   *Recommend later (v2, optional).* A plugin cannot inject anything, cannot hold per-user settings (`PluginsController` is class-level `RequiresElevation`), and duplicates loudness data that already exists. Its only real value is packaged distribution + a dashboard page — and you still need the `index.html` line regardless. Deferring avoids a per-minor recompile obligation (`TargetAbi` is a floor, not a range: `_appVersion >= targetAbi`).

8. **TV clients: support or explicitly out of scope?**
   *Recommend explicitly out of scope for v1*, while keeping the `#/queue` surface functional so it can be enabled later. The now-playing-bar chunk never loads on TV UAs and the bar refuses to render under the TV layout, so the mount point simply does not exist there.

9. **Where does the staging container live?**
   Phases 0 and 7 need a disposable Jellyfin 10.11.11 deb install to test the upgrade/reinject cycle. *Recommend a throwaway LXC on the same Proxmox host* (same template, same apt repo) rather than Docker — the Docker image has a different filesystem layout and would not exercise the dpkg conffile behaviour that this whole delivery strategy depends on.