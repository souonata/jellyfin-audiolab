#!/usr/bin/env python3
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
