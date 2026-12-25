// Расчёт в фоне, чтобы страница не замирала.
import { buildPlan } from "./plan.js";

self.onmessage = async ({ data }) => {
  try {
    const result = await buildPlan(data, { onStage: (stage) => self.postMessage({ stage }) });
    self.postMessage({ result });
  } catch (err) {
    self.postMessage({ error: String((err && err.message) || err) });
  }
};
