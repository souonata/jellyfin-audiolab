/** Stage the generated browser bundle as the plugin's embedded resource. */

import { copyFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const resources = path.join(root, 'plugin', 'Jellyfin.Plugin.AudioLab', 'Resources');
await mkdir(resources, { recursive: true });
await copyFile(path.join(root, 'dist', 'audiolab.js'), path.join(resources, 'audiolab.js'));
console.log('staged dist/audiolab.js for the Jellyfin plugin');
