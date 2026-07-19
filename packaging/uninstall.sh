#!/bin/sh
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
