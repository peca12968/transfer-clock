"""Adapter between the browser worker and the original Transfer Clock planner."""
import csv
import json
from pathlib import Path
from tempfile import TemporaryDirectory

from router import plan, read_calls, seconds, timetable

_table = None


def apply_inputs(request):
    global _table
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
            table = timetable(trips, paths.get("updates"), paths.get("transfers"), step_free=paths.get("step_free"))
        except (ValueError, csv.Error) as error:
            return json.dumps({"error": str(error)})
    _table = table
    return json.dumps({"stops": sorted(table.stops), "trips": len(table.trips)})


def find_plan(request):
    params = json.loads(request)
    try:
        journeys = plan(
            _table, params["origin"], params["destination"], seconds(params["time"]),
            params["minimum"], params["limit"], arrive_by=params["mode"] == "arrive",
            after_alighting=params["mode"] == "replan", transfer_buffer=params["buffer"],
        )
    except ValueError as error:
        return json.dumps({"error": str(error)})
    return json.dumps({"journeys": journeys})