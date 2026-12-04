#!/usr/bin/env python3
"""foss_gate.py - refuse to publish if the staged tree leaks IDs, secrets, or PII.

This is the offline gate, with RFC-2606 example contacts and
the public Base USDC contract allow-listed. Values are never printed.
"""
import fnmatch
import os
import re
import subprocess
import sys

ROOT = sys.argv[1] if len(sys.argv) > 1 else "."
SKIP = {".git", "node_modules", ".wrangler", "venv", "__pycache__"}
TEXT = {".js", ".mjs", ".cjs", ".json", ".toml", ".sql", ".md", ".txt", ".py",
        ".html", ".css", ".webmanifest", ".yml", ".yaml", ".sh", ""}

FORBIDDEN_PATHS = [".env", ".dev.vars", ".wrangler", "node_modules", "wrangler.toml",
                   ".git", "*.sqlite", "*.db", "SHA256SUMS.txt",
                   "tlc-ops-brief50-tests.txt"]
RULES = [
    ("private-key", r"-----BEGIN [A-Z ]*PRIVATE KEY-----"),
    ("cf-account-id", r"\b[0-9a-f]{32}\b"),
    ("d1-or-kv-uuid", r"\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b"),
    ("macaroon-literal", r"[A-Za-z0-9+/]{80,}={0,2}"),
    ("bearer-literal", r"Bearer\s+[A-Za-z0-9._-]{20,}"),
    ("real-origin", r"tlcloads\.com|trackwelllogistics\.com|pages\.dev|calocapital\.io|workers\.dev"),
    ("live-pay-link", r"paypal\.com/(?:checkout|pay)|checkout\.stripe\.com|buy\.stripe\.com"),
    ("btc-address", r"\b(?:bc1[a-z0-9]{25,62}|[13][a-km-zA-HJ-NP-Z1-9]{25,34})\b"),
    ("evm-address", r"\b0x[0-9a-fA-F]{40}\b"),
    ("email", r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}"),
    ("us-phone", r"\(\d{3}\)\s?\d{3}-\d{4}"),
    ("person-name", r"\b(?:Nicholas|Henry|Sentry|Burnie|MACK|Sage|Builder|Warden|Flash|Pathfinder|Vanguard|Loader|Closer|Ranger|Scout|Miley)\b"),
    ("internal-host", r"\b(?:work0|xps1|muse-1|tlcloads-preview|tlcloads-prod)\b"),
    ("home-path", r"/home/|~/"),
    ("mempool", r"mempool\.space"),
    ("trackwellent", r"trackwellent\.com"),
    ("tailnet-cidr", r"100\.110\.\d+\.\d+"),
]
ALLOW = [
    "example.com", "example.test", "example.org", "example.net",
    "factor.example", "pay.example.test",
    "(555)", "555-01",
    "1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2",
    "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4",
    "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    "0x1111111111111111111111111111111111111111",
    "0x000000000000000000000000000000000000dead",
    "challenges.cloudflare.com",
]

def allowed(val):
    return any(a.lower() in val.lower() for a in ALLOW)

fail = 0
for pat in FORBIDDEN_PATHS:
    for dp, dn, fn in os.walk(ROOT):
        dn[:] = [d for d in dn if d not in SKIP]
        for name in list(dn) + fn:
            if fnmatch.fnmatch(name, pat):
                print(f"FORBIDDEN-PATH {os.path.relpath(os.path.join(dp, name), ROOT)}")
                fail += 1

for dp, dn, fn in os.walk(ROOT):
    dn[:] = [d for d in dn if d not in SKIP]
    for name in fn:
        if os.path.splitext(name)[1].lower() not in TEXT:
            continue
        rel = os.path.relpath(os.path.join(dp, name), ROOT)
        if rel == "scripts/foss_gate.py":
            continue
        try:
            lines = open(os.path.join(dp, name), encoding="utf-8", errors="replace").read().splitlines()
        except OSError:
            continue
        for i, line in enumerate(lines, 1):
            for cat, rx in RULES:
                for m in re.finditer(rx, line, re.IGNORECASE):
                    if allowed(m.group(0)):
                        continue
                    if cat == "person-name" and m.group(0).lower() == "loader" and "spec.loader" in line.lower():
                        continue
                    print(f"{cat.upper()} {rel}:{i} [redacted len={len(m.group(0))}]")
                    fail += 1

# Scan every reachable commit object, not just the worktree. This catches a value
# scrubbed from the current tree but still present in history.
try:
    revs = subprocess.run(["git", "-C", ROOT, "rev-list", "--all"], check=True,
                          text=True, capture_output=True).stdout.split()
except Exception:
    revs = []
if revs:
    for cat, rx in RULES:
        # POSIX ERE has no non-capturing groups.
        git_rx = rx.replace("(?:", "(")
        cmd = ["git", "-C", ROOT, "grep", "-I", "-n", "-i", "-E", "-e", git_rx,
               *revs, "--", ".", ":(exclude)scripts/foss_gate.py"]
        r = subprocess.run(cmd, text=True, capture_output=True)
        if r.returncode == 0 and r.stdout.strip():
            n = 0
            for ln in r.stdout.splitlines():
                if not ln.strip():
                    continue
                bad = False
                for m in re.finditer(git_rx, ln, re.IGNORECASE):
                    if allowed(m.group(0)):
                        continue
                    if cat == "person-name" and m.group(0).lower() == "loader" and "spec.loader" in ln.lower():
                        continue
                    bad = True
                    break
                if bad:
                    n += 1
            if not n:
                continue
            print(f"GIT-HISTORY {cat.upper()} commits={len(revs)} hits={n} [contents redacted]")
            fail += n
        elif r.returncode not in (0, 1):
            print(f"GIT-HISTORY-SCAN-ERROR {cat.upper()} rc={r.returncode}")
            fail += 1

if fail:
    print(f"\nFAIL: {fail} finding(s). Do not publish.")
    sys.exit(1)
print("PASS: no forbidden path, ID, secret, origin, or PII pattern found.")
