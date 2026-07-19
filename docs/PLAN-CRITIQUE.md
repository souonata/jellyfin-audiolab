## Verdict

The plan is unusually well-evidenced on **injection mechanics, upgrade safety, and rejected alternatives** (B.3, B.6, E.2) — those sections are genuinely solid and I found nothing to add. **B.4 (normalization takeover)** is the best-reasoned part of the document. Everything below is what those sections' rigor makes conspicuous by its absence elsewhere.

---

## P0 — will break implementation or is presented dishonestly

### 1. Every solver number in the plan was measured on a topology the plan does not ship
**Wrong.** `maxG=10.7 dB (all +12)`, `cond_1=4.0`, `ripple=1.03 dB`, `26.6 dB worst case`, `centerErr 0.366→0.000 after 2 Newton refinements` — all of these come from the recon's **10× peaking, Q=1.0 (and in the 0.366 case, Q=1.414)** simulation. The shipped design is **9 peaking + 1 highshelf**. The dossier itself establishes that the shelf's diagonal is exactly 0.5 and — critically — that its **off-diagonal coupling is not gain-proportional** (1.24% of set gain at +3 dB vs 1.62% at +12 dB, ~30% drift). A single linear matrix with 2 refinements has never been tested against a gain-dependent column.

**Why it matters:** to deliver +12 dB at 16 kHz the shelf must be driven to roughly +20 dB (half-gain at the corner, minus ~2 dB of leakage from the 8 kHz band). That is not "well inside range" — it is within 4 dB of the ±24 dB projection clamp for an ordinary preset, not a pathological one. The convergence claim (`0.000 dB`) and the conditioning claim are both unverified for the shipped matrix.

**Fix:** re-run the solver study with the actual topology (9 peaking Q=1.0 + highshelf, at 44.1/48/96 kHz) *before* Phase 2 starts, and replace every quoted number in B.1. If the shelf column drives the clamp, either raise the clamp or make band 10's requested gain the thing you clamp.

### 2. Band 1 is pinned to 0 dB at DC — the plan states this as a virtue and never states the cost
**Missing.** B.1 justifies peaking at 31 Hz with "lowshelf has +12.00 dB at DC" and "delivers only +0.15 dB at 100 Hz vs peaking's +1.54 dB." It never mentions the symmetric fact the dossier proved: RBJ peaking has `H(z=1) = 1` **identically**, so a +12 dB band-1 setting delivers only **+6.4 dB at 20 Hz and +1.6 dB at 10 Hz**. The plan uses exactly this argument (Nyquist pinning) to justify a *shelf* at the top and the opposite conclusion at the bottom, without acknowledging the asymmetry.

**Why it matters:** the plan's own reasoning for the highshelf ("the top band must keep working above its corner") applies verbatim to sub-bass, where content actually exists and is audible. Users will report "bass slider doesn't do anything on sub-bass."

**Fix:** state the measured 20 Hz/10 Hz delivery in B.1, and either accept it explicitly as a design choice with a documented reason, or make band 1 a lowshelf **paired with the ~20 Hz highpass the plan already needs for content hygiene** (which fully answers the DC/excursion objection).

### 3. Both contested band-type decisions sit outside the measurement window of every acceptance criterion
**Wrong.** Phase 2 criterion 2 gates ripple over **62 Hz – 8 kHz**. Criterion 1 gates accuracy *at* the 10 centers. Nothing gates 20–31 Hz or 16–20 kHz. The two most-argued decisions in the entire plan (band 1 peaking, band 10 highshelf) are untested by construction.

**Fix:** add explicit edge-band criteria: measured response at 20, 25, 31 Hz and at 16, 18, 20 kHz for "all +12" and "bass boost", with stated targets. If you can't state a target, you haven't made the decision.

### 4. The limiter design is internally contradictory and will fail its own Phase 5 gate
**Hand-waved.** "lookahead 128 samples, **attack = lookahead**, release 100 ms, **one-pole gain smoother**." A one-pole smoother is asymptotic — it does not reach the target gain within the lookahead window, by definition. Gain reduction will therefore be incomplete at the instant the peak arrives, and Phase 5 criterion 1 ("zero output samples exceed 0.8913") will fail on the full-scale square test.

**Fix:** specify the gain envelope properly — peak-hold over the lookahead window, then a *shaped* (linear or raised-cosine) attack that provably reaches the required attenuation within exactly 128 samples, with the one-pole applied only to release. Add a hard sample clamp at the ceiling as a last resort and *count* clamp events as a test metric.

