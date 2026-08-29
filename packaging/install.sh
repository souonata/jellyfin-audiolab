#!/bin/sh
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
