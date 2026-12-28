#!/usr/bin/env python3
"""Print a compact summary of a vitest JSON report: totals and every failing test."""
import json
import os
import sys

path = sys.argv[1]
try:
    data = json.load(open(path))
except Exception as error:  # noqa: BLE001
    print(f"  NO-REPORT {path}: {str(error)[:160]}")
    sys.exit(0)
root = os.getcwd()
fails = []
for file in data.get("testResults", []):
    rel = os.path.relpath(file.get("name", ""), root)
    bad = [a for a in file.get("assertionResults", []) if a.get("status") == "failed"]
    for a in bad:
        fails.append(f"{rel} > {a.get('fullName', '')}"[:260])
    if file.get("status") == "failed" and not bad:
        msg = str(file.get("message", "")).splitlines()
        fails.append(f"{rel} > (file failed) {msg[0][:180] if msg else ''}")
print(f"  TOTAL tests={data.get('numTotalTests')} passed={data.get('numPassedTests')} "
      f"failed={data.get('numFailedTests')} files={len(data.get('testResults', []))} "
      f"failing-entries={len(fails)}")
for line in sorted(fails)[:150]:
    print(f"  FAIL {line}")
if len(fails) > 150:
    print(f"  (+{len(fails) - 150} more)")
