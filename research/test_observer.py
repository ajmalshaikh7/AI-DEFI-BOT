"""Offline tests for the fixed-duration V3 paper observer."""

import sqlite3
import unittest

if __package__:
    from . import observer
else:
    import observer


START = 1_798_012_800_000
HOUR = 3_600_000
END = START + 48 * HOUR
FIRST = "0x" + "11" * 20
SECOND = "0x" + "22" * 20
THIRD = "0x" + "33" * 20
OLD_SCAN = "old-scan"
NEW_SCAN = "new-scan"


def row(strategy, *, estimate=0.045, net=0.03, error=None, rotation=False,
        reverse=False, size=1.0, block=103871850):
    """Produce a comparison row including unrelated cumulative counters."""
    if strategy == "A":
        size = 10.0
        pools = [FIRST, SECOND, THIRD]
        symbols = ["USDC", "WAVAX", "JOE", "USDC"]
        venues = ["Pangolin", "LFJ", "LFJ"]
    else:
        pools = [FIRST, SECOND]
        symbols = ["USDC", "WAVAX", "USDC"]
        venues = ["Pangolin", "Uniswap V3" if strategy == "C" else "LFJ"]
    if reverse:
        pools.reverse()
        venues.reverse()
        symbols.reverse()
    if rotation:
        pools = pools[1:] + pools[:1]
        venues = venues[1:] + venues[:1]
        symbols = symbols[1:] + symbols[1:2]
    trial = {
        "input": size if symbols[0] == "USDC" else size / 5.7,
        "usd": size, "gas": 0.018, "net": estimate, "chain": "Avalanche",
        "path": " → ".join(symbols), "pools": pools, "dex": " → ".join(venues),
    }
    data = {
        "id": strategy, "paths": 12, "quotes": 12 if strategy == "A" else 240,
        "positive": int(estimate > 0), "ready": 10, "skips": {"Stale leg": 2},
        "trial": trial, "best": dict(trial), "calls": 31, "checked": 29,
        "positiveChecks": 6, "verified": 3, "blocked": {"Timeout": 2},
    }
    if error:
        data["error"] = error
    else:
        data["result"] = {
            "block": block, "hash": f"0x{block:064x}", "gross": net + 0.019,
            "gas": 0.019, "net": net,
        }
        if net > 0:
            data["last"] = {**trial, **data["result"]}
    return data