### 5. "The limiter is the peak guarantee" is a sample-peak guarantee sold as a peak guarantee
**Dishonest.** Phase 5 ships true-peak **detection** only, and criterion 1 is a sample-domain assertion. A sample-peak limiter at −1 dBFS routinely exceeds 0 dBTP after reconstruction, and the plan's own chain guarantees a resample somewhere (context rate vs device rate, or OS mixer). B.1 says the limiter "not this number, is the peak guarantee" without qualification.

**Fix:** say "sample-peak ceiling of −1.0 dBFS; inter-sample peaks are measured but not limited" everywhere the guarantee is claimed, and add a measured dBTP distribution to Phase 5 rather than only ±0.3 dB agreement with ffmpeg.

### 6. `makeupGain` is in the signal chain with zero specification
**Missing.** It appears in the B.1 diagram between the biquads and the limiter. It has no value, no derivation, no owner, no test. Given `headroomGain` is fully specified upstream, either `makeupGain` is dead (delete it) or it is the thing that undoes the headroom attenuation (in which case it must be specified, and the interaction with the limiter threshold must be stated).

### 7. The AudioWorklet has no delivery mechanism
**Missing.** `addModule()` takes a URL. A.5 promises esbuild → "single file, no CDN." Worklet module fetches are also subject to CSP (`script-src`/`worker-src`) — and the plan's own artifact constraints elsewhere assume a strict CSP environment. Nothing in Phase 5 or Phase 7 says where `limiter-worklet.js` is served from or what happens if `addModule()` rejects **after** the graph is already built and the source node consumed.

**Fix:** serve it as a second file from `/usr/share/jellyfin/web/audiolab/<version>/`, add it to install/verify/uninstall, and specify the async-failure path (graph already exists → route around the worklet, degrade to the capped-gain fallback, surface status).

### 8. The watchdog predicate the dossier specified was silently replaced with a worse one
**Dropped requirement.** The dossier's compound predicate — `currentTime advancing && !paused && !muted && volume>0 && ctx.state==='running' && peak===0` — is the only formulation that distinguishes the three error-free silence modes from *music that is quiet*. The plan replaced it with "post-analyser RMS > −60 dBFS for ≥95% of 1 s windows over 30 s."

**Why it matters:** −60 dBFS over 1 s windows is reached by classical pianissimo, fade-ins, silent intros, and inter-track gaps. You will ship false alarms that tell users their EQ is broken during quiet passages, and the Phase 3 test ("disconnect the chain") only exercises the artificial case.

**Fix:** restore the compound gating predicate, require peak `=== 0` (not `< −60 dBFS`), and test it against the *real* causes: a CORS-tainted source, a suspended context, and (if reachable) Safari+HLS.

---

## P1 — real gaps that will bite

### 9. Path B is specified, never tested, and silently voids Phase 4
Path B splices downstream of Jellyfin's gain node and explicitly "never writes" `jfGain.gain`. Under Path B, AudioLab therefore has **no ramping, no selectable target, no Safari volume compensation, and no album/track mode** — i.e. the entire Phase 4 feature set is unavailable, and Jellyfin's un-ramped per-track stomp is still present. The plan never says this. No acceptance criterion in any phase exercises Path B.

**Fix:** state the Path-B degradation explicitly in B.4 and in the compatibility matrix, surface it in the status UI ("reduced mode"), and add a Phase 3 criterion that forces Path B (enable AudioLab after a track has played with normalization on) and verifies the splice survives 10 track changes.

### 10. TV is simultaneously out of scope, ✅ in the matrix, and a Phase 6 gate
Section C says TV-layout browser: EQ ✅ / Norm ✅ / AutoEQ ✅. Section F.8 says "explicitly out of scope for v1." Phase 6 criterion 4 gates release on TV slider focus behavior. Pick one.

Worse, criterion 4 as written is **unachievable**: the dossier established that on TV layout, Left/Right are handed back to the browser when a range input has focus (so they adjust the slider, not navigate) and Up/Down are unconditionally consumed by spatial nav. With ten horizontal sliders **in a row**, there is no key left to move between bands. The plan never says how band-to-band navigation works.

**Fix:** stack the bands vertically (one horizontal slider per row) so Up/Down navigates and Left/Right adjusts — then criterion 4 becomes achievable and should say so.

