// Полный расчёт дня: текст → рейсы → время в пути → водители → тексты.
import { fmtTime, parse } from "./parser.js";
import { haversineKm } from "./coords.js";
import { Travel } from "./travel.js";
import { CFG, solve } from "./solver.js";
import { driverText, managerText, taxiText, trainerText } from "./format.js";

const TAXI = { start: 9, perKm: 2.2, min: 13 };   // примерный тариф, AED
const EXTRA_DRIVERS = 4;

function taxiCost(t, tm) {
  const a = tm.coords.get(t.fromKey), b = tm.coords.get(t.toKey);
  const km = a && b ? haversineKm(a, b) * 1.35 : Math.max(1, t.arr - t.dep) * 0.6;
  return Math.round(Math.max(TAXI.min, TAXI.start + TAXI.perKm * km));
}

/** Совет: хватило бы меньше водителей или сколько нужно, чтобы не было такси. */
function driverPlan(trips, sol, n, run) {
  const taxiOf = (s) => s.unassigned.filter((u) => u.kind === "taxi").length;
  const now = taxiOf(sol);
  let noTaxi = now ? null : n;
  for (let k = n + 1; now && noTaxi === null && k <= n + EXTRA_DRIVERS; k++) if (!taxiOf(run(k))) noTaxi = k;
  let enough = n;
  while (enough > 1 && taxiOf(run(enough - 1)) <= now) enough--;
  if (!now) noTaxi = enough;
  return { current: n, enough, no_taxi: noTaxi };
}

function note(taxi, plan) {
  const out = [];
  if (taxi.length) {
    out.push(`Такси ≈ ${taxi.reduce((s, x) => s + x.aed, 0)} AED (поездок: ${taxi.length}).`);
    if (plan.no_taxi) out.push(`Без такси нужно водителей: ${plan.no_taxi} (сейчас ${plan.current}).`);
  }
  if (plan.enough < plan.current) out.push(`Хватило бы водителей: ${plan.enough} — такси столько же.`);
  return out.length ? "\n\n" + out.join("\n") : "";
}

export async function buildPlan({ text, drivers, book, day }, { fetchFn, onStage = () => {}, cfg = CFG } = {}) {
  const parsed = parse(text, book.trainers);
  const trips = parsed.trips;
  onStage("Узнаю время в пути без платных дорог…");
  const tm = new Travel(book, trips, fetchFn);
  await tm.load((k, n) => n > 1 && onStage(`Узнаю время в пути без платных дорог… ${k} из ${n}`));
  if (tm.noRoute) parsed.warnings.push({ level: "warning", line: null, text: "Для части мест карта не нашла дорогу без Salik, время посчитано по расстоянию. Проверьте координаты." });
  tm.learn(trips, day);
  for (const t of trips) if (t.dep !== null && t.arr === null) {
    t.arr = t.dep + tm.minutes(t.fromKey, t.toKey, t.dep);   // «Go to» без времени — домой
    t.estimated = true;
  }

  onStage("Распределяю поездки по водителям…");
  const minutes = tm.minutes.bind(tm), map = tm.map.bind(tm);
  const sol = solve(trips, drivers, minutes, map, cfg);
  onStage("Проверяю, сколько водителей нужно…");
  const quick = { ...cfg, starts: Math.max(2, cfg.starts >> 1) };
  const plan = trips.length
    ? driverPlan(trips, sol, drivers.length, (k) => solve(trips, Array.from({ length: k }, (_, i) => `#${i}`), minutes, map, quick))
    : { current: drivers.length, enough: drivers.length, no_taxi: null };

  const byId = Object.fromEntries(trips.map((t) => [t.id, t]));
  const taxi = sol.unassigned.filter((u) => u.kind === "taxi").map((u) => {
    const t = byId[u.trip_id];
    return { trip_id: t.id, trainer: t.trainer, dep: fmtTime(t.dep), from: t.from, arr: fmtTime(t.arr), to: t.to, minutes: u.minutes, shift: u.shift || null, aed: taxiCost(t, tm) };
  }).sort((a, b) => (a.dep < b.dep ? -1 : a.dep > b.dep ? 1 : 0));

  return {
    drivers: drivers.map((d) => ({ title: d, text: driverText(d, sol, byId) })),
    trainers: parsed.trainers.map((r) => ({ title: r.name, text: trainerText(r.name, trips, sol) })),
    manager: managerText(parsed, sol) + note(taxi, plan),
    taxi, taxi_text: taxiText(taxi), taxi_total_aed: taxi.reduce((s, x) => s + x.aed, 0),
    driver_plan: plan, warnings: parsed.warnings, parsed: { trainers: parsed.trainers }, solution: sol,
    places: { unknown: tm.unknown, by_name: tm.byName, map_failed: tm.mapFailed },
    summary: { trainers: parsed.trainers.length, trips: trips.length, assigned: Object.keys(sol.assignment).length },
    book,
  };
}
