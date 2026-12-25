// Распределение рейсов по водителям. Правила и «цена» решения — те же, что в app/solver.py,
// но вместо OR-Tools — собственный поиск (имитация отжига с несколькими стартами).
//
// Золотые правила (нарушить их поиск не может):
//  • время тренера не сдвигается;
//  • между высадкой и следующим забором — дорога + 5 минут запаса;
//  • попутчики домой вдвоём теряют не больше 20 минут;
//  • в машине не больше 4 пассажиров.
import { fmtTime } from "./parser.js";

export const CFG = {
  capacity: 4,
  wChange: 1000, wIdle: 1, wTravel: 0.1,
  wUnassigned: 5000, wUnassignedMin: 1000,
  poolMaxGap: 20, poolMaxTotalWait: 20, wRide: 60, wPoolDelay: 1,
  wBalance: 2, maxShift: 600, wOvertime: 20,
  buffer: 5, tight: 10, dayStart: 5 * 60,
  shifts: [-5, 5, -10, 10, -15, 15],
  starts: 10, agree: 3, iterations: 120000, t0: 6000,
};

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const bufferOf = (a, b, cfg) => (a === b ? 0 : cfg.buffer);

function sameRide(a, b) {
  return a.trainer !== b.trainer && a.fromKey === b.fromKey && a.toKey === b.toKey && a.dep === b.dep && a.arr === b.arr;
}

/** Двое домой одной машиной: потери считаем по карте, «напрямую» против «с попутчиком». */
function poolNodes(trips, travel, route, cfg) {
  const out = [];
  const home = trips.map((t, i) => i).filter((i) => trips[i].estimated);
  for (const i of home) for (const j of home) {
    const a = trips[i], b = trips[j];
    if (i === j || a.trainer === b.trainer || sameRide(a, b)) continue;
    if (a.dep > b.dep || (a.dep === b.dep && i > j) || b.dep - a.dep > cfg.poolMaxGap) continue;
    const pb = Math.max(b.dep, a.dep + travel(a.fromKey, b.fromKey, a.dep));
    const rb = Math.max(b.dep, a.dep + route(a.fromKey, b.fromKey, a.dep));
    const wait = rb - b.dep;
    let best = null;
    for (const [f, s] of [[i, j], [j, i]]) {
      const t1 = pb + travel(b.fromKey, trips[f].toKey, pb);
      const t2 = t1 + travel(trips[f].toKey, trips[s].toKey, t1);
      const r1 = rb + route(b.fromKey, trips[f].toKey, rb);
      const r2 = r1 + route(trips[f].toKey, trips[s].toKey, r1);
      const late = {};
      for (const [k, at] of [[f, r1], [s, r2]]) {
        late[k] = at - (trips[k].dep + route(trips[k].fromKey, trips[k].toKey, trips[k].dep));
      }
      const lost = Math.max(0, late[i]) + Math.max(0, late[j], wait);
      if (lost > cfg.poolMaxTotalWait) continue;
      if (!best || lost < best.lost) best = { lost, f, s, t1, t2, late };
    }
    if (!best) continue;
    const { lost, f, s, t1, t2, late } = best;
    out.push({
      covers: [i, j], fromKey: a.fromKey, toKey: trips[s].toKey, dep: a.dep, arr: t2, delay: lost, late, wait,
      stops: [
        { kind: "pickup", trip: i, key: a.fromKey, time: a.dep },
        { kind: "pickup", trip: j, key: b.fromKey, time: pb },
        { kind: "drop", trip: f, key: trips[f].toKey, time: t1 },
        { kind: "drop", trip: s, key: trips[s].toKey, time: t2 },
      ],
    });
  }
  return out;
}

