import { copyFile, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const runtime = dirname(require.resolve("pyodide"));
const root = new URL("../", import.meta.url);
const assets = new URL("./dist/", import.meta.url);
for (const folder of ["", "runtime/", "python/", "examples/"]) {
  await mkdir(new URL(folder, assets), { recursive: true });
}
for (const file of ["index.html", "style.css", "workbench.mjs", "worker.mjs", "engine.mjs", "pyodide-license.txt"]) {
  await copyFile(new URL(file, import.meta.url), new URL(file, assets));
}
for (const file of ["pyodide.mjs", "pyodide.asm.mjs", "pyodide.asm.wasm", "pyodide-lock.json", "python_stdlib.zip"]) {
  await copyFile(join(runtime, file), new URL("runtime/" + file, assets));
}
for (const file of ["router.py", "service_updates.py"]) {
  await copyFile(new URL(file, root), new URL("python/" + file, assets));
}
await copyFile(new URL("planner.py", import.meta.url), new URL("python/planner.py", assets));
for (const file of [
  "night.csv", "night-disruption.json", "platform-night.csv", "platform-transfer.json",
  "platform-closure.json", "step-free-profile.json",
]) {
  await copyFile(new URL("examples/" + file, root), new URL("examples/" + file, assets));
}