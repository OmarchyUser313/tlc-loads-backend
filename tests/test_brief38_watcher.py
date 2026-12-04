#!/usr/bin/env python3
"""TLC Ops earlier revision — OFFLINE watcher checks (cursor, once-only unmatched, preview guard).

Run with WATCHER_PATH pointing at a watcher file. Against earlier revision these FAIL
(functions do not exist); against earlier revision they PASS. No network, no real secret.
"""
import importlib.util
import os
import subprocess
import sys
import tempfile
import unittest

PATH = os.environ.get("WATCHER_PATH", os.path.expanduser(
    "usdc_watcher.py"))
spec = importlib.util.spec_from_file_location("w38", PATH)
W = importlib.util.module_from_spec(spec)
spec.loader.exec_module(W)


def log(tx, idx, block, amount):
    return {"txHash": tx, "logIndex": idx, "blockNumber": block, "amountUnits": str(amount)}


class WatcherBrief38(unittest.TestCase):
    def test_01_cursor_save_load_roundtrip_and_atomic(self):
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "cursor.json")
            c = {"lastBlock": 12345, "seen": {"0xabc:3": 12340, "0xdef:1": 12344}}
            W.save_cursor(p, c)
            self.assertEqual(W.load_cursor(p), c)
            self.assertFalse(os.path.exists(p + ".tmp"))  # no temp file left behind

    def test_02_missing_or_corrupt_cursor_is_fresh(self):
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "cursor.json")
            self.assertEqual(W.load_cursor(p), {"lastBlock": 0, "seen": {}})
            with open(p, "w") as fh:
                fh.write("not-json")
            self.assertEqual(W.load_cursor(p), {"lastBlock": 0, "seen": {}})

    def test_03_unmatched_selection_and_once_only(self):
        quotes = [{"amountUnits": "500", "startBlock": 100}]
        logs = [
            log("0x" + "a" * 64, 1, 150, 111),   # unmatched
            log("0x" + "b" * 64, 2, 151, 500),   # matches the open quote
            log("0x" + "c" * 64, 3, 152, 222),   # unmatched
        ]
        cursor = W.load_cursor("/nonexistent")
        out, seen = W.select_unmatched(logs, quotes, cursor)
        self.assertEqual(len(out), 2)
        self.assertEqual([x["txHash"] for x in out], ["0x" + "a" * 64, "0x" + "c" * 64])
        self.assertIn(W.transfer_key(logs[1]), seen)   # matched one remembered too
        # A restart with the saved cursor reports nothing twice.
        cursor2 = {"lastBlock": 160, "seen": seen}
        out2, _ = W.select_unmatched(logs, quotes, cursor2)
        self.assertEqual(out2, [])

    def test_04_prune_seen_keeps_recent_blocks(self):
        seen = {"a": 100, "b": 150, "c": 200}
        self.assertEqual(W.prune_seen(seen, 200, 60), {"b": 150, "c": 200})

    def test_05_refuses_non_preview_site_without_network(self):
        with tempfile.TemporaryDirectory() as d:
            logfile = os.path.join(d, "watcher.log")
            env = dict(os.environ)
            env.update({"USDC_WATCHER_SITE": "https://example.com",
                        "USDC_WATCHER_SECRET": "dummy-not-a-real-secret",
                        "USDC_WATCHER_LOG": logfile})
            r = subprocess.run([sys.executable, PATH, "--once"], env=env,
                               capture_output=True, text=True, timeout=20)
            self.assertEqual(r.returncode, 2)
            self.assertIn("refuses non-preview site", open(logfile).read())


if __name__ == "__main__":
    unittest.main(verbosity=2)
