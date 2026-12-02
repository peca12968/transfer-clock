import { loadPyodide } from "./runtime/pyodide.mjs";

export async function createPlanner(readFile, indexURL = new URL("./runtime/", import.meta.url).href) {
  const python = await loadPyodide({ indexURL });
  for (const file of ["router.py", "service_updates.py", "planner.py"]) {
    python.FS.writeFile(file, await readFile(new URL("./python/" + file, import.meta.url)), { encoding: "utf8" });
  }
  python.runPython("from planner import apply_inputs, find_plan");
  const load = python.globals.get("apply_inputs");
  const plan = python.globals.get("find_plan");
  function call(fn, value) {
    const result = JSON.parse(fn(JSON.stringify(value)));
    if (result.error) throw new Error(result.error);
    return result;
  }
  return { apply: files => call(load, files), plan: params => call(plan, params) };
}