/** Модель: узлы (поездки и пары попутчиков), допустимые переходы и полная цена решения. */
export function buildModel(trips, travel, route, cfg = CFG) {
  const n = trips.length;
  const nodes = trips.map((t, i) => ({ covers: [i], fromKey: t.fromKey, toKey: t.toKey, dep: t.dep, arr: t.arr, delay: 0 }));
  nodes.push(...poolNodes(trips, travel, route, cfg));
  const K = nodes.length;
  const arc = new Float64Array(K * K).fill(-1);          // −1 — переход невозможен
  for (let u = 0; u < K; u++) for (let v = 0; v < K; v++) {
    if (u === v) continue;
    if (u < n && v < n && sameRide(trips[u], trips[v])) {
      if (u < v) arc[u * K + v] = 0;
      continue;
    }
    const a = nodes[u], b = nodes[v];
    if (b.dep < a.arr || a.covers.some((c) => b.covers.includes(c))) continue;
    const tt = travel(a.toKey, b.fromKey, a.arr);
    if (a.arr + tt + bufferOf(a.toKey, b.fromKey, cfg) <= b.dep) {
      arc[u * K + v] = cfg.wIdle * (b.dep - a.arr) + cfg.wTravel * tt;
    }
  }
  const order = nodes.map((_, k) => k).sort((x, y) => nodes[x].dep - nodes[y].dep || nodes[x].arr - nodes[y].arr || x - y);
  const rank = new Int32Array(K);
  order.forEach((k, r) => (rank[k] = r));
  const next = new Int32Array(n).fill(-1), prev = new Int32Array(n).fill(-1);
  const byTrainer = new Map();
  trips.forEach((t, i) => byTrainer.set(t.trainer, [...(byTrainer.get(t.trainer) || []), i]));
  for (const items of byTrainer.values()) {
    items.sort((a, b) => trips[a].dep - trips[b].dep || a - b);
    for (let q = 0; q + 1 < items.length; q++) { next[items[q]] = items[q + 1]; prev[items[q + 1]] = items[q]; }
  }
  const penalty = trips.map((t) => cfg.wUnassigned + cfg.wUnassignedMin * Math.max(1, t.arr - t.dep));
  const poolsOf = trips.map(() => []);
  for (let k = n; k < K; k++) for (const c of nodes[k].covers) poolsOf[c].push(k);
  const group = trips.map((t) => trips.findIndex((o) => o.fromKey === t.fromKey && o.toKey === t.toKey && o.dep === t.dep && o.arr === t.arr));
  return { trips, nodes, n, K, arc, rank, next, prev, byTrainer: [...byTrainer.values()], penalty, poolsOf, group, cfg };
}

/** Цена цепочки одного водителя; Infinity — если он не успевает или мест не хватает. */
function chainCost(m, chain) {
  if (!chain.length) return 0;
  const { nodes, arc, K, n, cfg } = m;
  let cost = 0, run = 1;
  for (let i = 0; i < chain.length; i++) {
    const nd = nodes[chain[i]];
    cost += cfg.wRide + cfg.wPoolDelay * nd.delay;
    if (i) {
      const c = arc[chain[i - 1] * K + chain[i]];
      if (c < 0) return Infinity;
      cost += c;
      const u = chain[i - 1], v = chain[i];
      run = u < n && v < n && m.group[u] === m.group[v] ? run + 1 : 1;
      if (run > cfg.capacity) return Infinity;
    }
  }
  const over = nodes[chain[chain.length - 1]].arr - nodes[chain[0]].dep - cfg.maxShift;
  return over > 0 ? cost + cfg.wOvertime * over : cost;
}

const chainLoad = (m, chain) => chain.reduce((s, k) => s + m.nodes[k].arr - m.nodes[k].dep, 0);

/** Полная цена решения «цепочки по водителям» — независимо от поиска (для проверки и сравнения). */
export function totalCost(m, chains) {
  const drv = new Int32Array(m.n).fill(-1);
  chains.forEach((ch, d) => ch.forEach((k) => m.nodes[k].covers.forEach((i) => (drv[i] = d))));
  let cost = 0;
  for (const ch of chains) cost += chainCost(m, ch);
  for (let i = 0; i < m.n; i++) {
    if (drv[i] < 0) cost += m.penalty[i];
    else if (m.next[i] >= 0 && drv[m.next[i]] !== drv[i]) cost += m.cfg.wChange;
  }
  if (chains.length > 1) {
    const loads = chains.map((c) => chainLoad(m, c));
    cost += m.cfg.wBalance * (Math.max(...loads) - Math.min(...loads));
  }
  return cost;
}