### 11. Uninstall leaves every user's Jellyfin normalization permanently disabled
`uninstall.sh` is entirely server-side. The `"<userId>-selectAudioNormalization" = "Off"` write lives in each browser's localStorage. After uninstall, every user loses Jellyfin's built-in normalization forever, with nothing left to explain why.

Related, unmentioned: writing localStorage directly bypasses `appStorage.set`'s change event, so the Playback settings page will display a **stale** value until reload — the settings UI and AudioLab's "Restore" button will disagree with each other.

**Fix:** store the prior value (`audiolab.priorNormalization`), restore it on disable/uninstall, document a manual browser-side step in INSTALL.md, and fire the userSettings change path (or force a settings-page refresh) rather than a bare `setItem`.

### 12. Multi-user switching is not handled anywhere
Jellyfin supports switching users **without a page reload**. Both AudioLab settings (`DisplayPreferences` per userId) and the normalization takeover key are per-user. Nothing in Phase 3 or Phase 6 reloads settings or re-asserts the takeover on user change. Not a single deliverable mentions it.

### 13. The gesture race is asserted, not closed
Path A step 3 says "on the first user gesture (captured once)." It does not say **capture phase, synchronous**. The only reason AudioLab wins is that Jellyfin's graph build sits inside a dynamic-import `.then()` — an async continuation of the same gesture. That's the load-bearing fact and it isn't written down. Nor is the deep-link case: step 2 forces `"Off"` "as soon as the user id is known," which may be *after* a queue starts playing from a URL.

**Fix:** specify capture-phase, synchronous claim; add a Phase 1 criterion for the deep-link-into-`#/queue`-and-autoplay path.

### 14. Phase 1 criterion 1 does not discriminate
"Console contains zero occurrences of `Web Audio API is not supported`" only proves anything if Jellyfin actually attempted `createMediaElementSource`. With normalization forced Off, it never attempts, so zero occurrences is guaranteed and proves nothing. The test cannot fail for the reason it was written.

**Fix:** run the ownership test twice — once with normalization left ON (Jellyfin attempts and must fail into its catch) and once with it forced Off.

### 15. Auto EQ thresholds were invented, and the preamp is ignored
Phase 8 asserts ≤2.0 dB RMS / ≤3.0 dB max fit for "5 known headphone presets" over 40 Hz–10 kHz — without a single fit having been computed. Real AutoEQ presets routinely contain high-Q notches (e.g. Q≈5, −8 dB at 6 kHz) that ten fixed octave bands **cannot** represent; ≤3.0 dB max will fail on several common presets. Separately, AutoEQ parametric files carry a **Preamp** line the import spec never mentions — ignoring it means importing a preset silently adds several dB and hands the problem to the limiter.

**Fix:** compute the fit for 5 real presets *now* and set thresholds from data; specify preamp consumption; specify the behavior when the fit exceeds tolerance (import with a warning + shown residual curve, or refuse).

