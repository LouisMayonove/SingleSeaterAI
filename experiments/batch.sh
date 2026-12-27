#!/bin/sh
# Runs experiments/career.mjs for every line of JSON on stdin (one run per line, one core each), at most $1 (16, one per CPU thread) at once, at low priority.
cd "$(dirname "$0")/.." && tr '\n' '\0' | xargs -0 -P "${1:-16}" -n 1 nice -n 10 node experiments/career.mjs
