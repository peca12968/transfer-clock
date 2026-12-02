"""Adapter between the browser worker and the original Transfer Clock planner."""
import csv
import json
from pathlib import Path
from tempfile import TemporaryDirectory

from router import plan, read_calls, seconds, timetable

_tables = None


def apply_inputs(request):
    global _tables
    files = json.loads(request)
    with TemporaryDirectory() as folder:
        root = Path(folder)
        paths = {}
        for name in ("schedule", "updates", "transfers", "step_free"):
            if files.get(name) is not None:
                paths[name] = root / name
                paths[name].write_text(files[name], encoding="utf-8", newline="")
        try:
            trips = read_calls(paths["schedule"])
            if not trips:
                raise ValueError("The timetable has no scheduled calls.")
            rules = {"transfer_rules": paths.get("transfers"), "step_free": paths.get("step_free")}
            updates = paths.get("updates")
            active = timetable(trips, updates, **rules)
            original = timetable(trips, **rules) if updates is not None else None
        except (ValueError, csv.Error) as error:
            return json.dumps({"error": str(error)})
    _tables = active, original
    return json.dumps({"stops": sorted(active.stops), "trips": len(active.trips)})


def find_plan(request):
    params = json.loads(request)
    active, original = _tables
    arrive = params["mode"] == "arrive"
    try:
        start = seconds(params["time"])

        def search(table):
            return plan(
                table, params["origin"], params["destination"], start, params["minimum"], params["limit"],
                arrive_by=arrive, after_alighting=params["mode"] == "replan", transfer_buffer=params["buffer"],
            )

        journeys = search(active)
        result = {"journeys": journeys}
        if params.get("compare_updates") and original is not None:
            before = search(original)
            field = "departure" if arrive else "arrival"

            def best_index(routes):
                choose = max if arrive else min
                return choose(range(len(routes)), key=lambda index: seconds(routes[index][field]), default=None)

            first, second = best_index(before), best_index(journeys)
            difference = (seconds(journeys[second][field]) - seconds(before[first][field])
                          if first is not None and second is not None else None)
            result["comparison"] = {
                "objective": "latest_departure" if arrive else "earliest_arrival",
                "original_journeys": before,
                "original_best_index": first,
                "updated_best_index": second,
                "time_delta_seconds": difference,
            }
    except ValueError as error:
        return json.dumps({"error": str(error)})
    return json.dumps(result)
