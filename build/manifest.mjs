/**
 * Prepend a release to the plugin repository manifest.
 *
 * Jellyfin polls this file, matches `targetAbi` against itself, picks the newest
 * compatible version and verifies `checksum` before installing. A wrong checksum fails
 * the install with a message that never mentions checksums, so it is computed by CI
 * from the artifact itself and never typed by hand.
 *
 *   node build/manifest.mjs --version 0.1.7 --checksum <md5> --url <download url>
 */

import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : null; };
const version = arg('version'), checksum = arg('checksum'), url = arg('url');
if (!version || !checksum || !url) {
  console.error('usage: manifest.mjs --version X.Y.Z --checksum <md5> --url <url>');
  process.exit(2);
}

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const file = path.join(root, 'manifest.json');

let manifest;
try { manifest = JSON.parse(await readFile(file, 'utf8')); }
catch { manifest = null; }

if (!Array.isArray(manifest) || !manifest.length) {
  manifest = [{
    guid: '32f7ead3-1770-506b-9682-fb75f139b367',
    name: 'AudioLab',
    description: 'A 10-band equalizer, loudness normalization and a peak limiter for '
      + "Jellyfin web music, movies and series. All audio processing happens in the browser. "
      + 'Unofficial; not affiliated with or endorsed by the Jellyfin project.',
    overview: 'Equalizer for the Jellyfin web player',
    owner: 'souonata',
    category: 'General',
    imageUrl: '',
    versions: [],
  }];
}

const entry = {
  version: `${version}.0`,
  changelog: '',
  targetAbi: '10.11.0.0',
  sourceUrl: url,
  checksum,
  timestamp: new Date().toISOString().replace(/\.\d+Z$/, 'Z'),
};

// Newest first, and never two rows for one version — a duplicate makes Jellyfin offer
// an "update" that installs the same bytes forever.
manifest[0].versions = [entry, ...manifest[0].versions.filter((v) => v.version !== entry.version)];

await writeFile(file, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
console.log(`manifest.json: ${entry.version} -> ${url}`);
