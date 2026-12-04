#!/bin/sh
# Starts the local test server, then open http://localhost:8766/ in a browser. Ctrl+C stops it.
cd "$(dirname "$0")/webtest" || exit 1
exec node serve.js
