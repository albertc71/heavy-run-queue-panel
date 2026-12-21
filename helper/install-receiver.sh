#!/usr/bin/env bash
# Lets this Linux computer receive other computers' heavy-run queues. Run it as yourself: it needs no administrator.
#   install-receiver.sh                         install or update
#   install-receiver.sh add <computer> '<key>'  allow one computer
#   install-receiver.sh remove <computer>       stop allowing it
#   install-receiver.sh check [computer]        say what is missing
#   install-receiver.sh uninstall               remove everything
set -euo pipefail
stop() { printf '%s\n' "$1" >&2; exit 1; }

[ "$(uname -s)" = Linux ] || stop "Only a Linux home computer can receive queues for now."
[ "$(id -u)" -ne 0 ] || stop "Run this as yourself, without sudo."
command -v node >/dev/null || stop "Node 24 or later is missing. Install it, then run this again."
# An older Node cannot load the rest of the helper, so this comes first.
[ "$(node -p 'parseInt(process.versions.node, 10) >= 24')" = true ] || stop "This needs Node 24 or later. Yours is $(node --version)."
exec node "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/receiver-setup.mjs" "$@"
