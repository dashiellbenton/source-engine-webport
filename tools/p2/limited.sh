#!/bin/sh
# Runs a command with its RAM held to 10 GB. Past that the kernel throttles it and moves pages to swap instead of killing it.
exec systemd-run --user --scope --quiet --collect -p MemoryHigh=10G -- "$@"
