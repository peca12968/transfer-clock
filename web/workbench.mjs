const el = id => document.getElementById(id);
const origins = el("origin");
const destinations = el("destination");
const mode = el("mode");
const resultStatus = el("result-status");
const scheduleStatus = el("schedule-status");
const results = el("journeys");
const download = el("download");
const controls = ["example-fields", "import-fields", "query-fields"].map(el);
const filenames = { schedule: el("schedule"), updates: el("updates"), transfers: el("transfers"), step_free: el("step-free") };
const scenarios = {
  night: { schedule: "night.csv" },
  delay: { schedule: "night.csv", updates: "night-disruption.json" },
  platform: { schedule: "platform-night.csv", transfers: "platform-transfer.json" },
  closure: { schedule: "platform-night.csv", transfers: "platform-closure.json" },
  stepfree: { schedule: "platform-night.csv", step_free: "step-free-profile.json" },
};
const timeLabels = { depart: "最早可出發時間", arrive: "最晚到站時間", replan: "下車時間" };
const worker = new Worker(new URL("./worker.mjs", import.meta.url), { type: "module" });
const pending = new Map();
let nextId = 0;
let active;
let report;
let failed = false;

function message(target, text, error = false) {
  target.textContent = text;
  target.dataset.error = String(error);
}

function busy(value) {
  for (const control of controls) control.disabled = failed || value;
  el("query-fields").disabled ||= !active;
  download.disabled = failed || value || !report;
}

function call(type, payload) {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    worker.postMessage({ type, id, payload });
  });
}

function fail(error) {
  failed = true;
  busy(true);
  for (const { reject } of pending.values()) reject(new Error(error));
  pending.clear();
  message(scheduleStatus, "無法啟動路線規劃。" + error, true);
}

worker.addEventListener("error", event => fail(event.message));
worker.addEventListener("message", async ({ data }) => {
  if (data.type === "ready") {
    await loadScenario();
    return;
  }
  if (data.type === "failed") {
    fail(data.error);
    return;
  }
  const reply = pending.get(data.id);
  if (!reply) return;
  pending.delete(data.id);
  if (data.error) reply.reject(new Error(data.error));
  else reply.resolve(data.value);
});

async function exampleFile(file) {
  const response = await fetch(new URL("./examples/" + file, import.meta.url));
  if (!response.ok) throw new Error("無法載入範例（HTTP " + response.status + "）。");
  return response.text();
}

function resetQuery() {
  mode.value = "depart";
  el("time").value = "23:49:00";
  el("minimum").value = "120";
  el("buffer").value = "0";
  el("limit").value = "2";
  showMode();
}

async function loadScenario() {
  busy(true);
  const select = el("scenario");
  try {
    const values = await Promise.all(Object.entries(scenarios[select.value]).map(async ([key, file]) => [key, await exampleFile(file)]));
    await useTimetable(Object.fromEntries(values), select.selectedOptions[0].textContent, ["Studio", "Depot"]);
    resetQuery();
    await runQuery();
  } catch (error) {
    message(scheduleStatus, "無法載入範例。" + error.message, true);
  } finally {
    busy(false);
  }
}

async function importSchedule() {
  busy(true);
  try {
    const files = {};
    for (const [field, input] of Object.entries(filenames)) {
      const file = input.files[0];
      if (!file) continue;
      const limit = field === "schedule" ? 4 * 1024 * 1024 : 256 * 1024;
      if (file.size > limit) throw new Error(file.name + " 超過 " + (field === "schedule" ? "4 MiB" : "256 KiB") + "。");
      const bytes = await file.arrayBuffer();
      try {
        files[field] = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
        throw new Error(file.name + " 無法以 UTF-8 開啟。");
      }
    }
    await useTimetable(files, filenames.schedule.files[0].name, [origins.value, destinations.value]);
    message(resultStatus, "班表已套用。請選擇起點、終點並查詢。");
  } catch (error) {
    message(scheduleStatus, "無法套用班表。" + error.message, true);
  } finally {
    busy(false);
  }
}

async function useTimetable(files, label, preferred) {
  const schedule = await call("apply", files);
  active = schedule;
  for (const [index, select] of [origins, destinations].entries()) {
    const options = document.createDocumentFragment();
    for (const stop of schedule.stops) options.append(new Option(stop, stop));
    select.replaceChildren(options);
    if (schedule.stops.includes(preferred[index])) select.value = preferred[index];
    else if (index) select.selectedIndex = schedule.stops.length - 1;
  }
  message(scheduleStatus, label + " · " + schedule.stops.length + " 站 · " + schedule.trips + " 個行駛班次");
  clearResults();
}

