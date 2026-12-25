// Время в пути: память тренеров → карта БЕЗ платных дорог (Valhalla, use_tolls=0) → грубая оценка.
import { canonicalLink, normKey } from "./parser.js";
import { coordsFromUrl, coordsFromPlusCode, haversineKm } from "./coords.js";

export const VALHALLA = "https://valhalla1.openstreetmap.de/sources_to_targets";
const DEFAULT_MIN = 30;                       // место неизвестно — берём с запасом
const RUSH = [[7 * 60, 9 * 60 + 30], [16 * 60 + 30, 19 * 60]];
const RUSH_FACTOR = 1.4;
const RUSH_EXTRA = 3;
const LEARN_WINDOW = 120;
const MAX_LEARNED = 1500;
const TILE = 10;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const emptyBook = () => ({ trainers: {}, places: {}, links: {}, learned: [], matrix: {} });
const ckey = (c) => `${c[0].toFixed(5)},${c[1].toFixed(5)}`;

export function rush(minutes, minute) {
  return RUSH.some(([s, e]) => s <= minute && minute <= e) ? Math.round(minutes * RUSH_FACTOR) + RUSH_EXTRA : minutes;
}

export const roughMinutes = (a, b) => Math.max(1, Math.round(((haversineKm(a, b) * 1.35) / 40) * 60 + 3));

export class Travel {
  /** book — память браузера: места, ссылки, время тренеров, матрица. */
  constructor(book, trips, fetchFn = (...a) => fetch(...a)) {
    this.book = book;
    this.fetch = fetchFn;
    this.places = new Map();                  // ключ места → {name, link}
    for (const t of trips) {
      if (!this.places.has(t.fromKey)) this.places.set(t.fromKey, { name: t.from, link: t.fromLink });
      if (!this.places.has(t.toKey)) this.places.set(t.toKey, { name: t.to, link: t.toLink });
    }
    this.coords = new Map();
    this.unknown = [];                        // места, которых нет на карте
    this.byName = [];                         // ссылка новая, координаты взяты по названию
    this.mapFailed = false;
    this.noRoute = false;
    this.pause = 1100;
    this.memo = new Map();
    for (const [key, p] of this.places) this.coords.set(key, this.locate(p, key));
  }

  locate({ name, link }, key) {
    const nk = normKey(name);
    let c = null;
    if (link) {
      c = this.book.links[canonicalLink(link)] || null;
      if (!c) {
        const [cc, text] = coordsFromUrl(link);
        c = cc || coordsFromPlusCode(text);
      }
      if (c) { this.book.places[nk] = c; return c; }
    }
    c = coordsFromPlusCode(name);
    if (c) return c;
    if (this.book.places[nk]) {
      if (link) this.byName.push({ key, name, link });
      return this.book.places[nk];
    }
    this.unknown.push({ key, name, link });
    return null;
  }

  /** Все точки дня, маршруты в объезд Salik. Карта принимает до 100 пар за запрос — делим на квадраты 10×10. */
  async load(onProgress = () => {}) {
    const pts = new Map();
    for (const c of this.coords.values()) if (c) pts.set(ckey(c), c);
    const all = [...pts], tiles = [], blocks = [];
    for (let i = 0; i < all.length; i += TILE) blocks.push(all.slice(i, i + TILE));
    const missing = ([a], [b]) => a !== b && !this.book.matrix[`${a}|${b}`];
    for (const from of blocks) for (const to of blocks) {
      const src = from.filter((p) => to.some((q) => missing(p, q)));
      const dst = to.filter((q) => src.some((p) => missing(p, q)));
      if (src.length) tiles.push([src, dst]);
    }
    const noRoute = new Set();
    for (let k = 0; k < tiles.length; k++) {
      const [src, dst] = tiles[k];
      onProgress(k + 1, tiles.length);
      if (k) await sleep(this.pause);                    // публичный сервер: ~1 запрос в секунду
      try {
        const rows = await this.ask(src, dst);
        src.forEach(([a], i) => dst.forEach(([b], j) => {
          if (a === b) return;
          const cell = rows[i] && rows[i][j];
          if (cell && typeof cell.time === "number") this.book.matrix[`${a}|${b}`] = Math.max(1, Math.ceil(cell.time / 60));
          else noRoute.add(a).add(b);
        }));
      } catch { this.mapFailed = true; break; }           // посчитаем грубо и честно предупредим
    }
    this.noRoute = noRoute.size > 0;
  }

  async ask(src, dst) {
    const loc = ([, c]) => ({ lat: c[0], lon: c[1] });
    for (let attempt = 0; ; attempt++) {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 20000);
      try {
        const resp = await this.fetch(VALHALLA, {
          method: "POST", headers: { "Content-Type": "application/json" }, signal: ctl.signal,
          body: JSON.stringify({
            sources: src.map(loc), targets: dst.map(loc),
            costing: "auto", costing_options: { auto: { use_tolls: 0 } },
          }),
        });
        if (resp.ok) {
          const rows = (await resp.json()).sources_to_targets;
          if (!Array.isArray(rows)) throw new Error("пустой ответ карты");
          return rows;
        }
        if (resp.status !== 429 || attempt >= 3) throw new Error(`карта ответила ${resp.status}`);
      } finally { clearTimeout(timer); }
      await sleep(this.pause * (attempt + 2));
    }
  }

  learn(trips, day) {
    for (const t of trips) {
      if (t.dep === null || t.arr === null || t.estimated || t.arr <= t.dep || t.arr - t.dep > 180) continue;
      const a = normKey(t.from), b = normKey(t.to);
      if (!a || !b || a === b) continue;
      const row = [a, b, t.dep, t.arr - t.dep, day];
      const i = this.book.learned.findIndex((r) => r[0] === a && r[1] === b && r[2] === t.dep && r[4] === day);
      if (i >= 0) this.book.learned[i] = row; else this.book.learned.push(row);
    }
    if (this.book.learned.length > MAX_LEARNED) this.book.learned = this.book.learned.slice(-MAX_LEARNED);
  }

  learned(aName, bName, minute) {
    const a = normKey(aName), b = normKey(bName);
    if (!a || !b) return null;
    const rows = this.book.learned.filter((r) => (r[0] === a && r[1] === b) || (r[0] === b && r[1] === a));
    if (!rows.length) return null;
    const near = rows.filter((r) => Math.abs(r[2] - minute) <= LEARN_WINDOW);
    const vals = (near.length ? near : rows).map((r) => r[3]).sort((x, y) => x - y);
    return vals[Math.floor(vals.length / 2)];
  }

  /** По карте, без «запаса» тренеров — чтобы честно сравнивать «напрямую» и «с попутчиком». */
  map(a, b, minute) {
    if (a === b) return 0;
    const ca = this.coords.get(a), cb = this.coords.get(b);
    if (!ca || !cb) return DEFAULT_MIN;
    if (haversineKm(ca, cb) < 0.05) return 0;
    return rush(this.book.matrix[`${ckey(ca)}|${ckey(cb)}`] ?? roughMinutes(ca, cb), minute);
  }

  minutes(a, b, minute) {
    if (a === b) return 0;
    const k = `${a}\n${b}\n${minute}`;
    let v = this.memo.get(k);
    if (v === undefined) {
      v = this.learned(this.places.get(a)?.name, this.places.get(b)?.name, minute) ?? this.map(a, b, minute);
      this.memo.set(k, v);
    }
    return v;
  }
}