/** Точно (кроме смен и переработки) распределяет узлы list между двумя водителями; остальное — на такси. */
function bestPair(m, list, two, noise) {
  const M = list.length, W = M + 1, { nodes, arc, K, n, cfg } = m;
  const f = new Float64Array(W * W).fill(Infinity), from = new Int32Array(W * W).fill(-1);
  f[0] = 0;
  const step = (u, w) => (u ? arc[list[u - 1] * K + list[w - 1]] : 0);
  let best = 0, bu = 0, bv = 0;
  for (let w = 1; w <= M; w++) {
    const k = list[w - 1], nd = nodes[k];
    let gain = cfg.wRide + cfg.wPoolDelay * nd.delay + noise();
    for (const i of nd.covers) gain -= m.penalty[i];
    const before = k < n ? m.prev[k] : -1;
    for (let o = 0; o < w; o++) {                       // o — последний узел второго водителя
      const change = o && before >= 0 && list[o - 1] === before ? cfg.wChange : 0;
      for (let side = 0; side < (two ? 2 : 1); side++) {
        let lo = Infinity, arg = -1;
        for (let u = 0; u < w; u++) {
          const c = step(u, w);
          if (c < 0) continue;
          const v = f[side ? o * W + u : u * W + o] + c;
          if (v < lo) { lo = v; arg = u; }
        }
        if (arg < 0) continue;
        const at = side ? o * W + w : w * W + o, val = lo + gain + change;
        if (val < f[at]) { f[at] = val; from[at] = arg; }
        if (val < best) { best = val; bu = side ? o : w; bv = side ? w : o; }
      }
    }
  }
  const a = [], b = [];
  while (bu || bv) {
    const p = from[bu * W + bv];
    if (bu > bv) { a.unshift(list[bu - 1]); bu = p; } else { b.unshift(list[bv - 1]); bv = p; }
  }
  return [a, b];
}

