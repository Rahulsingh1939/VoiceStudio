#!/usr/bin/env bash
# Print the interesting part of a log as a GitHub error annotation, so a failure
# can be read from the checks API without downloading the raw job log.
# usage: surface.sh <title> <logfile>
set -u
title="$1"
file="$2"
[ -f "$file" ] || exit 0
excerpt=$(grep -E -B1 -A12 '^(error|warning: unused|warning: `|thread .* panicked|---- .* ----$)|panicked at|FAILED|failures:' "$file" | head -c 7000)
[ -n "$excerpt" ] || excerpt=$(tail -n 40 "$file" | head -c 7000)
excerpt=${excerpt//'%'/'%25'}
excerpt=${excerpt//$'\r'/}
excerpt=${excerpt//$'\n'/'%0A'}
echo "::error title=${title}::${excerpt}"
