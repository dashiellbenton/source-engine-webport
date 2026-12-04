#!/bin/sh
# Runs a command with its RAM held to 10 GB. Past that the kernel throttles it and moves pages to swap instead of killing it.
# Without a systemd user session (CI), it runs the command as is.
[ -S "${XDG_RUNTIME_DIR:-/nonexistent}/bus" ] && command -v systemd-run > /dev/null && exec systemd-run --user --scope --quiet --collect -p MemoryHigh=10G -- "$@"
exec "$@"
