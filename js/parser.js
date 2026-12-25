// Разбор текста из WhatsApp-группы в рейсы тренеров (перенос app/parser.py).
import { coordsFromUrl } from "./coords.js";

export const DAY_START = 5 * 60;
export const DAY_END = 23 * 60 + 59;

const URL_SRC = "(?:https?:\\/\\/)?(?:maps\\.app\\.goo\\.gl|goo\\.gl\\/maps|(?:www\\.)?google\\.[a-z.]+\\/maps|maps\\.google\\.[a-z.]+)[^\\s<>\"']*";
const urlRe = () => new RegExp(URL_SRC, "gi");

const PREFIX_BRACKET_RE = /^\[([^\]]*\d{1,2}:\d{2}[^\]]*)\]\s*(?<author>[^:]{1,60}?):\s?(?<text>.*)$/;
const PREFIX_DASH_RE = /^\d{1,2}[./]\d{1,2}[./]\d{2,4},?\s+\d{1,2}:\d{2}(?:\s*[ap]\.?m\.?)?\s+[-–]\s+(?<author>[^:]{1,60}?):\s?(?<text>.*)$/i;
const PICKUP_RE = /^pick\s*-?\s*up\s+(?<who>.+?)\s+(?:from|form|frm|fron|fom|frpm)\s+(?<rest>.+)$/i;
const GOTO_RE = /^go\s+to\s+(?<rest>.+)$/i;
const GOTO_BARE_RE = /^go\s+to\s*$/i;
const AT_TIME_RE = /^(?<place>.*?)\s+(?:at|to|@|в)\s*(?<time>[0-9][0-9.:]*\s*(?:am|pm)?)\s*$/i;
const TRAILING_TIME_RE = /^(?<place>.*?\S)\s+(?<time>\d{1,2}[.:]\d{2}\s*(?:am|pm)?)\s*$/i;
const AT_ANY_RE = /^(?<place>.*?)\s+at\s+(?<time>\S+)\s*$/i;
const TIME_RE = /^(?<h>\d{1,2})[.:](?<m>\d{2})\s*(?<ampm>am|pm)?$/i;

