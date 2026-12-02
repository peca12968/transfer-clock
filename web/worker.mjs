import { createPlanner } from "./engine.mjs";

const planner = createPlanner(async url => {
  const response = await fetch(url);
  if (!response.ok) throw new Error("無法載入路線規劃程式（HTTP " + response.status + "）。");
  return response.text();
});
planner.then(() => self.postMessage({ type: "ready" }), error => {
  self.postMessage({ type: "failed", error: error.message });
});
self.addEventListener("message", async ({ data }) => {
  try {
    const engine = await planner;
    const value = data.type === "apply" ? engine.apply(data.payload) : engine.plan(data.payload);
    self.postMessage({ id: data.id, value });
  } catch (error) {
    self.postMessage({ id: data.id, error: error.message });
  }
});