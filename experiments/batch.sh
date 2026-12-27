#!/bin/sh
# Runs experiments/career.mjs for every line of JSON on stdin (one run per line, one core each), at most $1 (8) at once.
cd "$(dirname "$0")/.." && tr '\n' '\0' | xargs -0 -P "${1:-8}" -n 1 node experiments/career.mjs
