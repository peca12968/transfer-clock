import json
import subprocess
import sys
import unittest

from router import Call, Timetable, plan, read_calls, seconds, timetable
from test_connections import ACCESS, CLOSURE, EXAMPLES, LINK, PLATFORMS, ROOT


def replan_demo():
    cases = []
    for scenario, at, rules in (
        ("catch", "24:03:00", LINK),
        ("missed", "24:03:01", LINK),
        ("last_gone", "24:07:01", LINK),
        ("closed", "24:03:00", CLOSURE),
    ):
        result = subprocess.run(
            [sys.executable, ROOT / "router.py", PLATFORMS, "Market", "Depot", at,
             "--after-alighting", "--transfer-rules", rules],
            check=True, capture_output=True, text=True, timeout=30,
        )
        cases.append({"scenario": scenario, "origin": "Market", "destination": "Depot",
                      "start": at, **json.loads(result.stdout)})
    return cases


class ReplanningTests(unittest.TestCase):
    def test_demo_replays_the_actual_cli_and_handles_exact_transfer_boundaries(self):
        saved = json.loads((EXAMPLES / "replan-demo.json").read_text(encoding="utf-8"))
        self.assertEqual(replan_demo(), saved)
        catch, missed, last_gone, closed = saved
        first, = catch["journeys"]
        next_trip, = missed["journeys"]
        self.assertEqual((first["arrival"], next_trip["arrival"]), ("24:12:00", "24:23:00"))
        self.assertEqual(first["initial_connection"]["slack_seconds"], 0)
        self.assertEqual(next_trip["initial_connection"], {
            "from_stop": "Market", "to_stop": "MarketEast", "arrival": "24:03:01",
            "ready": "24:05:01", "departure": "24:09:00", "minimum_seconds": 120, "slack_seconds": 239,
        })
        self.assertEqual(last_gone["journeys"], [])
        self.assertEqual(closed["journeys"], [])

    def test_initial_leg_preserves_accessibility_buffer_and_service_changes(self):
        calls = read_calls(PLATFORMS)
        args = "Market", "Depot", seconds("24:03:00"), 120, 1
        current = timetable(calls, transfer_rules=LINK)
        buffered, = plan(current, *args, after_alighting=True, transfer_buffer=1)
        self.assertEqual(buffered["legs"][0]["trip"], "shuttle")
        self.assertEqual(buffered["initial_connection"]["buffer_seconds"], 1)
        accessible = timetable(calls, transfer_rules=LINK, step_free=ACCESS)
        only, = plan(accessible, *args, after_alighting=True)
        self.assertEqual(only["legs"][0]["trip"], "shuttle")
        self.assertEqual(plan(timetable(calls, transfer_rules=CLOSURE, step_free=ACCESS), *args,
                              after_alighting=True), [])
        updated = timetable(calls, EXAMPLES / "night-disruption.json", LINK)
        recovered, = plan(updated, "Market", "Depot", seconds("24:06:00"), 120, 1, after_alighting=True)
        self.assertEqual(recovered["arrival"], "24:15:00")
        self.assertEqual(recovered["initial_connection"]["slack_seconds"], 0)

    def test_initial_change_and_later_connections_share_the_transfer_budget(self):
        trips = {
            "early": [Call("A1", 3, 3, 1, True, False), Call("B0", 8, 8, 2, False, True)],
            "last": [Call("B1", 10, 10, 1, True, False), Call("D", 18, 18, 2, False, True)],
        }
        table = Timetable(trips, frozenset({"A0", "A1", "B0", "B1", "D"}),
                          {("A0", "A1"): 3, ("B0", "B1"): 2})
        for budget in (0, 1):
            self.assertEqual(plan(table, "A0", "D", 0, 0, budget, after_alighting=True), [])
        route, = plan(table, "A0", "D", 0, 0, 2, after_alighting=True)
        self.assertEqual(route["transfers"], 2)
        self.assertEqual(route["initial_connection"]["ready"], "00:00:03")
        self.assertEqual(route["connections"][0]["ready"], "00:00:10")
        self.assertEqual(plan(table, "A1", "D", 0, 0, 1)[0]["transfers"], 1)
        self.assertEqual(plan(table, "D", "D", 0, 0, 0, after_alighting=True),
                         [{"arrival": "00:00:00", "transfers": 0, "legs": [], "connections": []}])
        with self.assertRaisesRegex(ValueError, "forward search"):
            plan(table, "A0", "D", 0, 0, 2, arrive_by=True, after_alighting=True)
