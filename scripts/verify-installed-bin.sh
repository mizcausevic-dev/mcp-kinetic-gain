#!/usr/bin/env bash
# Install the packed tarball the way a user does and run the linked command.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && { pwd -W 2>/dev/null || pwd; })"
want="mcp-kinetic-gain v$(node -p "require('$root/package.json').version")"
tmp="$(mktemp -d)"
tgz="$(cd "$root" && npm pack --silent --ignore-scripts --pack-destination "$tmp" | tail -n 1)"
cd "$tmp"
npm init -y >/dev/null
npm install --silent --ignore-scripts --no-audit --no-fund "./$tgz"
bin=node_modules/.bin/mcp-kinetic-gain
got="$("$bin" --version)"
[ "$got" = "$want" ] || { echo "installed command printed '$got', expected '$want'"; exit 1; }
for path in node_modules/mcp-kinetic-gain node_modules/mcp-kinetic-gain/dist/server; do
  [ "$(node "$path" --version)" = "$want" ] || { echo "node $path did not start"; exit 1; }
done
if "$bin" validate missing.json >/dev/null 2>&1; then echo "validate passed a missing file"; exit 1; fi
init='{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"bin-check","version":"1"}}}'
reply="$( (printf '%s\n' "$init"; sleep 3) | "$bin" 2>/dev/null)"
case "$reply" in *'"serverInfo"'*) ;; *) echo "installed command did not answer initialize"; exit 1;; esac
echo "installed command works: $got"
