/**
 * Generates docs/PRESETS.md from the actual preset definitions.
 *
 * Written rather than hand-maintained so the documented gains and preamp values
 * cannot drift from what the code ships. Re-run after editing presets.js.
 */
import { writeFileSync } from 'node:fs';
import { BUILTIN_PRESETS, presetPreamp } from '../dsp/presets.js';
import { CENTER_FREQUENCIES, buildBands } from '../dsp/bands.js';
import { solveBandGains } from '../dsp/solver.js';

const SR = 48000;
const bands = buildBands();
const fmt = (hz) => (hz >= 1000 ? `${hz / 1000}k` : `${hz}`);
const sign = (v) => (v > 0 ? `+${v}` : `${v}`);

let out = `# Preset reference

Generated from \`dsp/presets.js\` by \`scripts/gen-presets-doc.mjs\` — do not edit by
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

| Preset | ${CENTER_FREQUENCIES.map(fmt).join(' | ')} | Preamp | Solved |
|---|${CENTER_FREQUENCIES.map(() => '--:').join('|')}|--:|--:|
`;

for (const p of BUILTIN_PRESETS) {
  const { preampDb } = presetPreamp(p, SR);
  const solved = solveBandGains(bands, p.gainsDb, SR);
  out += `| **${p.name}**${p.strong ? ' ⚠️' : ''} | ${p.gainsDb.map(sign).join(' | ')} `
       + `| ${preampDb.toFixed(1)} | ${solved.maxSolvedDb.toFixed(1)} |\n`;
}

out += `\n⚠️ = deliberately strong. These change the balance a lot and cost real headroom.\n\n## What each preset is for\n\n`;

for (const p of BUILTIN_PRESETS) {
  const { preampDb, peakDb, peakFreqHz } = presetPreamp(p, SR);
  out += `### ${p.name}\n\n${p.description}\n\n`;
  if (p.gainsDb.some((v) => v !== 0)) {
    out += `Peak response **${peakDb.toFixed(1)} dB** at ${Math.round(peakFreqHz)} Hz `
         + `⇒ preamp **${preampDb.toFixed(1)} dB**.\n\n`;
  }
}

out += `## Custom presets

Any preset can be duplicated and edited. Built-ins cannot be deleted, but a custom
preset with the same name takes precedence.

The file format is versioned JSON:

\`\`\`json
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
\`\`\`

Imported files are treated as untrusted input. Gains outside ±12 dB are clamped
rather than rejected — a difference of intent is not an attack, and throwing away
someone's whole preset over one number would be worse. Malformed files, hostile keys
(\`__proto__\`), wrong band counts and future schema versions are refused without
throwing. That is covered by 11 adversarial cases in \`tests/loudness.html\` and
\`tests/integration.html\`.
`;

writeFileSync(new URL('../docs/PRESETS.md', import.meta.url), out);
console.log(`wrote docs/PRESETS.md (${BUILTIN_PRESETS.length} presets, ${out.length} bytes)`);
