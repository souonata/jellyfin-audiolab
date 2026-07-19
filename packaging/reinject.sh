#!/bin/sh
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
