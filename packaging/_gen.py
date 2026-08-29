#!/usr/bin/env python3
"""Writes the packaging shell scripts. Content is data here, so nested heredocs
and quoting inside them cannot confuse a shell parser."""
import os, stat

REINJECT = r'''#!/bin/sh
# Ensure AudioLab's two edits exist in jellyfin-web. Idempotent.
#
# install.sh AND the APT post-invoke hook both call THIS script, deliberately. If
# they had separate logic they would drift, and the drift would only surface after
# an upgrade -- exactly when nobody is watching.
#
# NEVER copies, freezes or diverts index.html. It references content-hashed CSS
# filenames that dpkg deletes on upgrade, so a frozen copy would point at
# stylesheets that no longer exist and render the app completely unstyled.
# Always re-patch the fresh upstream file.
set -eu

WEB="${AUDIOLAB_WEB:-/usr/share/jellyfin/web}"
INDEX="$WEB/index.html"
CONFIG="$WEB/config.json"
MARKER='<!--audiolab-->'
LOG="${AUDIOLAB_LOG:-/var/log/audiolab-install.log}"

log() { printf '%s reinject: %s\n' "$(date -Is)" "$*" >> "$LOG" 2>/dev/null || true; }

[ -f "$INDEX" ] || { log "index.html missing at $INDEX"; exit 3; }

VERSION_DIR=$(ls -1 "$WEB/audiolab" 2>/dev/null | grep -E '^[0-9]' | sort -V | tail -1 || true)
[ -n "$VERSION_DIR" ] || { log "no assets under $WEB/audiolab"; exit 4; }
SRC="audiolab/$VERSION_DIR/audiolab-loader.js"

# The tag must point at the NEWEST installed version, not merely exist. Upgrading
# AudioLab writes a new versioned directory; if the existing tag still referenced the
# old one the browser would keep loading the previous release forever -- and because
# module URLs are cached per URL, nothing short of a version change reliably
# invalidates them. So: if a tag exists but names a different version, rewrite it.
if grep -q "$MARKER" "$INDEX" && ! grep -q "audiolab/$VERSION_DIR/audiolab-loader.js" "$INDEX"; then
  tmp=$(mktemp)
  sed 's#<script src="audiolab/[^"]*"></script><!--audiolab-->##g' "$INDEX" > "$tmp"
  cat "$tmp" > "$INDEX"; rm -f "$tmp"
  log "removed stale tag (now installing $VERSION_DIR)"
fi

if grep -q "$MARKER" "$INDEX"; then
  :
else
  # Non-defer, immediately before </body>. A module script would be deferred and
  # would then run after jellyfin-web's own bundles.
  TAG="<script src=\"$SRC\"></script>$MARKER"
  tmp=$(mktemp)
  sed "s#</body>#${TAG}</body>#" "$INDEX" > "$tmp"
  if grep -q "$MARKER" "$tmp"; then
    cat "$tmp" > "$INDEX"; rm -f "$tmp"; log "injected $SRC"
  else
    rm -f "$tmp"; log "FAILED: no </body> in index.html"; exit 5
  fi
fi

# JSON merge, never a blind text append: config.json is jellyfin-web's ONLY dpkg
# conffile, so upstream may legitimately change it.
if [ -f "$CONFIG" ]; then
  python3 "$WEB/audiolab/cfgmerge.py" add "$CONFIG" 2>/dev/null || true
fi
exit 0
'''

CFGMERGE = r'''#!/usr/bin/env python3
"""Add or remove AudioLab's entry in jellyfin-web's config.json plugins[].

Separate from the shell so the JSON is parsed and re-serialised properly. A text
append would corrupt a conffile that upstream is allowed to change.
"""
import json, sys

NAME = 'JellyfinAudioLab'

def main():
    if len(sys.argv) not in (3, 4):
        return 2
    action, path = sys.argv[1], sys.argv[2]
    try:
        with open(path, encoding='utf-8') as f:
            cfg = json.load(f)
    except Exception as e:
        print('cannot read config.json: %s' % e, file=sys.stderr)
        return 3
    plugins = cfg.get('plugins')
    if not isinstance(plugins, list):
        print('plugins[] missing or not a list', file=sys.stderr)
        return 4
    if action == 'add':
        if NAME in plugins:
            return 1                      # already present, nothing written
        plugins.append(NAME)
    elif action == 'remove':
        if NAME not in plugins:
            return 1
        cfg['plugins'] = [p for p in plugins if p != NAME]
    elif action == 'check':
        return 0 if NAME in plugins else 1
    elif action == 'equals':
        # Structural comparison against a pristine copy, ignoring formatting.
        # Used by uninstall to decide whether restoring the backup byte-for-byte is
        # safe, i.e. whether upstream changed anything else since we installed.
        ref = sys.argv[3] if len(sys.argv) > 3 else None
        if not ref:
            return 2
        try:
            with open(ref, encoding='utf-8') as f:
                orig = json.load(f)
        except Exception:
            return 3
        mine = dict(cfg)
        mine['plugins'] = [p for p in plugins if p != NAME]
        return 0 if mine == orig else 1
    else:
        return 2
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(cfg, f, indent=4)
    return 0

sys.exit(main())
'''

