// Тексты для WhatsApp: водителям, тренерам и сводка менеджеру (перенос app/formatter.py).
import { fmtTime } from "./parser.js";

const approx = (m, est) => (est ? "≈" : "") + fmtTime(m);
const who = (names) => (names.length === 1 ? names[0] : names.slice(0, -1).join(", ") + " and " + names[names.length - 1]);

const pickupLine = (ts) => `Pick up ${who(ts.map((t) => t.trainer))} from ${ts[0].fromRaw || ts[0].from}` + (ts[0].depRaw ? ` at ${ts[0].depRaw}` : "");
const gotoLine = (t) => `Go to ${t.toRaw || t.to}` + (t.arrRaw ? ` at ${t.arrRaw}` : "");

export function driverText(driver, sol, byId) {
  const legs = sol.legs[driver] || [];
  const parts = [`@${driver}`];
  if (!legs.length) return parts.concat("Завтра рейсов нет.").join("\n\n");
  for (const leg of legs) {
    if (leg.stops) {
      for (const st of leg.stops) {
        const t = byId[st.trip_id];
        const pick = st.kind === "pickup";
        parts.push(pick ? pickupLine([t]) : gotoLine(t));
        const link = pick ? t.fromLink : t.toLink;
        if (link) parts.push(link);
      }
      continue;
    }
    const ride = leg.trip_ids.map((id) => byId[id]);
    const t = ride[0];
    parts.push(pickupLine(ride));
    if (t.fromLink) parts.push(t.fromLink);
    parts.push(gotoLine(t));
    if (t.toLink) parts.push(t.toLink);
  }
  return parts.join("\n\n");
}

export function trainerText(trainer, trips, sol) {
  const own = trips.filter((t) => t.trainer === trainer);
  const drivers = [...new Set(own.map((t) => sol.assignment[t.id]).filter(Boolean))];
  const lines = [
    drivers.length === 1 ? `${trainer}, ваш водитель — ${drivers[0]}.`
      : drivers.length ? `${trainer}, ваши водители — ${drivers.join(", ")}.`
        : `${trainer}, завтра водителя нет — пожалуйста, возьмите такси.`,
  ];
  for (const t of own) {
    const d = sol.assignment[t.id];
    if (!d) { lines.push(`${fmtTime(t.dep)} ${t.from} → ${t.to} — на такси`); continue; }
    let pickup = t.dep, arrive = t.arr, mates = "";
    for (const leg of sol.legs[d]) {
      if (!leg.trip_ids.includes(t.id)) continue;
      mates = leg.trainers.filter((x) => x !== t.trainer).join(", ");
      for (const st of leg.stops || []) if (st.trip_id === t.id) {
        if (st.kind === "pickup") pickup = st.time; else arrive = st.time;
      }
    }
    lines.push(`${fmtTime(pickup)} ${t.from}, ${drivers.length === 1 ? "водитель" : `водитель ${d}`} заберёт вас` + (mates ? ` (вместе с ${mates})` : ""));
    lines.push(`${approx(arrive, t.estimated)} ${t.to}`);
  }
  return lines.join("\n");
}

export function managerText(parsed, sol) {
  const lines = ["Сводка для менеджера", "", "Назначения:"];
  const byId = Object.fromEntries(parsed.trips.map((t) => [t.id, t]));
  for (const r of parsed.trainers) {
    const ds = [...new Set(r.trips.map((t) => sol.assignment[t.id]).filter(Boolean))];
    lines.push(`• ${r.name}${r.known ? "" : " (неизвестное имя!)"} — ${ds.length ? ds.join(" → ") : "не назначен"}`);
  }
  for (const d of sol.drivers) if (!sol.legs[d].length) lines.push(`• ${d}: свободен`);

  const section = (title, items) => { if (items.length) lines.push("", title, ...items.map((x) => `• ${x}`)); };
  const trip = (u) => { const t = byId[u.trip_id]; return `${u.trainer} ${fmtTime(t.dep)} ${t.from} → ${t.to}`; };
  section("Смены водителя у тренера:", sol.changes.map((c) => c.text));
  section("Попутчики домой одной машиной:", sol.pooled.map((p) => `${p.driver}: ${p.text}`));
  section("На такси (не хватило водителей):", sol.unassigned.filter((u) => u.kind === "taxi")
    .map((u) => `${trip(u)} — ${u.minutes} мин` + (u.shift ? `\n  💡 ${u.shift.text}` : "")));
  section("Не распределено — нет времени в тексте:", sol.unassigned.filter((u) => u.kind !== "taxi").map((u) => `${trip(u)}: ${u.reason}`));
  section("Нагрузка водителей:", Object.entries(sol.load).map(([d, v]) =>
    `${d}: ${fmtTime(v.start)}–${fmtTime(v.end)}, в пути с тренерами ${Math.floor(v.minutes / 60)} ч ${String(v.minutes % 60).padStart(2, "0")} мин`));
  section("Впритык (запас меньше 10 мин, обязательные 5 мин соблюдены):", sol.tight.map((x) => x.text));
  section("Предупреждения разбора:", parsed.warnings.filter((w) => w.level !== "info").map((w) => (w.line ? `строка ${w.line}: ` : "") + w.text));
  section("К сведению:", parsed.warnings.filter((w) => w.level === "info").map((w) => w.text));
  return lines.join("\n");
}

export function taxiText(items) {
  return items.length ? ["На такси:", ...items.map((x) => `${x.trainer} — ${x.dep} ${x.from} → ${x.to}`)].join("\n") : "";
}