function search(m, D, seed, iterations) {
  const { n, nodes, rank, cfg } = m;
  const rand = rng(seed);
  const pick = (k) => Math.floor(rand() * k);
  const chains = Array.from({ length: D }, () => []);
  const cost = new Float64Array(D), load = new Float64Array(D);
  const drv = new Int32Array(n).fill(-1), node = new Int32Array(n).fill(-1);

  const insert = (chain, k) => {
    let i = chain.length;
    while (i && rank[chain[i - 1]] > rank[k]) i--;
    chain.splice(i, 0, k);
  };
  // часть цены, которая зависит от всех водителей: такси, смены водителя, равномерность
  const globalCost = () => {
    let c = 0;
    for (let i = 0; i < n; i++) {
      if (drv[i] < 0) c += m.penalty[i];
      else if (m.next[i] >= 0 && drv[m.next[i]] !== drv[i]) c += cfg.wChange;
    }
    if (D > 1) {
      let hi = -Infinity, lo = Infinity;
      for (let d = 0; d < D; d++) { if (load[d] > hi) hi = load[d]; if (load[d] < lo) lo = load[d]; }
      c += cfg.wBalance * (hi - lo);
    }
    return c;
  };

  let sum = 0;
  let glob = globalCost();
  let cur = sum + glob;
  let best = cur, bestChains = chains.map((c) => c.slice());

  // пробное изменение: новые цепочки для части водителей → принять или откатить
  const attempt = (changes, temp) => {
    const old = [];
    let dSum = 0;
    for (const [d, ch] of changes) {
      const c = chainCost(m, ch);
      if (c === Infinity) return false;
      old.push([d, chains[d], cost[d], load[d], c]);
      dSum += c - cost[d];
    }
    const touched = [];
    for (const [d] of changes) for (const k of chains[d]) for (const i of nodes[k].covers) {
      touched.push([i, drv[i], node[i]]);
      drv[i] = -1; node[i] = -1;
    }
    const added = [];
    for (const [d, ch] of changes) {
      for (const k of ch) for (const i of nodes[k].covers) {
        if (drv[i] < 0 && !touched.some((t) => t[0] === i)) added.push(i);
        drv[i] = d; node[i] = k;
      }
      chains[d] = ch; load[d] = chainLoad(m, ch);
    }
    changes.forEach(([d], q) => (cost[d] = old[q][4]));
    const g = globalCost();
    const delta = dSum + g - glob;
    if (delta <= 0 || rand() < Math.exp(-delta / temp)) {
      sum += dSum; glob = g; cur = sum + glob;
      if (cur < best - 1e-6) { best = cur; bestChains = chains.map((c) => c.slice()); }
      return true;
    }
    for (const i of added) { drv[i] = -1; node[i] = -1; }
    for (const [d, ch, c, l] of old) { chains[d] = ch; cost[d] = c; load[d] = l; }
    for (const [i, d, k] of touched) { drv[i] = d; node[i] = k; }
    return false;
  };

  /** Поставить узлы на водителя d, вытеснив всё, что им мешает. */
  const place = (list, d, eject) => {
    const covered = new Set(list.flatMap((k) => nodes[k].covers));
    const map = new Map();
    const get = (x) => { if (!map.has(x)) map.set(x, chains[x].slice()); return map.get(x); };
    get(d);
    for (const i of covered) if (drv[i] >= 0) {
      const ch = get(drv[i]);
      const p = ch.indexOf(node[i]);
      if (p >= 0) ch.splice(p, 1);
    }
    // напарник распавшейся пары остаётся у своего водителя отдельной поездкой
    for (const i of covered) if (node[i] >= n) {
      for (const o of nodes[node[i]].covers) if (!covered.has(o)) insert(get(drv[i]), o);
    }
    const ch = get(d);
    for (const k of list) {
      insert(ch, k);
      if (eject) {
        let p = ch.indexOf(k);
        while (p > 0 && m.arc[ch[p - 1] * m.K + k] < 0) { ch.splice(p - 1, 1); p--; }
        while (p + 1 < ch.length && m.arc[k * m.K + ch[p + 1]] < 0) ch.splice(p + 1, 1);
      }
    }
    return [...map];
  };

  const T0 = cfg.t0, T1 = 1.5;
  for (let it = 0; it < iterations; it++) {
    const temp = T0 * (T1 / T0) ** (it / iterations);
    const r = rand();
    const i = pick(n), d = pick(D);
    if (it % 400 === 0) {                             // сильный ход: заново собрать двух водителей
      const e = D > 1 ? (d + 1 + pick(D - 1)) % D : d;
      const free = new Set();
      for (let q = 0; q < n; q++) if (drv[q] < 0 || drv[q] === d || drv[q] === e) free.add(q);
      const list = [];
      const share = rand() * 0.5;
      for (let k = n; k < m.K; k++) if (nodes[k].covers.every((c) => free.has(c))) {
        const kept = nodes[k].covers.every((c) => node[c] === k);
        if (rand() < (kept ? 0.8 : share)) { list.push(k); nodes[k].covers.forEach((c) => free.delete(c)); }
      }
      list.push(...free);
      list.sort((x, y) => rank[x] - rank[y]);
      const [a, b] = bestPair(m, list, D > 1, () => temp * (rand() - 0.5));
      attempt(D > 1 ? [[d, a], [e, b]] : [[d, a]], temp);
    } else if (r < 0.30) {                                   // поездку — другому водителю
      if (drv[i] !== d || node[i] >= n) attempt(place([i], d, rand() < 0.35), temp);
    } else if (r < 0.50) {                            // подряд идущие поездки тренера — одному водителю
      const list = [i];
      let j = m.next[i];
      const len = 1 + pick(6);
      while (j >= 0 && list.length < len) { list.push(j); j = m.next[j]; }
      attempt(place(list, d, rand() < 0.5), temp);
    } else if (r < 0.75 && D > 1) {                   // обмен «хвостами» после момента t
      let e = pick(D - 1);
      if (e >= d) e++;
      const t = m.trips[i].dep;
      const t2 = rand() < 0.5 ? Infinity : m.trips[pick(n)].dep;
      const inside = (k) => nodes[k].dep >= t && nodes[k].dep < t2;
      const a = [], b = [];
      for (const k of chains[d]) (inside(k) ? b : a).push(k);
      for (const k of chains[e]) (inside(k) ? a : b).push(k);
      const by = (x, y) => rank[x] - rank[y];
      attempt([[d, a.sort(by)], [e, b.sort(by)]], temp);
    } else if (r < 0.87) {                            // обмен двух поездок
      const j = pick(n);
      if (drv[i] >= 0 && drv[j] >= 0 && drv[i] !== drv[j] && node[i] < n && node[j] < n) {
        const a = chains[drv[i]].filter((k) => k !== i), b = chains[drv[j]].filter((k) => k !== j);
        insert(a, j); insert(b, i);
        attempt([[drv[i], a], [drv[j], b]], temp);
      }
    } else if (r < 0.95 && m.K > n) {                 // попутчики: собрать пару или разъединить
      const k = n + pick(m.K - n);
      attempt(place([k], d, rand() < 0.35), temp);
    } else if (drv[i] >= 0 && node[i] < n) {          // снять поездку (временно)
      attempt([[drv[i], chains[drv[i]].filter((k) => k !== i)]], temp);
    }
  }
  return { cost: best, chains: bestChains };
}