VERIFY = r'''#!/bin/sh
# Drift detector. 0 = installed and intact, non-zero = something removed it.
# Wire this to cron or a monitor: an apt upgrade of jellyfin-web will trip it.
set -eu
WEB="${AUDIOLAB_WEB:-/usr/share/jellyfin/web}"
MARKER='<!--audiolab-->'
rc=0

if grep -q "$MARKER" "$WEB/index.html" 2>/dev/null; then
  echo "OK   index.html carries the AudioLab tag"
else
  echo "FAIL index.html has no AudioLab tag (an upgrade probably replaced it)"; rc=1
fi

if python3 "$WEB/audiolab/cfgmerge.py" check "$WEB/config.json" 2>/dev/null; then
  echo "OK   config.json registers the plugin"
else
  echo "FAIL config.json is missing the plugin entry"; rc=1
fi

V=$(ls -1 "$WEB/audiolab" 2>/dev/null | grep -E '^[0-9]' | sort -V | tail -1 || true)
if [ -n "$V" ] && [ -f "$WEB/audiolab/$V/audiolab-loader.js" ] && [ -f "$WEB/audiolab/$V/web-extension/main.js" ]; then
  echo "OK   assets present (version $V)"
else
  echo "FAIL assets missing under $WEB/audiolab"; rc=1
fi

# While installed, dpkg SHOULD report index.html as modified. That is the expected
# state, not a fault -- and its absence means our tag is gone.
if command -v dpkg >/dev/null 2>&1; then
  if dpkg --verify jellyfin-web 2>/dev/null | grep -q 'index.html'; then
    echo "OK   dpkg sees index.html as modified (expected while installed)"
  else
    echo "WARN dpkg reports index.html pristine - the tag may have been removed"
  fi
fi
exit $rc
'''

INSTALL = r'''#!/bin/sh
# Install AudioLab into a jellyfin-web tree. Idempotent; safe to re-run.
set -eu

WEB="${AUDIOLAB_WEB:-/usr/share/jellyfin/web}"
# The version is the CACHE KEY. Every asset lives under audiolab/$VERSION/, so
# shipping a fix without bumping it leaves browsers — and Jellyfin's service worker —
# executing the previous build from cache, past a hard refresh. That happened: a fix
# was deployed, verified on the server, and the user's browser kept running the old
# bootstrap.js. Bump this with every change to shipped JS.
VERSION="${AUDIOLAB_VERSION:-0.1.10}"
SRCDIR=$(cd "$(dirname "$0")/.." && pwd)
DEST="$WEB/audiolab/$VERSION"
BACKUP="/var/backups/audiolab"
LOG="${AUDIOLAB_LOG:-/var/log/audiolab-install.log}"
HOOK="/etc/apt/apt.conf.d/99-audiolab-reinject"

[ "$(id -u)" -eq 0 ] || { echo "must run as root"; exit 1; }
[ -f "$WEB/index.html" ] || { echo "no jellyfin-web at $WEB"; exit 2; }

if command -v dpkg-query >/dev/null 2>&1; then
  JFV=$(dpkg-query -W -f='${Version}' jellyfin-web 2>/dev/null || echo unknown)
  echo "jellyfin-web version: $JFV"
  case "$JFV" in
    10.11.*) ;;
    *) echo "WARNING: built and tested against 10.11.x; DOM anchors may differ." ;;
  esac
fi

mkdir -p "$DEST/dsp" "$DEST/web-extension/integration" "$DEST/web-extension/ui" "$BACKUP"
# A dated copy of the pristine index.html, for forensics only. It is NEVER restored
# wholesale: after an upgrade it would reference deleted content-hashed CSS.
cp -a "$WEB/index.html" "$BACKUP/index.html.$(date +%Y%m%d-%H%M%S)" 2>/dev/null || true
# A pristine copy of the conffile, taken once, before we ever rewrite it.
# config.json IS a dpkg conffile: rewriting it through json.dump reformats the whole
# file, so dpkg would report it modified forever -- and prompt on every future
# upgrade -- even after uninstalling. Keeping the original lets uninstall put the
# exact bytes back.
[ -f "$BACKUP/config.json.orig" ] || cp -a "$WEB/config.json" "$BACKUP/config.json.orig" 2>/dev/null || true

cp "$SRCDIR/packaging/audiolab-loader.js"   "$DEST/"
cp "$SRCDIR"/web-extension/*.js             "$DEST/web-extension/"
cp "$SRCDIR"/dsp/*.js                       "$DEST/dsp/"
cp "$SRCDIR"/web-extension/integration/*.js "$DEST/web-extension/integration/"
cp "$SRCDIR"/web-extension/ui/*.js          "$DEST/web-extension/ui/"
cp "$SRCDIR/packaging/reinject.sh"  "$WEB/audiolab/reinject.sh"
cp "$SRCDIR/packaging/cfgmerge.py"  "$WEB/audiolab/cfgmerge.py"
chmod +x "$WEB/audiolab/reinject.sh"
chmod -R a+rX "$WEB/audiolab"
# Drop superseded version trees. reinject.sh always points the tag at the newest, so
# older ones are dead weight that only makes it harder to tell what is actually running.
for d in "$WEB"/audiolab/*/; do
  name=$(basename "$d")
  case "$name" in
    "$VERSION") ;;
    [0-9]*) rm -rf "$d" && echo "removed superseded $name" ;;
  esac
done
echo "assets installed to $DEST"

AUDIOLAB_WEB="$WEB" AUDIOLAB_LOG="$LOG" "$WEB/audiolab/reinject.sh"

# index.html is NOT a dpkg conffile, so an upgrade replaces it with no prompt and
# no .dpkg-old. Proven on staging: the patch vanished silently. Hence this hook.
printf '%s\n%s\n' \
  '// AudioLab: jellyfin-web index.html is not a conffile; apt replaces it silently.' \
  "DPkg::Post-Invoke { \"[ -x $WEB/audiolab/reinject.sh ] && AUDIOLAB_WEB=$WEB $WEB/audiolab/reinject.sh >/dev/null 2>&1 || true\"; };" \
  > "$HOOK"
echo "APT hook installed at $HOOK"

echo
sh "$SRCDIR/packaging/verify.sh"
echo
echo "Done. Hard-refresh Jellyfin in the browser to pick it up."
'''

