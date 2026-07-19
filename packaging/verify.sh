#!/bin/sh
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