export function solve(allTrips, drivers, travel, route = travel, cfg = CFG) {
  const result = { status: "OK", drivers: [...drivers], assignment: {}, legs: {}, unassigned: [], changes: [], tight: [], pooled: [], load: {}, objective: 0 };
  for (const d of drivers) result.legs[d] = [];
  const trips = allTrips.filter((t) => t.dep !== null && t.arr !== null);
  for (const t of allTrips) if (t.dep === null || t.arr === null) {
    result.unassigned.push({ trip_id: t.id, trainer: t.trainer, kind: "no_time", reason: t.dep === null ? "нет времени забора" : "нет времени прибытия" });
  }
  if (!trips.length || !drivers.length) return result;

  const m = buildModel(trips, travel, route, cfg);
  let best = null, hits = 0;
  for (let s = 0; s < cfg.starts; s++) {
    const r = search(m, drivers.length, 7919 * (s + 1 + (cfg.seed || 0)), cfg.iterations);
    if (!best || r.cost < best.cost - 1e-6) { best = r; hits = 1; }
    else if (Math.abs(r.cost - best.cost) < 1e-6 && ++hits >= cfg.agree) break;   // независимые старты сошлись
  }
  // первым — тот, кто раньше выезжает; свободные — в конце
  const chains = best.chains.slice().sort((a, b) =>
    (a.length ? m.nodes[a[0]].dep : 1e9) - (b.length ? m.nodes[b[0]].dep : 1e9));
  result.objective = totalCost(m, chains);
  describe(m, chains, drivers, travel, result);
  return result;
}