UNINSTALL = r'''#!/bin/sh
# Remove AudioLab completely and prove the web tree is pristine again.
set -eu
WEB="${AUDIOLAB_WEB:-/usr/share/jellyfin/web}"
MARKER='<!--audiolab-->'
HOOK="/etc/apt/apt.conf.d/99-audiolab-reinject"
[ "$(id -u)" -eq 0 ] || { echo "must run as root"; exit 1; }

# Remove the hook FIRST: otherwise the dpkg run in the verification step below
# would helpfully re-inject everything we just removed.
rm -f "$HOOK" && echo "removed APT hook"

if grep -q "$MARKER" "$WEB/index.html" 2>/dev/null; then
  tmp=$(mktemp)
  sed 's#<script src="audiolab/[^"]*"></script><!--audiolab-->##g' "$WEB/index.html" > "$tmp"
  cat "$tmp" > "$WEB/index.html"; rm -f "$tmp"
  echo "removed script tag"
fi

if [ -f "$WEB/audiolab/cfgmerge.py" ]; then
  python3 "$WEB/audiolab/cfgmerge.py" remove "$WEB/config.json" && echo "removed plugin entry" || true
fi

# Restore the conffile byte-for-byte, but only if the sole difference was our entry.
# If upstream changed config.json since install, keep the current file rather than
# reverting their change, and say so.
ORIG="/var/backups/audiolab/config.json.orig"
if [ -f "$ORIG" ] && [ -f "$WEB/audiolab/cfgmerge.py" ]; then
  if python3 "$WEB/audiolab/cfgmerge.py" equals "$WEB/config.json" "$ORIG" 2>/dev/null; then
    cp -a "$ORIG" "$WEB/config.json"
    echo "restored config.json to its original bytes"
  else
    echo "NOTE: config.json changed upstream since install; leaving the current file"
  fi
fi

rm -rf "$WEB/audiolab" && echo "removed assets"

echo
echo "dpkg verification (silence means the tree matches the package):"
if dpkg --verify jellyfin-web 2>/dev/null | grep .; then
  echo "^^ files still differ from the package"
  exit 1
else
  echo "clean - jellyfin-web matches the package exactly"
fi

echo
echo "NOTE: AudioLab disabled Jellyfin's own loudness normalization per browser."
echo "      Each user should re-enable it in Settings > Playback, or AudioLab's"
echo "      Restore button before uninstalling. That setting lives in the browser,"
echo "      so a server-side uninstall cannot reach it."
'''

FILES = {
    'reinject.sh': (REINJECT, 0o755),
    'verify.sh': (VERIFY, 0o755),
    'install.sh': (INSTALL, 0o755),
    'uninstall.sh': (UNINSTALL, 0o755),
    'cfgmerge.py': (CFGMERGE, 0o755),
}

here = os.path.dirname(os.path.abspath(__file__))
for name, (content, mode) in FILES.items():
    p = os.path.join(here, name)
    with open(p, 'w', encoding='utf-8', newline='\n') as f:
        f.write(content)
    os.chmod(p, mode)
    print('wrote %s (%d bytes)' % (name, len(content)))
