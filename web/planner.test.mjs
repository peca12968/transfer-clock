import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createPlanner } from "./dist/engine.mjs";

const checkout = fileURLToPath(new URL("../", import.meta.url));
const planner = await createPlanner(path => readFile(path, "utf8"), fileURLToPath(new URL("./dist/runtime/", import.meta.url)));
const modes = { depart: [], arrive: ["--arrive-by"], replan: ["--after-alighting"] };
const files = [
  ["schedule", null], ["updates", "--service-updates"], ["transfers", "--transfer-rules"], ["step_free", "--step-free"],
];

test("WebAssembly uses the same plan and validation as the native CLI", async () => {
  const cases = [
    { schedule: "night.csv", times: ["23:49:00", "24:12:00"] },
    { schedule: "night.csv", updates: "night-disruption.json", times: ["23:49:00", "24:16:00"] },
    { schedule: "platform-night.csv", transfers: "platform-transfer.json", times: ["23:49:00", "24:12:00"] },
    { schedule: "platform-night.csv", transfers: "platform-closure.json", times: ["23:49:00", "24:12:00"] },
    { schedule: "platform-night.csv", step_free: "step-free-profile.json", times: ["23:49:00", "24:23:00"] },
  ];
  for (const example of cases) {
    const options = {};
    const cli = ["router.py", "examples/" + example.schedule];
    const validation = [];
    for (const [field, flag] of files) {
      if (!example[field]) continue;
      options[field] = await readFile(new URL("./dist/examples/" + example[field], import.meta.url), "utf8");
      if (flag) validation.push(flag, "examples/" + example[field]);
    }
    assert.ok(planner.apply(options).trips > 0);
    for (const mode of Object.keys(modes)) {
      for (const buffer of [0, 60]) {
        const origin = mode === "replan" ? "Market" : "Studio";
        const time = mode === "replan" ? "24:03:00" : example.times[Number(mode === "arrive")];
        const expected = execFileSync(process.env.PYTHON || "python", [
          "-B", "-X", "utf8", ...cli, origin, "Depot", time, ...validation, ...modes[mode],
          "--change-seconds", "120", "--transfer-buffer-seconds", String(buffer), "--max-transfers", "2",
        ], { cwd: checkout, encoding: "utf8" });
        assert.deepEqual(planner.plan({ origin, destination: "Depot", time, mode, buffer, minimum: 120, limit: 2 }), JSON.parse(expected));
      }
    }
  }
});

test("a failed import preserves the previous valid timetable", async () => {
  const schedule = await readFile(new URL("./dist/examples/night.csv", import.meta.url), "utf8");
  assert.deepEqual(planner.apply({ schedule }).stops, ["Depot", "Market", "Studio"]);
  const form = { origin: "Studio", destination: "Depot", time: "23:49:00", mode: "depart", buffer: 0, minimum: 120, limit: 1 };
  const report = planner.plan(form);
  assert.deepEqual(report.journeys.map(item => item.arrival), ["24:31:00", "24:12:00"]);
  assert.throws(() => planner.apply({ schedule, updates: '{"trips":[{"trip_id":"ghost","cancelled":true}]}' }), /ghost/u);
  assert.throws(() => planner.apply({ schedule: "trip_id,stop_id\nbroken" }), /columns/u);
  assert.throws(() => planner.plan({ ...form, time: "24:61:00" }), /service-day time/u);
  assert.deepEqual(planner.plan(form), report);
});
test("compares both timetables for all search modes and keeps the comparison after a failed import", async () => {
  const example = name => readFile(new URL("./dist/examples/" + name, import.meta.url), "utf8");
  const schedule = await example("night.csv");
  const updates = await example("night-disruption.json");
  planner.apply({ schedule, updates });
  const options = { origin: "Studio", destination: "Depot", time: "23:49:00", mode: "depart",
    minimum: 120, buffer: 0, limit: 2, compare_updates: true };
  const original = form => JSON.parse(execFileSync(process.env.PYTHON || "python", [
    "-B", "-X", "utf8", "router.py", "examples/night.csv", form.origin, form.destination, form.time,
    ...modes[form.mode], "--change-seconds", String(form.minimum), "--max-transfers", String(form.limit),
  ], { cwd: checkout, encoding: "utf8" })).journeys;
  const cases = [
    [options, 180, "earliest_arrival", "24:15:00"],
    [{ ...options, minimum: 121 }, 600, "earliest_arrival", "24:33:00"],
    [{ ...options, mode: "arrive", time: "24:23:00" }, -420, "latest_departure", "23:50:00"],
    [{ ...options, mode: "arrive", time: "24:12:00" }, null, "latest_departure", null],
    [{ ...options, mode: "replan", origin: "Market", time: "24:03:00" }, 180, "earliest_arrival", "24:15:00"],
  ];
  for (const [form, delta, objective, time] of cases) {
    const after = planner.plan(form);
    const compare = after.comparison;
    assert.deepEqual(compare.original_journeys, original(form));
    assert.equal(compare.objective, objective);
    assert.equal(compare.time_delta_seconds, delta);
    assert.ok(Number.isInteger(compare.original_best_index));
    if (time === null) {
      assert.equal(compare.updated_best_index, null);
      assert.deepEqual(after.journeys, []);
    } else {
      const best = after.journeys[compare.updated_best_index];
      assert.equal(best[objective === "latest_departure" ? "departure" : "arrival"], time);
    }
  }
  const beforeFailure = planner.plan(options);
  assert.throws(() => planner.apply({ schedule, updates: '{"trips":[{"trip_id":"unknown","delay_seconds":1}]}' }), /unknown/u);
  assert.deepEqual(planner.plan(options), beforeFailure);

  planner.apply({ schedule: await example("platform-night.csv"), updates, transfers: await example("platform-closure.json") });
  const closed = planner.plan(options);
  assert.equal(closed.comparison.original_journeys.length, 1);
  assert.deepEqual(closed.comparison.original_journeys[0].legs.map(leg => leg.trip), ["local"]);

  planner.apply({ schedule });
  assert.equal(planner.plan(options).comparison, undefined);
});
