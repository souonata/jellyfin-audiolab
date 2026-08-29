# Preset reference

Generated from `dsp/presets.js` by `scripts/gen-presets-doc.mjs` — do not edit by
hand.

Gains are the **response you get at that frequency**, not raw filter gains. AudioLab
solves for the filter gains that deliver them (see "Why a solver" in the README), so
what the table says is what you hear.

**Preamp** is computed from the actual magnitude response, not hand-tuned. It is the
attenuation applied so boosts cannot clip. Cut-only presets get 0 dB: an equalizer
that only removes energy must not be quietly made louder, or level-matched A/B
comparison stops meaning anything.

**Solved** is the largest filter gain the solver needed. It stays well inside the
±24 dB clamp for every shipped preset.

| Preset | 31 | 62 | 125 | 250 | 500 | 1k | 2k | 4k | 8k | 16k | Preamp | Solved |
|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| **Flat** | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0.0 | 0.0 |
| **Balanced** | +1 | +1 | +0.5 | 0 | -0.5 | 0 | +0.5 | +1 | +1 | +0.5 | -2.7 | 0.9 |
| **Pop** | +1 | +2 | +1 | -1 | -1 | 0 | +1.5 | +2 | +2 | +1 | -4.0 | 1.6 |
| **Rock** | +2 | +3 | +2 | 0 | -1 | 0 | +1.5 | +2.5 | +2 | +1 | -5.6 | 1.9 |
| **Classic Rock** | +2 | +2.5 | +2 | +0.5 | -0.5 | 0 | +1 | +1.5 | +1 | 0 | -5.1 | 1.6 |
| **Metal** | +1 | +2.5 | +1.5 | -1 | -2 | -1 | +1 | +2.5 | +2.5 | +1 | -4.5 | 2.0 |
| **Electronic** | +4 | +3 | +1.5 | 0 | -1 | 0 | +0.5 | +2 | +2.5 | +2 | -6.6 | 4.0 |
| **Dance** | +3 | +4 | +1 | -1.5 | -2 | -0.5 | +1 | +2.5 | +3 | +1.5 | -6.8 | 2.8 |
| **Hip-Hop** | +4.5 | +3.5 | +1.5 | 0 | -0.5 | +0.5 | +1.5 | +1.5 | +1 | +0.5 | -7.4 | 4.4 |
| **R&B** | +3 | +2.5 | +1.5 | +0.5 | 0 | +0.5 | +1.5 | +1.5 | +1 | +0.5 | -5.6 | 2.9 |
| **Jazz** | +1.5 | +1.5 | +1 | +0.5 | 0 | 0 | +0.5 | +1 | +1.5 | +1.5 | -3.6 | 1.4 |
| **Classical** | 0 | +0.5 | +0.5 | 0 | 0 | 0 | +0.5 | +1 | +1.5 | +2 | -3.3 | 2.0 |
| **Acoustic** | +1.5 | +1.5 | +1 | 0 | -0.5 | +0.5 | +1.5 | +2 | +2 | +1.5 | -4.0 | 1.4 |
| **Vocal** | -3 | -2 | -1 | +0.5 | +1.5 | +2.5 | +3 | +2 | +0.5 | 0 | -5.5 | 3.1 |
| **Podcast / Spoken Word** | -6 | -4 | -2 | 0 | +1.5 | +3 | +3 | +2 | 0 | -1 | -5.6 | 6.1 |
| **Cinema** | +1.5 | +1.5 | +0.5 | 0 | -0.5 | 0 | +1 | +1.5 | +0.5 | 0 | -3.5 | 1.3 |
| **Dialogue Clarity** | -4 | -3 | -1.5 | -0.5 | +1 | +2.5 | +3 | +1.5 | -0.5 | -1.5 | -5.3 | 4.0 |
| **TV Series** | -2 | -1 | 0 | +0.5 | +1 | +1.5 | +2 | +1.5 | +0.5 | 0 | -4.0 | 2.1 |
| **Action Movie** | +3 | +2.5 | +1 | -0.5 | -1 | 0 | +1 | +1.5 | +1 | +0.5 | -5.4 | 2.9 |
| **Bass Boost** ⚠️ | +6 | +5 | +3.5 | +1.5 | 0 | 0 | 0 | 0 | 0 | 0 | -10.3 | 5.8 |
| **Deep Bass** ⚠️ | +9 | +6.5 | +3 | +0.5 | 0 | 0 | 0 | 0 | 0 | +0.5 | -13.3 | 9.1 |
| **Reduced Bass** | -6 | -5 | -3 | -1 | 0 | 0 | 0 | 0 | 0 | 0 | 0.0 | 5.8 |
| **Treble Boost** ⚠️ | 0 | 0 | 0 | 0 | 0 | +0.5 | +1.5 | +3 | +4 | +4 | -6.9 | 3.8 |
| **Reduced Treble** | 0 | 0 | 0 | 0 | 0 | -0.5 | -1.5 | -3 | -4 | -4 | 0.0 | 3.8 |
| **Warm** | +2 | +2 | +1.5 | +1 | 0 | -0.5 | -1 | -1.5 | -1.5 | -1 | -4.5 | 1.8 |
| **Bright** | -1 | -1 | -0.5 | 0 | 0 | +0.5 | +1.5 | +2.5 | +3 | +3 | -5.5 | 2.8 |
| **Loudness** ⚠️ | +6 | +4.5 | +2 | 0 | -1 | -1 | 0 | +1.5 | +3 | +4 | -9.4 | 5.9 |
| **Small Speakers** | -6 | -2 | +2 | +3 | +1 | 0 | +0.5 | +1.5 | +1.5 | 0 | -4.8 | 6.8 |
| **Headphones** | +3 | +2.5 | +1 | -0.5 | -1 | 0 | +1 | +1.5 | +1 | +0.5 | -5.4 | 2.9 |
| **Night Listening (EQ only)** | -6 | -5 | -2 | 0 | +1 | +2 | +2 | +1 | -1 | -3 | -4.0 | 5.7 |
| **Car** | -2 | +1 | +2.5 | +1 | -1 | 0 | +1.5 | +2.5 | +2 | +1 | -4.5 | 2.9 |
| **Custom** | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0.0 | 0.0 |

