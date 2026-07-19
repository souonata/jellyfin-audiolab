# Installation guide

## Before you start

AudioLab edits two files inside your `jellyfin-web` installation. The uninstaller
restores both byte-for-byte — that is tested, not asserted — but please read this
page first.

**Requirements**

- Jellyfin **10.11.x** (tested against 10.11.11+deb13)
- Installed from the official apt repository on Debian/Ubuntu
- Root on the server
- `python3` (already present on any Debian Jellyfin host)

The installer refuses nothing outright on other versions, but it prints a warning if
`jellyfin-web` is not 10.11.x. The DOM anchors the UI attaches to were verified
against 10.11 and may move in 10.12.

**Strongly recommended:** install on a throwaway container first. That is how this
was developed — a second Jellyfin LXC pinned to the same version, used for
deliberately destructive upgrade and rollback tests.

## Install

```sh
git clone <repo> jellyfin-audiolab
cd jellyfin-audiolab
sudo sh packaging/install.sh
```

Then **hard-refresh** Jellyfin in the browser (Ctrl/Cmd+Shift+R). The service worker
caches aggressively; a normal reload may serve you the old page.

Play a track — the equalizer icon appears in the player bar.

### Non-default paths

```sh
sudo AUDIOLAB_WEB=/opt/jellyfin/web sh packaging/install.sh
```

### Docker

The container's web root is normally `/jellyfin/jellyfin-web` or
`/usr/share/jellyfin/web` depending on the image. **Changes inside a container are
lost when it is recreated.** Either bake AudioLab into a derived image, or bind-mount
the web root to a host directory and install into that.

```dockerfile
FROM jellyfin/jellyfin:10.11.11
COPY jellyfin-audiolab /tmp/audiolab
RUN AUDIOLAB_WEB=/jellyfin/jellyfin-web sh /tmp/audiolab/packaging/install.sh \
 && rm -rf /tmp/audiolab
```

The APT hook is pointless in a container image (there is no `apt upgrade` at
runtime), but harmless.

## Verify

```sh
sh packaging/verify.sh
```

Exit code 0 means installed and intact. Non-zero means something removed it —
almost always a `jellyfin-web` upgrade. Worth putting in cron:

```
*/30 * * * * root /path/to/packaging/verify.sh >/dev/null || logger -t audiolab "drift detected"
```

## Upgrades

`index.html` is **not** a dpkg conffile. `apt upgrade jellyfin-web` replaces it with
no prompt, no `.dpkg-old`, and no warning — measured, see `EVIDENCE.md` E-001.

The installer therefore adds `/etc/apt/apt.conf.d/99-audiolab-reinject`, which
re-applies the tag after every dpkg run. Verified 5/5 times, with a negative control
confirming the tag really does vanish without it.

`config.json` **is** a conffile. If a future jellyfin-web changes it, dpkg will
prompt you:

- **"keep the local version"** — keeps AudioLab registered, may miss upstream changes
- **"install the maintainer's version"** — drops AudioLab's entry; the APT hook adds
  it back on the next dpkg run, or run `packaging/reinject.sh` manually

After any Jellyfin upgrade, run `verify.sh` and hard-refresh the browser.

## Uninstall

```sh
sudo sh packaging/uninstall.sh
```

This removes the APT hook first (otherwise the verification step would trigger it and
re-install everything), strips the script tag, removes the plugin entry, restores
`config.json` to its original bytes, deletes the asset directory, and then proves the
result:

```
dpkg --verify jellyfin-web    # silent == identical to the package
```

**One thing a server-side uninstall cannot undo.** AudioLab sets Jellyfin's own audio
normalization to "Off" in each browser's local storage, because it takes that job
over. That setting lives in the browser, not the server. Before uninstalling, each
user should either press **Restore Jellyfin default** in the AudioLab panel, or set
Settings → Playback → Audio normalization back themselves.

## Rollback table

| Situation | Fix |
|---|---|
| Panel does not appear | Hard-refresh. Then `verify.sh`. Then check the browser console for `[AudioLab]` |
| Jellyfin looks unstyled | Not AudioLab — it never freezes or copies `index.html`. Reinstall `jellyfin-web` |
| Everything broken, want out now | `sudo apt install --reinstall jellyfin-web` then `sudo rm -rf /usr/share/jellyfin/web/audiolab /etc/apt/apt.conf.d/99-audiolab-reinject` |
| Want the pristine `index.html` | Do **not** restore the backup in `/var/backups/audiolab` — it references content-hashed CSS that a later upgrade deleted. Use `apt install --reinstall jellyfin-web` |
| EQ button greyed out | Working as designed: the audio is not going through this browser. Hover for the reason |
| No sound after enabling | Reload the page. Report it — the watchdog should have caught this and offered recovery |

## What a broken install can and cannot do

`loadPlugins()` in jellyfin-web is wrapped in a try/catch that logs
`"failed loading plugins"`. A throwing AudioLab therefore **cannot** white-screen the
app: Jellyfin renders, `htmlaudioplayer` still plays, and the other plugins still
register. That containment is asserted in the packaging tests.

The worst realistic failure is that AudioLab is silently absent, which `verify.sh`
and the browser console will both tell you.

---

# Installing as a Jellyfin plugin (recommended)

**Dashboard → Plugins → Repositories → +**, then add:

```
https://raw.githubusercontent.com/souonata/jellyfin-audiolab/main/manifest.json
```

Install **AudioLab** from the catalogue, restart Jellyfin, and hard-refresh the browser.

## Why this beats the shell installer

The plugin never writes to `jellyfin-web`. It adds its `<script>` tag to `index.html`
**as the response is written**, through ASP.NET middleware. Consequences that matter:

| | shell installer | plugin |
|---|---|---|
| `apt upgrade jellyfin-web` | wipes the patch (`index.html` is not a conffile) — an APT hook re-applies it | nothing to wipe |
| Docker / read-only web root | needs the web folder writable | works untouched |
| Uninstall | restores files and verifies with `dpkg --verify` | remove the plugin; the disk was never modified |
| Container image update | patch lost until reinjection | unaffected |

Verified on staging: with the plugin loaded, `grep -c audiolab /usr/share/jellyfin/web/index.html`
returns **0** and `dpkg --verify jellyfin-web` is silent, while the served HTML carries
the tag and the full end-to-end suite passes (20/20).

## Userscript — for a server you do not administer

Install `audiolab.user.js` from the release page in Tampermonkey or Violentmonkey. Same
bundle, same tests; it just runs from the browser instead of being served by Jellyfin.
This is the only option when you cannot install plugins on the server.

## HTTPS is not optional for the limiter

`AudioWorklet` exists only in a secure context. Over plain `http://` on a LAN address the
equalizer works, but the peak limiter does not load — and because headroom then has to
fall back to the conservative peak-safe rule, **presets sound audibly quieter**
(measured: −2.6 LU versus −0.04 LU for the Rock preset). Use an HTTPS address.