function clearResults() {
  report = undefined;
  download.disabled = true;
  results.replaceChildren();
  el("comparison").hidden = true;
}

function block(tag, text, className = "") {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  return element;
}

function connectionText(connection) {
  const stops = connection.from_stop === connection.to_stop ? connection.from_stop : connection.from_stop + " → " + connection.to_stop;
  return stops + "｜" + connection.arrival + " 下車，" + connection.ready + " 可上車，剩 " + connection.slack_seconds + " 秒";
}

function render(journeys) {
  for (const journey of journeys) {
    const card = document.createElement("li");
    card.className = "journey";
    const departure = journey.departure ?? journey.legs[0]?.departure ?? journey.arrival;
    card.append(block("h3", departure + " 出發 → " + journey.arrival + " 到站 · " + journey.transfers + " 次轉乘"));
    if (journey.initial_connection) card.append(block("p", "首次轉乘　" + connectionText(journey.initial_connection), "detail"));
    const segments = document.createElement("ol");
    for (const [index, leg] of journey.legs.entries()) {
      const row = block("li", leg.trip + "｜" + leg.origin + " " + leg.departure + " → " + leg.destination + " " + leg.arrival);
      if (journey.connections?.[index]) row.append(block("p", connectionText(journey.connections[index]), "detail"));
      segments.append(row);
    }
    if (journey.legs.length) card.append(segments);
    else card.append(block("p", "起點與終點相同。", "detail"));
    results.append(card);
  }
}

function describeChoice(journey) {
  if (!journey) return "沒有可搭班次";
  const departure = journey.departure ?? journey.legs[0]?.departure ?? journey.arrival;
  const trips = journey.legs.map(leg => leg.trip).join(" → ") || "起點與終點相同";
  return departure + " 出發 → " + journey.arrival + " 到站｜" + trips;
}

function renderComparison({ comparison, journeys }) {
  if (!comparison) return;
  const original = comparison.original_journeys[comparison.original_best_index];
  const updated = journeys[comparison.updated_best_index];
  const delta = comparison.time_delta_seconds;
  const objective = comparison.objective === "latest_departure" ? "最晚出發" : "最早到站";
  let summary;
  if (!original || !updated) {
    summary = original ? "原班表有可搭班次，異動後這組條件無車可搭。"
      : updated ? "原班表無車可搭，異動後找到可搭班次。" : "兩份班表在這組條件下都無車可搭。";
  } else {
    summary = delta === 0 ? objective + "時間相同。" :
      objective + "時間" + (delta > 0 ? "延後 " : "提前 ") + Math.abs(delta) + " 秒。";
  }
  el("comparison-summary").textContent = summary;
  el("original-choice").textContent = describeChoice(original);
  el("updated-choice").textContent = describeChoice(updated);
  el("comparison").hidden = false;
}

function number(id) {
  return el(id).valueAsNumber;
}

async function runQuery() {
  const query = {
    origin: origins.value, destination: destinations.value,
    time: el("time").value, mode: mode.value,
    minimum: number("minimum"), buffer: number("buffer"), limit: number("limit"), compare_updates: true,
  };
  busy(true);
  clearResults();
  message(resultStatus, "正在查詢班次…");
  try {
    report = await call("plan", query);
    render(report.journeys);
    renderComparison(report);
    message(resultStatus, report.journeys.length ? "找到 " + report.journeys.length + " 組可搭班次。" : "這組條件沒有可搭的班次。");
  } catch (error) {
    message(resultStatus, "查詢失敗。" + error.message, true);
  } finally {
    busy(false);
  }
}

function showMode() {
  el("time-label").textContent = timeLabels[mode.value];
}

function addSubmit(id, run) {
  el(id).addEventListener("submit", event => {
    event.preventDefault();
    run();
  });
}

addSubmit("examples", loadScenario);
addSubmit("import", importSchedule);
addSubmit("query", runQuery);
mode.addEventListener("change", showMode);
el("query").addEventListener("input", () => {
  if (!report) return;
  clearResults();
  message(resultStatus, "條件已更新，請重新查詢。");
});
download.addEventListener("click", () => {
  if (!report) return;
  const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2) + "\n"], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "transfer-clock.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
});