const WEEKDAYS = "понедельник|вторник|среда|четверг|пятница|суббота|воскресенье|monday|tuesday|wednesday|thursday|friday|saturday|sunday";
const MONTHS = "января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря";
const IGNORE_RES = [
  /^(сегодня|вчера|today|yesterday)$/i,
  /^(далее|дальше|next|продолжение|ок|ok|спасибо|thanks|thank you)[.!]*$/i,
  new RegExp(`^(${WEEKDAYS})$`, "i"),
  /^\d{1,2}[./]\d{1,2}[./]\d{2,4}$/,
  new RegExp(`^\\d{1,2}\\s+(${MONTHS})(\\s+\\d{4})?(\\s*г\\.?)?$`, "i"),
  /^(сообщение удалено|this message was deleted|вы удалили это сообщение)\.?$/i,
  /^<.*>$/,
];
const CONTINUE_RE = /^(далее|дальше|next|продолжение)/i;
const EDITED_RE = /^(изменено|edited|ред\.)(\s+\d{1,2}:\d{2})?$/i;
const EDITED_SUFFIX_RE = /\s*(изменено|edited)\s*\d{1,2}:\d{2}\s*$/i;
const BARE_TIME_RE = /^\d{1,2}:\d{2}(\s*[ap]\.?m\.?)?$/i;
const NAME_LINE_RE = /^[A-Za-zА-Яа-яЁё][A-Za-zА-Яа-яЁё'’\- ]{0,40}:?$/;
// \b в JavaScript не знает кириллицу, поэтому границы слова — через просмотр по сторонам
const NAME_SPLIT_RE = /\s*(?:,|&|\+|(?<![\p{L}\p{N}_])(?:and|и)(?![\p{L}\p{N}_]))\s*/iu;
const SELF_WORDS = new Set(["me", "myself", "меня", "я"]);
const JUNK_RE = /[\p{So}\p{Sk}\p{Cs}\p{Co}\u200b-\u200f\ufe0f\u2060\ufeff]/gu;
const LINES_RE = /\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/;

export function fmtTime(m) {
  if (m === null || m === undefined) return "??:??";
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

export function parseTime(value) {
  const m = TIME_RE.exec(value.trim());
  if (!m) return [null, `не похоже на время: «${value}»`];
  let h = parseInt(m.groups.h, 10);
  const mi = parseInt(m.groups.m, 10);
  const ap = (m.groups.ampm || "").toLowerCase();
  if (ap === "pm" && h < 12) h += 12;
  else if (ap === "am" && h === 12) h = 0;
  if (h > 23 || mi > 59) return [null, `некорректное время «${value}»`];
  const total = h * 60 + mi;
  if (total < DAY_START || total > DAY_END) {
    return [null, `время ${fmtTime(total)} вне диапазона ${fmtTime(DAY_START)}–${fmtTime(DAY_END)}`];
  }
  return [total, null];
}

export const normalizeText = (s) => s.replace(/\s+/g, " ").trim();
export const normKey = (s) => normalizeText(s || "").toLowerCase();

function stripChars(s, chars) {
  let a = 0, b = s.length;
  while (a < b && chars.includes(s[a])) a++;
  while (b > a && chars.includes(s[b - 1])) b--;
  return s.slice(a, b);
}

/** maps.app.goo.gl/XYZ?g_st=ic и ?g_st=iw — одно место; у длинных ссылок место — это координаты. */
export function canonicalLink(link) {
  if (!/goo\.gl/i.test(link)) {
    const [c] = coordsFromUrl(link);
    if (c) return `geo:${c[0].toFixed(5)},${c[1].toFixed(5)}`;
    if (/[?&](q|query|destination|daddr)=/i.test(link)) return link;
  }
  return link.split("?")[0].split("#")[0].replace(/\/+$/, "");
}

export const locationKey = (place, link) => (link ? `link:${canonicalLink(link)}` : `name:${normKey(place)}`);

export function prettyPlace(place) {
  const p = stripChars(normalizeText(place), " ,.;-");
  return p.split(" ").map((w) => {
    const c = w.slice(0, 1);
    return c !== c.toUpperCase() && c === c.toLowerCase() ? c.toUpperCase() + w.slice(1) : w;
  }).join(" ");
}

export function cleanLine(line) {
  return normalizeText(line.replace(JUNK_RE, " ")).replace(EDITED_SUFFIX_RE, "").trim();
}

function normalizeLink(url) {
  const u = url.replace(/[.,;)]+$/, "");
  return u.toLowerCase().startsWith("http") ? u : "https://" + u;
}

export class NameBook {
  constructor(trainers) {
    const t = trainers || {};
    this.hasList = Object.keys(t).length > 0;
    this.alias = new Map();
    for (const [name, aliases] of Object.entries(t)) {
      for (const a of [name, ...(aliases || [])]) this.alias.set(normKey(a), name);
    }
  }

  resolve(raw) {
    const key = normKey(raw);
    if (this.alias.has(key)) return [this.alias.get(key), true];
    const first = key.split(" ")[0];
    if (this.alias.has(first)) return [this.alias.get(first), true];
    const name = normalizeText(raw);
    return [name ? name[0].toUpperCase() + name.slice(1) : name, !this.hasList];
  }
}

function splitPlaceTime(rest) {
  let m = AT_TIME_RE.exec(rest);
  if (m && m.groups.place.trim()) return [m.groups.place, m.groups.time];
  m = TRAILING_TIME_RE.exec(rest);
  if (m) return [m.groups.place, m.groups.time];
  m = AT_ANY_RE.exec(rest);
  if (m) return [m.groups.place, m.groups.time];
  return [rest, null];
}

export function parse(text, trainers = {}) {
  const book = new NameBook(trainers);
  const warnings = [];
  const warn = (level, t, line = null) => warnings.push({ level, text: t, line });
  const stops = [];
  const known = new Map();

  let message = 0;
  let author = null;
  let current = [];
  let pendingBreak = false;
  let lastPlaceStop = null;
  const newMessage = (a) => {
    message += 1;
    author = a;
    current = [];
    pendingBreak = false;
    lastPlaceStop = null;
  };

  const lines = text.split(LINES_RE);
  for (let i = 0; i < lines.length; i++) {
    const lineno = i + 1;
    const raw = lines[i];
    let line = cleanLine(raw);
    if (!line) continue;

    const m = PREFIX_BRACKET_RE.exec(line) || PREFIX_DASH_RE.exec(line);
    if (m) {
      newMessage(book.resolve(m.groups.author)[0]);
      line = m.groups.text.trim();
      if (!line) continue;
    }
    if (line.startsWith("@")) { pendingBreak = true; continue; }
    if (EDITED_RE.test(line) || BARE_TIME_RE.test(line)) { pendingBreak = true; continue; }
    if (IGNORE_RES.some((r) => r.test(line))) {
      if (!CONTINUE_RE.test(line)) pendingBreak = true;
      continue;
    }

    const links = (line.match(urlRe()) || []).map(normalizeLink);
    const rest = stripChars(normalizeText(line.replace(urlRe(), " ")), " -–:");
    if (links.length && !rest) {
      if (!lastPlaceStop) warn("warning", `Ссылка без строки с местом: ${links[0]}`, lineno);
      else if (lastPlaceStop.link && canonicalLink(lastPlaceStop.link) !== canonicalLink(links[0])) {
        warn("warning", `Вторая ссылка для «${lastPlaceStop.place}» (строка ${lastPlaceStop.line}) — оставлена первая`, lineno);
      } else lastPlaceStop.link = links[0];
      continue;
    }
    const lineLink = links.length ? links[0] : null;
    line = rest;
    if (pendingBreak) newMessage(author);

    const pm = PICKUP_RE.exec(line);
    const gm = GOTO_RE.exec(line);
    if (pm) {
      const [place, timeRaw] = splitPlaceTime(pm.groups.rest);
      const names = [];
      for (const part of pm.groups.who.split(NAME_SPLIT_RE).filter((p) => p && p.trim())) {
        if (SELF_WORDS.has(part.trim().toLowerCase())) {
          if (!author) warn("warning", `«Pick up ${part}» — неизвестно, кто автор`, lineno);
          else names.push(author);
          continue;
        }
        const [name] = book.resolve(part);
        if (!known.has(name)) known.set(name, true);
        names.push(name);
      }
      if (!names.length) continue;
      current = names;
      lastPlaceStop = makeStop("pickup", place, timeRaw, lineno, names, lineLink, message, warn);
      stops.push(lastPlaceStop);
    } else if (gm || GOTO_BARE_RE.test(line)) {
      const [place, timeRaw] = gm ? splitPlaceTime(gm.groups.rest) : ["", null];
      if (!place.trim()) { warn("error", "«Go to» без места", lineno); continue; }
      const who = current.length ? current : author ? [author] : [];
      if (!who.length) { warn("warning", `«${line}»: не понятно, к какому тренеру относится`, lineno); continue; }
      lastPlaceStop = makeStop("goto", place, timeRaw, lineno, [...who], lineLink, message, warn);
      stops.push(lastPlaceStop);
    } else if (NAME_LINE_RE.test(line) && line.split(/\s+/).length <= 3 && !/^(pick|go)\b/i.test(line)) {
      const [name, isKnown] = book.resolve(line.replace(/:+$/, ""));
      if (isKnown && book.hasList) newMessage(name);
      else warn("warning", `Строка не распознана: «${line}»`, lineno);
    } else warn("warning", `Строка не распознана: «${line}»`, lineno);
  }

  shareLinks(stops);
  const routes = buildRoutes(stops, known, warn);
  warnings.sort((a, b) => (a.line || 0) - (b.line || 0));
  return { trainers: routes, warnings, trips: routes.flatMap((r) => r.trips) };
}

function makeStop(kind, placeSrc, timeRaw, line, trainers, link, message, warn) {
  const place = prettyPlace(placeSrc);
  const verb = kind === "pickup" ? "Pick up" : "Go to";
  let time = null;
  if (timeRaw === null) {
    const tail = kind === "pickup" ? "рейс не будет распределён" : "водителю уйдёт как есть";
    warn(kind === "pickup" ? "error" : "info", `Неполная строка: «${verb} … ${place}» без времени — ${tail}`, line);
  } else {
    let err;
    [time, err] = parseTime(timeRaw);
    if (err) warn("error", `${verb} ${place}: ${err}`, line);
  }
  return {
    kind, place, placeKey: normKey(place), time, line, trainers, link, message,
    placeRaw: stripChars(normalizeText(placeSrc), " ,.;-"), timeRaw: (timeRaw || "").trim() || null,
  };
}

function shareLinks(stops) {
  const byName = new Map();
  for (const s of stops) if (s.link && !byName.has(s.placeKey)) byName.set(s.placeKey, s.link);
  for (const s of stops) if (!s.link && byName.has(s.placeKey)) s.link = byName.get(s.placeKey);
}

function buildRoutes(stops, known, warn) {
  const versions = new Map();
  const lastSeen = new Map();
  stops.forEach((s, idx) => {
    for (const name of s.trainers) {
      if (!versions.has(name)) versions.set(name, []);
      const vs = versions.get(name);
      let startNew = !vs.length;
      if (!startNew && s.kind === "pickup") {
        const cur = vs[vs.length - 1];
        const lastStop = cur[cur.length - 1];
        const prev = lastSeen.get(name);
        let between = false;
        for (let k = prev + 1; k < idx; k++) if (!stops[k].trainers.includes(name)) between = true;
        const lastPickup = [...cur].reverse().find((x) => x.kind === "pickup");
        const wentBack = s.time !== null && lastPickup && lastPickup.time !== null && s.time <= lastPickup.time;
        startNew = s.message !== lastStop.message || between || wentBack;
      }
      if (startNew) vs.push([]);
      vs[vs.length - 1].push(s);
      lastSeen.set(name, idx);
    }
  });

  const routes = [];
  for (const [name, vs] of versions) {
    const last = vs[vs.length - 1];
    for (const old of vs.slice(0, -1)) {
      warn("info", `${name}: маршрут прислан повторно (строка ${last[0].line}) — взята последняя версия, ` +
        `старая (строка ${old[0].line}) отброшена`, last[0].line);
    }
    routes.push({ name, known: known.get(name) ?? true, trips: makeTrips(name, last, warn) });
  }
  const first = (r) => Math.min(1e6, ...r.trips.filter((t) => t.dep !== null).map((t) => t.dep));
  return routes.sort((a, b) => first(a) - first(b));
}

function makeTrips(name, stops, warn) {
  const trips = [];
  let pending = null;
  for (const s of stops) {
    if (s.kind === "pickup") {
      if (pending) warn("warning", `${name}: после «Pick up … ${pending.place}» нет «Go to» — забор пропущен`, pending.line);
      pending = s;
      continue;
    }
    if (!pending) { warn("warning", `${name}: «Go to ${s.place}» без предшествующего «Pick up»`, s.line); continue; }
    const t = {
      id: `${name}#${trips.length + 1}`, trainer: name,
      from: pending.place, fromLink: pending.link, fromKey: locationKey(pending.place, pending.link), dep: pending.time,
      to: s.place, toLink: s.link, toKey: locationKey(s.place, s.link), arr: s.time,
      estimated: false, lines: [pending.line, s.line],
      fromRaw: pending.placeRaw, depRaw: pending.timeRaw, toRaw: s.placeRaw, arrRaw: s.timeRaw,
    };
    if (t.dep !== null && t.arr !== null && t.arr <= t.dep) {
      warn("error", `${name}: прибытие в ${s.place} ${fmtTime(t.arr)} не позже выезда ${fmtTime(t.dep)}`, s.line);
      t.arr = null;
    }
    trips.push(t);
    pending = null;
  }
  if (pending) warn("warning", `${name}: «Pick up … ${pending.place}» без «Go to» — пункт назначения неизвестен`, pending.line);

  for (let i = 0; i + 1 < trips.length; i++) {
    const a = trips[i], b = trips[i + 1];
    if (a.toKey !== b.fromKey && normKey(a.to) !== normKey(b.from)) {
      warn("warning", `${name}: высадка в «${a.to}», а следующий забор из «${b.from}»`, b.lines[0]);
    }
    if (a.arr !== null && b.dep !== null && b.dep < a.arr) {
      warn("error", `${name}: конфликт времени — забор ${fmtTime(b.dep)} раньше прибытия ${fmtTime(a.arr)}`, b.lines[0]);
    }
    if (a.dep !== null && b.dep !== null && b.dep <= a.dep) {
      warn("error", `${name}: рейсы идут не по порядку (${fmtTime(a.dep)} → ${fmtTime(b.dep)})`, b.lines[0]);
    }
  }
  return trips;
}