### 16. "Smart" normalization mode and the estimator are named, not specified
Phase 4 lists mode `Smart` with no definition (the dossier's proposal — album gain when ≥3 consecutive same-album tracks — was dropped) and no acceptance criterion. Same for the "opt-in estimator for unscanned items": no algorithm, no window, no cache, no criterion, no tap point in the chain.

Worse, the estimator's justification contradicts the plan's own data. A.2 correctly states **851/852 items have a usable gain**. Phase 4 criterion 7 then requires "correctly reports the 141/852 split" — but 140 of those 141 carry embedded ReplayGain and *do* have a gain. Exactly **one** item on this library lacks loudness data. The estimator is a feature built for a number the plan itself refutes.

**Fix:** either cut the estimator from v1 (recommended — one item) or state the real coverage and justify it on future/remote content. Define `Smart` or delete it.

---

## P2 — smaller, but they will cost time

### 17. Non-measurable completion criteria
- Phase 2.8: "automation render < 5 s **on the dev machine**" — not a spec; different machine, different verdict.
- Phase 2.9: Firefox/WebKit "recorded as data, not a gate" — and Phase 9.1's gate is only that each cell "carries a dated measurement." A failing Firefox cell passes Phase 9. Nothing anywhere gates on cross-browser *quality*.
- Phase 3.4: "the recovery path is offered" — offered how, asserted how?
- Phase 7.6: "wired to a cron/monitor and alerts on drift" — no test that an alert is ever delivered.
- Phase 9.3: fingerprint "no-ops with one console warning" — no test that mutates the DOM to trigger it.
- Risk 6 says "measure on a real low-end device **before shipping**" — that measurement is a deliverable of no phase.

### 18. The `getFrequencyResponse` cross-check is close to tautological
Comparing your analytic RBJ evaluation against Chromium's RBJ evaluation catches transcription errors, not implementation divergence. It's worth keeping — just stop presenting a 0.01 dB agreement as evidence the engine is correct. The rendered-signal tests (2.1/2.2) are the real ones.

### 19. Context lifecycle events are missing from every deliverable
No `ctx.onstatechange` handler appears in any phase's deliverable list, despite the plan flagging iOS re-suspension as UNVERIFIED and requiring "active re-detection." Also absent: output-device change (Bluetooth switch), `setSinkId`, and OS/media interruptions (call, Siri). "Never call close()" is stated; "what to do when the platform suspends you anyway" is not.

### 20. Multichannel and channel-linking unspecified
FLAC 5.1 music exists. Filters correctly leave `channelCountMode:'max'`, but the limiter worklet's channel handling is unstated — unlinked per-channel gain reduction causes stereo image shift on peaks. The AnalyserNode watchdog also downmixes, which hides a single dead channel.

### 21. No i18n, no a11y
Jellyfin ships `globalize` in the DI bag and supports RTL. Every AudioLab string in the plan is hardcoded English. Ten sliders with no specified `aria-label`/`aria-valuetext`. Phase 6 has zero a11y criteria. For something appended into a first-party settings page, this reads as unfinished.

### 22. Settings blob has no schema, version, or migration story beyond a key name
`audiolab.eq.v1` is a key, not a contract. A corrupt or hostile blob is parsed at boot, before playback. Phase 8.2 hardens *preset file* import but not the settings read path. No size bound, despite the dossier's note that every save rewrites the entire `CustomPrefs` dictionary.

### 23. Phase 0 is gated on an undecided item
Phase 0 done-when #3 requires the staging LXC. F.9 leaves the staging container an open user decision. Mark Phase 0 blocked on F.9 or move the decision above the milestone plan.

### 24. `DPkg::Post-Invoke` failure semantics unstated
The hook runs after *every* dpkg invocation. A nonzero exit can abort apt. It also races the systemd path unit. Idempotency is claimed but atomicity (temp-file + rename) is not. `reinject.sh` must be `set +e`, trap everything, and always `exit 0`.

### 25. The config.json conffile trade is asserted, not weighed
F.2 acknowledges the prompt. It omits the non-interactive default: `--force-confold` keeps our entry but **silently drops new upstream plugins** — a 10.12 player plugin would never register, producing a subtly broken client that looks like a Jellyfin bug. And the alternative the plan rejects (webpack scan) had its main footgun removed by the dossier's own finding: use a **string** chunk id, which cannot collide with numeric ids and therefore cannot mark a real chunk installed. The plan calls the webpack path "genuinely footgunny" while quoting only the numeric-id failure mode it was told how to avoid.

### 26. Product-level honesty gap on normalization scope
The user asked for loudness normalization. The plan correctly rules out cast/mobile/TV clients — but never says the consequence out loud: **the same library sounds different depending on which client you use**, and AudioLab's target selection is browser-only. That belongs in NON-GOALS *and* in the UI, not just in a compatibility table.

### 27. No preset management, no master toggle
`dsp/presets.js` is a Phase 2 deliverable. Phase 6's UI ships 10 sliders, a curve, and a settings section — no save/name/delete of user presets, no A/B compare, no visible enable/disable toggle (bypass is described only as an engine behavior). For "production-quality," that's the difference between a demo and a feature.

### 28. License unstated
The extension reuses jellyfin-web class names and markup patterns and is distributed as an artifact. GPL-2.0 implications are never mentioned; the plan covers only the trademark/endorsement disclaimer.

---

## What I'd fix first

1. Re-derive the solver on the shipped topology (#1) — everything numeric in B.1 currently belongs to a different filter bank.
2. Fix the limiter gain envelope (#4) and downgrade the peak claim to sample-peak (#5) — otherwise Phase 5 fails and the claim was never true.
3. Restore the compound watchdog predicate (#8) — the current one ships false alarms.
4. Resolve TV (#10) and Path B (#9) — one is a three-way contradiction, the other is untested code on the critical path.
5. Add edge-band acceptance criteria (#3) and state band 1's real low-frequency delivery (#2) — the plan currently cannot fail a test on either contested decision.