/** Решение → выезды водителей, запасы, смены, подсказки. */
function describe(m, chains, drivers, travel, result) {
  const { trips, nodes, n, cfg } = m;
  drivers.forEach((name, d) => {
    const legs = result.legs[name];
    let prevK = -1;
    for (const k of chains[d]) {
      const nd = nodes[k];
      const ts = nd.covers.map((i) => trips[i]);
      for (const t of ts) result.assignment[t.id] = name;
      if (k < n && prevK >= 0 && prevK < n && sameRide(trips[prevK], trips[k])) {
        const last = legs[legs.length - 1];
        last.trip_ids.push(ts[0].id);
        last.trainers.push(ts[0].trainer);
        prevK = k;
        continue;
      }
      const leg = { trip_ids: ts.map((t) => t.id), trainers: ts.map((t) => t.trainer), from_key: nd.fromKey, to_key: nd.toKey, dep: nd.dep, arr: nd.arr, deadhead_min: 0, slack: null, stops: null };
      if (nd.stops) {
        leg.stops = nd.stops.map((s) => ({ kind: s.kind, trip_id: trips[s.trip].id, key: s.key, time: s.time }));
        result.pooled.push({ driver: name, trainers: leg.trainers, lost: nd.delay, text: poolText(nd, trips) });
      }
      const prev = legs[legs.length - 1];
      if (prev) {
        if (prev.to_key !== nd.fromKey) leg.deadhead_min = travel(prev.to_key, nd.fromKey, prev.arr);
        leg.slack = nd.dep - prev.arr - leg.deadhead_min;
        if (leg.slack < cfg.tight) {
          result.tight.push({ driver: name, slack: leg.slack, text: `${name}: ${fmtTime(prev.arr)} высадка (${prev.trainers.join(", ")}) → ${fmtTime(nd.dep)} забор (${ts[0].trainer}), запас ${leg.slack} мин` });
        }
      }
      legs.push(leg);
      prevK = k;
    }
    if (legs.length) {
      result.load[name] = { minutes: legs.reduce((s, l) => s + l.arr - l.dep, 0), start: legs[0].dep, end: legs[legs.length - 1].arr, legs: legs.length };
    }
  });

  trips.forEach((t) => {
    if (result.assignment[t.id]) return;
    const u = { trip_id: t.id, trainer: t.trainer, kind: "taxi", minutes: Math.max(1, t.arr - t.dep), reason: "нет водителя, который успевает" };
    const hint = shiftHint(t, trips, result.legs, travel, cfg);
    if (hint) u.shift = hint;
    result.unassigned.push(u);
  });
  for (const items of m.byTrainer) for (let q = 0; q + 1 < items.length; q++) {
    const a = trips[items[q]], b = trips[items[q + 1]];
    const da = result.assignment[a.id], db = result.assignment[b.id];
    if (da && db && da !== db) {
      result.changes.push({ trainer: a.trainer, from_driver: da, to_driver: db, trip_id: b.id, text: `${a.trainer}: в ${fmtTime(b.dep)} водитель меняется ${da} → ${db}` });
    }
  }
}

function poolText(nd, trips) {
  const [i, j] = nd.covers;
  const a = trips[i], b = trips[j];
  const notes = [];
  for (const k of [i, j]) if (nd.late[k] > 0) notes.push(`${trips[k].trainer} доедет на ~${nd.late[k]} мин позже`);
  if (nd.wait > 0) notes.push(`${b.trainer} подождёт водителя ${nd.wait} мин`);
  return `${a.trainer} ${fmtTime(a.dep)} и ${b.trainer} ${fmtTime(b.dep)} — домой одной машиной` + (notes.length ? ` (${notes.join("; ")})` : "");
}

function shiftHint(t, trips, legs, travel, cfg) {
  const own = trips.filter((o) => o.trainer === t.trainer && o !== t);
  const before = own.filter((o) => o.dep < t.dep).map((o) => o.arr);
  const after = own.filter((o) => o.dep > t.dep).map((o) => o.dep);
  const prevArr = before.length ? Math.max(...before) : null;
  const nextDep = after.length ? Math.min(...after) : null;
  for (const s of cfg.shifts) {
    const dep = t.dep + s, arr = t.arr + s;
    if (dep < cfg.dayStart || (prevArr !== null && dep < prevArr) || (nextDep !== null && arr > nextDep)) continue;
    for (const [name, ls] of Object.entries(legs)) {
      const ok = ls.every((l) =>
        l.arr + travel(l.to_key, t.fromKey, l.arr) + bufferOf(l.to_key, t.fromKey, cfg) <= dep ||
        arr + travel(t.toKey, l.from_key, arr) + bufferOf(t.toKey, l.from_key, cfg) <= l.dep);
      if (ok) {
        return { minutes: s, driver: name, dep: fmtTime(dep), arr: fmtTime(arr),
          text: `забрать в ${fmtTime(dep)} вместо ${fmtTime(t.dep)} (на ${Math.abs(s)} мин ${s < 0 ? "раньше" : "позже"}) — тогда повезёт ${name}` };
      }
    }
  }
  return null;
}
