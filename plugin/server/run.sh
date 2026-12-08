#!/bin/sh
# Runs a Pelota script with Node, wherever Node lives. Claude Code may start plugins without
# the person's shell setup (nvm, Homebrew), so look in the usual places.
find_node() {
  command -v node 2>/dev/null && return
  if [ -s "$HOME/.nvm/alias/default" ]; then
    v=$(cat "$HOME/.nvm/alias/default")
    for d in "$HOME/.nvm/versions/node/v${v#v}"*/bin/node; do [ -x "$d" ] && echo "$d" && return; done
  fi
  for d in $(ls -d "$HOME"/.nvm/versions/node/*/bin/node 2>/dev/null | sort -V -r) \
    /opt/homebrew/bin/node /usr/local/bin/node "$HOME/.volta/bin/node" "$HOME/.local/share/fnm/aliases/default/bin/node"; do
    [ -x "$d" ] && echo "$d" && return
  done
}
NODE=$(find_node)
if [ -z "$NODE" ]; then
  echo "Pelota needs Node.js 22 or later (https://nodejs.org)." >&2
  exit 1
fi
exec "$NODE" "$@"
