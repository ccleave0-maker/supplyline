#!/bin/sh
# Rebuild every mountain. Needs SEND_CACHE (download cache folder) and a Python with bpy: PYTHON=/path/to/python
cd "$(dirname "$0")" && printf '%s\n' ${@:-deervalley niseko courchevel valthorens kitzbuehel whistler zermatt verbier jackson chamonix} | OMP_NUM_THREADS=2 xargs -P "${JOBS:-3}" -I{} sh -c '${PYTHON:-python3} build_mountain.py {} 2>&1 | grep -E "corridor|Error|line "'
