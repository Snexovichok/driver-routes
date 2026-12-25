// Координаты из ссылок Google Maps, Plus Code и текста «25.1, 55.2» (перенос app/geo.py, без сети).
const PIN_RE = /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/;
const AT_RE = /@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/;
const LATLNG_RE = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*\+?(-?\d+(?:\.\d+)?)\s*$/;
const PLACE_PATH_RE = /\/maps\/(?:place|search)\/([^/@?]+)/;
const OLC = "23456789CFGHJMPQRVWX";
const PLUS_RE = /^\s*([23456789CFGHJMPQRVWX]{4,8})[ +]([23456789CFGHJMPQRVWX]{2,3})(?![A-Z0-9])/i;
const REF = [25.2, 55.27];

export const inUAE = (c) => !!c && c[0] >= 22.5 && c[0] <= 26.5 && c[1] >= 51 && c[1] <= 56.6;

function olcPrefix(lat, lng, n) {
  lat += 90; lng += 180;
  let res = 20, out = "";
  for (let i = 0; i < n / 2; i++) {
    out += OLC[Math.floor(lat / res)] + OLC[Math.floor(lng / res)];
    lat %= res; lng %= res; res /= 20;
  }
  return out;
}

function olcCenter(code) {
  let lat = -90, lng = -180, res = 20, latSize = 20, lngSize = 20;
  for (let i = 0; i < Math.min(10, code.length); i += 2) {
    lat += OLC.indexOf(code[i]) * res;
    lng += OLC.indexOf(code[i + 1]) * res;
    latSize = lngSize = res;
    res /= 20;
  }
  for (const ch of code.slice(10)) {
    latSize /= 5; lngSize /= 4;
    const k = OLC.indexOf(ch);
    lat += Math.floor(k / 4) * latSize;
    lng += (k % 4) * lngSize;
  }
  return [lat + latSize / 2, lng + lngSize / 2];
}

export function coordsFromPlusCode(text) {
  const m = PLUS_RE.exec(text || "");
  if (!m) return null;
  const head = m[1].toUpperCase(), tail = m[2].toUpperCase();
  const pad = 8 - head.length;
  if (pad % 2) return null;
  let [lat, lng] = olcCenter(olcPrefix(REF[0], REF[1], pad) + head + tail);
  if (pad) {
    const res = 20 ** (2 - pad / 2);
    if (lat - REF[0] > res / 2) lat -= res; else if (REF[0] - lat > res / 2) lat += res;
    if (lng - REF[1] > res / 2) lng -= res; else if (REF[1] - lng > res / 2) lng += res;
  }
  if (!(lat >= 24 && lat <= 26.5 && lng >= 54 && lng <= 56.5)) return null;
  return [Math.round(lat * 1e6) / 1e6, Math.round(lng * 1e6) / 1e6];
}

/** Возвращает [координаты | null, текст места | null]. */
export function coordsFromUrl(src) {
  let url = src;
  try { url = decodeURIComponent(src); } catch { /* кривая кодировка — берём как есть */ }
  let u = null;
  try { u = new URL(src); } catch { return [null, null]; }
  const inner = u.searchParams.get("continue");
  if (inner) {
    const r = coordsFromUrl(inner);
    if (r[0] || r[1]) return r;
  }
  let m = PIN_RE.exec(url) || AT_RE.exec(url);
  if (m) return [[+m[1], +m[2]], null];
  let text = null;
  for (const key of ["q", "ll", "query", "center", "destination", "daddr"]) {
    for (const value of u.searchParams.getAll(key)) {
      m = LATLNG_RE.exec(value);
      if (m) return [[+m[1], +m[2]], null];
      text = text || value.trim();
    }
  }
  let path = u.pathname;
  try { path = decodeURIComponent(path); } catch { /* как есть */ }
  m = PLACE_PATH_RE.exec(path);
  if (m) {
    const p = m[1].replace(/\+/g, " ").trim();
    const ll = LATLNG_RE.exec(p);
    if (ll) return [[+ll[1], +ll[2]], null];
    text = text || p;
  }
  return [null, text];
}

/** То, что вставил менеджер: координаты, длинная ссылка или Plus Code. */
export function coordsFromInput(text) {
  const s = (text || "").trim().replace(/^\(|\)$/g, "");
  const m = LATLNG_RE.exec(s);
  let c = m ? [+m[1], +m[2]] : null;
  if (!c && /^https?:\/\//i.test(s)) {
    const [cc, t] = coordsFromUrl(s);
    c = cc || coordsFromPlusCode(t);
  }
  c = c || coordsFromPlusCode(s);
  return inUAE(c) ? c : null;
}

export function haversineKm(a, b) {
  const rad = (x) => (x * Math.PI) / 180;
  const dp = rad(b[0] - a[0]), dl = rad(b[1] - a[1]);
  const h = Math.sin(dp / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dl / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}