def snapshot(updated, *trials, since=START - HOUR // 2, scan=OLD_SCAN):
    rows = {r["id"]: r for r in trials}
    for strategy in "ABC":
        rows.setdefault(strategy, {
            "id": strategy, "paths": 0, "quotes": 0, "positive": 0,
            "ready": 0, "skips": {}, "calls": 0, "checked": 0,
            "positiveChecks": 0, "verified": 0, "blocked": {},
        })
    return {
        "scanId": scan, "updated": updated, "phase": "Scanning", "running": True,
        "config": {"maxSwaps": 5, "feeBps": 30, "gasPerSwap": 120000, "interval": 8},
        "seen": 530, "discovered": 720,
        "comparison": {"since": since, "rows": [rows[s] for s in "ABC"]},
    }


class PaperObserverTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        observer.init(self.db, START)

    def counts(self, strategy, **expected):
        stats = observer.summary(self.db, END)["strategies"][strategy]
        for key in ("attempts", "completed", "positive", "unique", "floor",
                    "errors", "controls"):
            with self.subTest(strategy=strategy, metric=key):
                self.assertEqual(stats[key], expected.get(key, 0))

    def test_half_open_window_and_repeated_poll(self):
        first = snapshot(START, row("A"))
        self.assertFalse(observer.ingest(self.db, snapshot(START - 1, row("A"))))
        self.assertTrue(observer.ingest(self.db, first))
        self.assertFalse(observer.ingest(self.db, first))
        self.assertTrue(observer.ingest(self.db, snapshot(END - 1, since=END - HOUR)))
        for timestamp in (END, END + 1):
            self.assertFalse(observer.ingest(self.db, snapshot(timestamp, row("A"), since=END)))
        self.assertEqual(observer.summary(self.db, END)["scans"], 2)
        self.counts("A", attempts=1, completed=1, positive=1, unique=1, floor=1)
        self.counts("B")
        self.counts("C")

    def test_result_thresholds_controls_and_failed_attempt(self):
        sample = snapshot(
            START + 8_000, row("A", estimate=0.04, net=-0.01),
            row("B", estimate=0, net=0.02), row("C", error="Timeout"),
        )
        # A stale positive from the hourly summary is not this attempt's result.
        sample["comparison"]["rows"][2]["last"] = row("C")["last"]
        self.assertTrue(observer.ingest(self.db, sample))
        self.assertTrue(observer.ingest(self.db, snapshot(
            START + 16_000, row("A", estimate=-0.01, net=0),
            row("B", size=2, net=0.019999, block=103871855),
        )))
        self.counts("A", attempts=2, completed=2, controls=1)
        self.counts("B", attempts=2, completed=2, positive=2, unique=1, floor=1, controls=1)
        self.counts("C", attempts=1, errors=1)

    def test_directed_cycles_survive_rotation_hour_rollover_and_restart(self):
        since = START + HOUR // 2
        restarted = since + 16_000
        first = snapshot(START + 8_000, row("C"))
        rotated = snapshot(since + 8_000, row("C", rotation=True, size=3,
                           block=103873700), since=since)
        reverse = snapshot(restarted + 8_000, row("C", reverse=True, block=103873720),
                           since=restarted, scan=NEW_SCAN)
        for state in (rotated, reverse):
            state["comparison"]["rows"][2].update(
                calls=1, checked=1, verified=1, positiveChecks=1, blocked={})
        for state in (first, rotated, reverse):
            self.assertTrue(observer.ingest(self.db, state))
            self.assertFalse(observer.ingest(self.db, state))
        self.assertEqual(observer.summary(self.db, END)["scans"], 3)
        self.counts("C", attempts=3, completed=3, positive=3, unique=2, floor=3)

    def test_exact_floor_survives_restart_and_never_stops(self):
        from unittest.mock import patch
        observer.ingest(self.db, snapshot(START, row('B', net=.02)))
        observer.init(self.db, END)
        self.assertEqual(observer.summary(self.db, END-1)['status'], 'RUNNING')
        with patch.object(observer, 'api') as api:
            report = observer.finish(self.db, END, True)
            self.assertEqual(report['status'], 'GO')
            self.assertEqual(report['qualifying_strategies'], ['B'])
            self.assertEqual(report['end'], observer.utc(END))
            api.assert_not_called()

    def test_no_go_stops_once_and_only_after_deadline(self):
        from unittest.mock import patch, call
        observer.ingest(self.db, snapshot(START, row('C', net=.0199999)))
        with patch.object(observer, 'api', side_effect=[
                {'tradingEnabled':False,'running':True}, {},
                {'tradingEnabled':False,'running':False}]) as api:
            with self.assertRaises(ValueError):
                observer.finish(self.db, END-1, True)
            self.assertFalse(observer.finish(self.db, END, False)['stop_confirmed'])
            api.assert_not_called()
            report = observer.finish(self.db, END, True)
            self.assertEqual(report['status'], 'NO-GO')
            self.assertTrue(report['stop_confirmed'])
            observer.finish(self.db, END+100, True)
            self.assertEqual(api.call_args_list,[call('/run'),call('/api/stop'),call('/run')])

    def test_bad_result_cannot_win_and_no_stop_without_paper_gate(self):
        from unittest.mock import patch
        state = snapshot(START, row('A',net=.08))
        state['comparison']['rows'][0]['result']['gross'] = -.01
        observer.ingest(self.db, state)
        self.assertEqual(observer.summary(self.db, END)['status'], 'NO-GO')
        with patch.object(observer, 'api', return_value={'tradingEnabled':True}) as api:
            with self.assertRaises(RuntimeError):
                observer.finish(self.db, END, True)
            api.assert_called_once_with('/run')

if __name__ == "__main__":
    unittest.main()