⚠️ = deliberately strong. These change the balance a lot and cost real headroom.

## What each preset is for

### Flat

No processing. Bit-exact transparent — the reference for any A/B comparison.

### Balanced

Very gentle smile. Adds a little weight and air without changing the character of the mix.

Peak response **1.7 dB** at 57 Hz ⇒ preamp **-2.7 dB**.

### Pop

Lifts the beat and the vocal presence, slightly clears the low mids where dense pop mixes congest.

Peak response **3.0 dB** at 4091 Hz ⇒ preamp **-4.0 dB**.

### Rock

Adds controlled low-end impact and upper-mid presence for guitars and snare.

Peak response **4.6 dB** at 60 Hz ⇒ preamp **-5.6 dB**.

### Classic Rock

Like Rock but warmer and easier on the top end, which suits older, brighter masters.

Peak response **4.1 dB** at 60 Hz ⇒ preamp **-5.1 dB**.

### Metal

Tight low end, scooped mids, articulate top so fast picking stays legible.

Peak response **3.5 dB** at 7615 Hz ⇒ preamp **-4.5 dB**.

### Electronic

Extends the sub and opens the top for synthetic material that has real content at both extremes.

Peak response **5.6 dB** at 54 Hz ⇒ preamp **-6.6 dB**.

### Dance

Club-style punch: the kick fundamental and vocal presence come forward, the deep sub and the very top stay restrained.

Peak response **5.8 dB** at 57 Hz ⇒ preamp **-6.8 dB**.

### Hip-Hop

Sub-bass emphasis for 808s, with a small presence lift so the vocal stays in front of it.

Peak response **6.4 dB** at 54 Hz ⇒ preamp **-7.4 dB**.

### R&B

Warm low end and smooth, forward vocals without the hard upper-mid edge.

Peak response **4.6 dB** at 56 Hz ⇒ preamp **-5.6 dB**.

### Jazz

Nearly neutral. A touch of warmth for double bass and a little air for brushes and cymbals.

Peak response **2.6 dB** at 58 Hz ⇒ preamp **-3.6 dB**.

### Classical

Deliberately close to flat — well-recorded orchestral material rarely needs help. Slight air only.

Peak response **2.3 dB** at 8835 Hz ⇒ preamp **-3.3 dB**.

### Acoustic

Body for the instrument plus string detail, for sparse and unprocessed recordings.

Peak response **3.0 dB** at 4064 Hz ⇒ preamp **-4.0 dB**.

### Vocal

Pushes the voice forward and removes rumble and mud around it. Mostly cuts, so it costs little headroom.

Peak response **4.5 dB** at 1934 Hz ⇒ preamp **-5.5 dB**.

### Podcast / Spoken Word

Maximum intelligibility: strong rumble removal, midrange lift, softened sibilance.

Peak response **4.6 dB** at 1882 Hz ⇒ preamp **-5.6 dB**.

### Cinema

A restrained cinema curve: a little impact and presence without changing the intent of a well-mixed soundtrack.

Peak response **2.5 dB** at 56 Hz ⇒ preamp **-3.5 dB**.

### Dialogue Clarity

Reduces rumble and low-mid masking, then lifts speech presence. It shapes the final mix; it does not isolate the centre channel.

Peak response **4.3 dB** at 1895 Hz ⇒ preamp **-5.3 dB**.

### TV Series

Gentle speech focus for episodic television, with less bass reduction than Dialogue Clarity.

Peak response **3.0 dB** at 1973 Hz ⇒ preamp **-4.0 dB**.

### Action Movie

Adds controlled low-end impact and effects detail while keeping the midrange from becoming crowded.

Peak response **4.4 dB** at 54 Hz ⇒ preamp **-5.4 dB**.

### Bass Boost

Moderate, musical low-end lift that stops before the low mids get muddy.

Peak response **9.3 dB** at 57 Hz ⇒ preamp **-10.3 dB**.

### Deep Bass

Strong sub emphasis. Needs real headroom and can overwhelm small speakers.

Peak response **12.3 dB** at 55 Hz ⇒ preamp **-13.3 dB**.

### Reduced Bass

Tames boom on desks, shelves and small rooms. All cuts — no headroom cost.

Peak response **-0.0 dB** at 20000 Hz ⇒ preamp **0.0 dB**.

### Treble Boost

Opens up dull recordings and dark headphones.

Peak response **5.9 dB** at 8258 Hz ⇒ preamp **-6.9 dB**.

### Reduced Treble

Softens harsh or fatiguing top end, and helps with bright masters.

Peak response **-0.0 dB** at 20 Hz ⇒ preamp **0.0 dB**.

### Warm

Tilts the balance downward: more body, less edge. Good for long listening sessions.

Peak response **3.5 dB** at 59 Hz ⇒ preamp **-4.5 dB**.

### Bright

Tilts the balance upward for clarity and detail at the cost of some weight.

Peak response **4.5 dB** at 8202 Hz ⇒ preamp **-5.5 dB**.

### Loudness

Equal-loudness compensation for quiet listening, where the ear loses bass and treble first. Intended for LOW volume — it will sound exaggerated when loud.

Peak response **8.4 dB** at 54 Hz ⇒ preamp **-9.4 dB**.

### Small Speakers

Removes sub-bass a small driver cannot reproduce anyway (and which only steals excursion), then rebuilds perceived warmth higher up.

Peak response **3.8 dB** at 247 Hz ⇒ preamp **-4.8 dB**.

### Headphones

A mild bass lift and gentle presence, approximating the tilt most listeners prefer over a flat headphone response.

Peak response **4.4 dB** at 54 Hz ⇒ preamp **-5.4 dB**.

### Night Listening (EQ only)

Pulls back bass and treble while keeping voices intelligible. This is tonal shaping only, not dynamic-range compression.

Peak response **3.0 dB** at 1097 Hz ⇒ preamp **-4.0 dB**.

### Car

Compensates road noise, which masks low mids and presence, and cuts the boom cabins add.

Peak response **3.5 dB** at 4064 Hz ⇒ preamp **-4.5 dB**.

### Custom

Your own curve. Starts flat; edit any band and it is saved per user.

## Custom presets

Any preset can be duplicated and edited. Built-ins cannot be deleted, but a custom
preset with the same name takes precedence.

The file format is versioned JSON:

```json
{
  "schemaVersion": 1,
  "id": "my-headphones",
  "name": "My headphones",
  "description": "Tamed 4 kHz peak",
  "preampDb": -3.5,
  "bands": [
    { "frequencyHz": 31, "gainDb": 2.0 },
    { "frequencyHz": 62, "gainDb": 1.5 }
  ]
}
```

Imported files are treated as untrusted input. Gains outside ±12 dB are clamped
rather than rejected — a difference of intent is not an attack, and throwing away
someone's whole preset over one number would be worse. Malformed files, hostile keys
(`__proto__`), wrong band counts and future schema versions are refused without
throwing. That is covered by 11 adversarial cases in `tests/loudness.html` and
`tests/integration.html`.
