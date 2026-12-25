import { emptyBook } from "./travel.js";
import { canonicalLink, normKey } from "./parser.js";
import { coordsFromInput, inUAE } from "./coords.js";

const $ = (id) => document.getElementById(id);
const src = $("src");
const COLORS = ["#0b6bcb", "#157f3c", "#b54708", "#7a3fc6", "#c0262d", "#0e7c86", "#a1407a", "#4b5d74"];
const SAMPLE = `Pick up Nina from Marina at 8.30
https://www.google.com/maps/@25.0805,55.1403,17z
Go to Dubai Mall at 9.10
https://www.google.com/maps/@25.1972,55.2744,17z
Pick up Nina from Dubai Mall at 10.00
Go to Marina

Pick up Max from Festival City at 9:00
https://www.google.com/maps/@25.2220,55.3520,17z
Go to Mirdif at 9:35
https://www.google.com/maps/@25.2200,55.4200,17z
Pick up Max from Mirdif at 10:30
Go to Festival City`;

// ---------- память браузера
const store = {
  get(k) { try { return localStorage.getItem("proswim." + k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem("proswim." + k, v); return true; } catch { return false; } },
};
const isObj = (x) => x && typeof x === "object" && !Array.isArray(x);

/** Чужой или испорченный файл не должен сломать страницу: берём только то, что похоже на данные. */
function cleanBook(raw) {
  const b = emptyBook();
  if (!isObj(raw)) return b;
  if (isObj(raw.trainers)) for (const [k, v] of Object.entries(raw.trainers)) b.trainers[k] = Array.isArray(v) ? v.map(String) : [];
  for (const part of ["places", "links"]) if (isObj(raw[part])) {
    for (const [k, c] of Object.entries(raw[part])) if (Array.isArray(c) && inUAE(c.map(Number))) b[part][k] = [Number(c[0]), Number(c[1])];
  }
  if (Array.isArray(raw.learned)) b.learned = raw.learned.filter((r) => Array.isArray(r) && r.length === 5 && Number.isFinite(r[2]) && r[3] > 0 && r[3] <= 180);
  if (isObj(raw.matrix)) for (const [k, v] of Object.entries(raw.matrix)) if (Number.isFinite(v) && v > 0) b.matrix[k] = v;
  return b;
}
let book = emptyBook();
try { book = cleanBook(JSON.parse(store.get("book") || "null")); } catch { /* пустая память */ }

function saveBook() {
  if (!store.set("book", JSON.stringify(book))) toast("Браузер не сохраняет данные: не открывайте страницу в режиме инкогнито");
  const n = Object.keys(book.places).length, t = Object.keys(book.trainers).length;
  $("bookInfo").textContent = n || t ? `Известно мест: ${n}, тренеров: ${t}.` : "Пока пусто. Загрузите файл «места.json», который вам прислали.";
}

// ---------- мелочи
function plural(n, one, few, many) {
  const a = n % 10, b = n % 100;
  return a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 12 || b > 14) ? few : many;
}
const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const drv = (k) => `${k} ${plural(k, "водитель", "водителя", "водителей")}`;
const waLink = (text) => "https://wa.me/?text=" + encodeURIComponent(text);
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
function toast(text) {
  $("toast").textContent = text;
  $("toast").classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => $("toast").classList.remove("show"), 2600);
}
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch {
    const ta = el("textarea");
    ta.value = text;
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  }
}
function autosize(ta) {
  ta.style.height = "auto";
  ta.style.height = ta.scrollHeight + 2 + "px";
}
function setStatus(text, isError = false) {
  $("status").textContent = text;
  $("status").classList.toggle("error", isError);
}
const markStale = () => { $("stale").hidden = $("results").hidden; };

// ---------- ввод
src.value = store.get("src") || "";
$("driverCount").value = store.get("driverCount") || "4";
let names = [];
try { names = JSON.parse(store.get("names") || "[]").map(String); } catch { names = []; }

const driverCount = () => Math.max(1, Math.min(12, parseInt($("driverCount").value, 10) || 1));
function updateLineCount() {
  const lines = src.value.split("\n").filter((l) => l.trim()).length;
  const picks = (src.value.match(/pick\s*-?\s*up/gi) || []).length;
  $("lineCount").textContent = lines ? `Строк: ${lines} · строк «Pick up»: ${picks}` : "Пусто";
}
function setText(v) {
  src.value = v;
  store.set("src", v);
  updateLineCount();
  markStale();
}
function renderDriverFields() {
  $("driverNames").replaceChildren(...Array.from({ length: driverCount() }, (_, i) => {
    const label = el("label", "field");
    const input = el("input");
    input.type = "text";
    input.placeholder = "Имя в WhatsApp";
    input.value = names[i] || "";
    input.addEventListener("input", () => {
      while (names.length < i) names.push("");
      names[i] = input.value;
      store.set("names", JSON.stringify(names));
      markStale();
    });
    label.append(el("span", "", `Водитель ${i + 1}`), input);
    return label;
  }));
}
/** Имена должны различаться, иначе два водителя сольются в одного. */
function driverNames() {
  const used = new Set();
  return Array.from({ length: driverCount() }, (_, i) => {
    const base = (names[i] || "").trim().replace(/^@/, "") || `Водитель ${i + 1}`;
    let name = base;
    for (let k = 2; used.has(name); k++) name = `${base} (${k})`;
    used.add(name);
    return name;
  });
}

// ---------- расчёт
let worker = null;
function runPlan(input) {
  return new Promise((resolve, reject) => {
    if (worker) worker.terminate();
    worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }) => {
      if (data.stage) setStatus(data.stage);
      else if (data.error) reject(new Error(data.error));
      else resolve(data.result);
    };
    worker.onerror = () => reject(new Error("браузер не смог запустить расчёт, обновите его до новой версии"));
    worker.postMessage(input);
  });
}
function tomorrow() {                                     // по времени Дубая
  return new Date(Date.now() + 4 * 3600e3 + 24 * 3600e3).toISOString().slice(0, 10);
}
async function calculate() {
  if ($("calc").disabled) return;
  if (!src.value.trim()) { setStatus("Сначала вставьте сообщения тренеров.", true); src.focus(); return; }
  const btn = $("calc");
  btn.disabled = $("recalc").disabled = true;
  btn.classList.add("loading");
  btn.querySelector(".label").textContent = "Считаю…";
  const drivers = driverNames();
  try {
    const data = await runPlan({ text: src.value, drivers, book, day: tomorrow() });
    book = data.book;
    saveBook();
    if (!data.summary.trips) {
      $("results").hidden = true;
      renderNewPlaces({ unknown: [], by_name: [] });
      setStatus("Не нашёл ни одной поездки. Проверьте, что в тексте есть строки «Pick up … from … at …» и «Go to …».", true);
      return;
    }
    render(data, drivers);
    setStatus("");
    (data.places.unknown.length ? $("newPlaces") : $("results")).scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (err) {
    setStatus("Не получилось: " + err.message, true);
  } finally {
    btn.disabled = $("recalc").disabled = false;
    btn.classList.remove("loading");
    btn.querySelector(".label").textContent = "Рассчитать маршруты";
  }
}

// ---------- новые места
function renderNewPlaces({ unknown, by_name }) {
  const items = [...unknown.map((p) => ({ ...p, unknown: true })), ...by_name];
  $("newPlaces").hidden = !items.length;
  $("newCount").textContent = items.length;
  $("newList").replaceChildren(...items.map((p) => {
    const li = el("li");
    const a = el("a", "", "Открыть в картах");
    a.href = p.link && /^https?:\/\//i.test(p.link) ? p.link : "https://www.google.com/maps/search/" + encodeURIComponent(p.name + " Dubai");
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    const input = el("input");
    input.type = "text";
    input.placeholder = "25.19720, 55.27440 или адрес страницы карты";
    input.setAttribute("aria-label", `Координаты: ${p.name}`);
    input.addEventListener("input", () => input.classList.remove("bad"));
    input._place = p;
    li.append(el("b", "", p.name), a, input);
    if (!p.unknown) li.append(el("span", "hint", "Место с таким названием уже есть, но ссылка новая. Сейчас взяты прежние координаты. Если место другое, укажите новые."));
    return li;
  }));
}
function saveNewPlaces() {
  let bad = 0, saved = 0;
  for (const input of $("newList").querySelectorAll("input")) {
    const v = input.value.trim(), p = input._place;
    const c = v ? coordsFromInput(v) : null;
    if (v && !c) { input.classList.add("bad"); bad++; continue; }
    if (c) saved++;
    const use = c || (!p.unknown && book.places[normKey(p.name)]);     // пусто — «то же место»
    if (!use) continue;
    if (p.link) book.links[canonicalLink(p.link)] = use;
    book.places[normKey(p.name)] = use;
  }
  saveBook();
  if (bad) { toast("Не понял координаты в красном поле. Короткая ссылка не подойдёт, нужны числа или длинный адрес"); return; }
  if (saved) toast(`Сохранено мест: ${saved}`);
  calculate();
}

// ---------- результат
const WA_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2zm0 18.2a8.2 8.2 0 0 1-4.2-1.1l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8s-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.3-.4.3-.4.7-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.8 11.9 11.9 0 0 0 4.6 4c1.7.7 2.4.8 3.2.7.5-.1 1.5-.6 1.7-1.2s.2-1.1.2-1.2-.2-.2-.4-.3z"/></svg>';

function block(title, text, { meta = "", color = null, empty = false, wa = true } = {}) {
  const box = el("div", "block" + (empty ? " empty" : ""));
  const head = el("div", "block-head");
  if (color) {
    const av = el("span", "avatar", (title.trim()[0] || "?").toUpperCase());
    av.style.background = color;
    head.append(av);
  }
  const tt = el("div", "block-title");
  tt.append(el("h3", "", title));
  if (meta) tt.append(el("div", "meta", meta));
  const ta = el("textarea");
  ta.value = text;
  ta.spellcheck = false;
  ta.setAttribute("aria-label", title);
  const btns = el("div", "block-btns");
  const btn = el("button", "btn copy", "Копировать");
  btn.type = "button";
  btn.addEventListener("click", async () => {
    if (!(await copyText(ta.value))) { toast("Не удалось скопировать — выделите текст вручную"); return; }
    btn.textContent = "Скопировано ✓";
    btn.classList.add("done");
    setTimeout(() => { btn.textContent = "Копировать"; btn.classList.remove("done"); }, 1800);
  });
  btns.append(btn);
  let link = null;
  if (wa && !empty) {
    link = el("a", "btn wa");
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.href = waLink(text);
    link.innerHTML = WA_ICON + "<span>WhatsApp</span>";
    btns.append(link);
  }
  ta.addEventListener("input", () => { autosize(ta); if (link) link.href = waLink(ta.value); });
  head.append(tt, btns);
  box.append(head, ta);
  return box;
}

function renderStats(data) {
  const s = data.summary, sol = data.solution, un = sol.unassigned.length;
  const tiles = [
    [s.trainers, plural(s.trainers, "тренер", "тренера", "тренеров"), "", true],
    [s.trips, plural(s.trips, "поездка", "поездки", "поездок"), "", true],
    [`${s.assigned} из ${s.trips}`, "с водителем", un ? "bad" : "good", true],
    [data.taxi.length, "на такси", "bad"],
    [sol.changes.length, plural(sol.changes.length, "смена водителя", "смены водителя", "смен водителя"), "warn"],
    [sol.tight.length, "впритык (< 10 мин)", "warn"],
    [sol.pooled.length, "вместе домой", "good"],
  ].filter((t) => t[3] || t[0]);
  $("stats").replaceChildren(...tiles.map(([num, cap, cls]) => {
    const d = el("div", "stat " + cls);
    d.append(el("div", "num", num), el("div", "cap", cap));
    return d;
  }));
}

function renderTaxi(data) {
  const n = data.taxi.length, p = data.driver_plan;
  $("taxi").hidden = !n;
  if (!n) return;
  $("taxiCount").textContent = n;
  const need = $("taxiNeed");
  need.replaceChildren("💰 Такси ≈ ", el("b", "", `${data.taxi_total_aed} AED`), ` — ${n} ${plural(n, "поездка", "поездки", "поездок")}`,
    p.no_taxi ? ` · без такси нужно ${drv(p.no_taxi)} (+${p.no_taxi - p.current})` : " · даже с дополнительными водителями часть поездок не успеть");
  $("taxiList").replaceChildren(...data.taxi.map((t) => {
    const li = el("li");
    li.append(el("b", "", t.trainer), el("span", "", `${t.dep} ${t.from} → ${t.arr} ${t.to}`), el("span", "muted", `${t.minutes} мин · ~${t.aed} AED`));
    if (t.shift) li.append(el("div", "shift-hint", `💡 Можно без такси: ${t.shift.text}. Спросите тренера.`));
    return li;
  }));
  $("taxiBlock").replaceChildren(block("Сообщение про такси", data.taxi_text, { meta: "можно отправить тренерам" }));
}

function selectLine(n) {
  $("step1").classList.remove("folded");
  const lines = src.value.split("\n");
  const start = lines.slice(0, n - 1).reduce((s, l) => s + l.length + 1, 0);
  src.scrollIntoView({ behavior: "smooth", block: "center" });
  src.focus({ preventScroll: true });
  src.setSelectionRange(start, start + (lines[n - 1] || "").length);
  src.scrollTop = Math.max(0, (n - 4) * (parseFloat(getComputedStyle(src).lineHeight) || 21));
}

function renderWarnings(all) {
  const shown = all.filter((w) => w.level !== "info");
  $("warnings").replaceChildren();
  if (!shown.length) return;
  const errors = shown.filter((w) => w.level === "error").length;
  const det = el("details", "warnings");
  det.open = true;
  const ul = el("ul");
  for (const w of shown) {
    const li = el("li");
    li.append(el("span", "tag " + w.level, w.level === "error" ? "ошибка" : "внимание"), el("span", "line-no", w.line ? `строка ${w.line}` : ""), el("span", "", w.text));
    if (w.line) { li.classList.add("clickable"); li.addEventListener("click", () => selectLine(w.line)); }
    ul.append(li);
  }
  det.append(el("summary", "", `Проверьте текст: ${shown.length} ${plural(shown.length, "замечание", "замечания", "замечаний")}` + (errors ? ` (из них ошибок: ${errors})` : "")),
    el("p", "muted", "Нажмите на замечание — строка выделится в тексте. Исправьте и рассчитайте ещё раз."), ul);
  $("warnings").append(det);
}

function render(data, drivers) {
  const sol = data.solution, p = data.driver_plan;
  $("results").hidden = false;
  $("stale").hidden = true;
  $("mapFail").hidden = !data.places.map_failed;
  renderNewPlaces(data.places);
  renderStats(data);
  renderWarnings(data.warnings);
  renderTaxi(data);
  $("driverRec").hidden = p.enough >= p.current;
  $("driverRec").textContent = `Хватило бы и меньше: ${drv(p.enough)}${data.taxi.length ? " — такси столько же" : ", без такси"}. Если зовёте ${p.current}, работа распределена между всеми, насколько позволяет расписание.`;

  const colorOf = {};
  drivers.forEach((d, i) => (colorOf[d] = COLORS[i % COLORS.length]));
  $("drivers-out").style.setProperty("--cols", drivers.length > 6 ? 4 : drivers.length);
  $("drivers-out").replaceChildren(...data.drivers.map((d) => {
    const legs = sol.legs[d.title];
    const n = legs.reduce((a, l) => a + l.trip_ids.length, 0);
    return block(d.title, d.text, {
      meta: n ? `${n} ${plural(n, "поездка", "поездки", "поездок")} · ${hhmm(legs[0].dep)}–${hhmm(legs[legs.length - 1].arr)}` : "свободен",
      color: colorOf[d.title], empty: !n,
    });
  }));
  $("trainers-out").replaceChildren(...data.trainers.map((t) => {
    const trips = data.parsed.trainers.find((x) => x.name === t.title).trips;
    const ds = [...new Set(trips.map((x) => sol.assignment[x.id]).filter(Boolean))];
    const some = trips.some((x) => !sol.assignment[x.id]);
    return block(t.title, t.text, { meta: (ds.length ? "водитель: " + ds.join(" → ") : "без водителя") + (some && ds.length ? " · часть на такси" : ""), color: ds.length === 1 ? colorOf[ds[0]] : "#8a94a6" });
  }));
  $("manager").replaceChildren(block("Сводка для менеджера", data.manager, { meta: "для себя, в группу не отправлять", wa: false }));
  $("cnt-drivers").textContent = data.drivers.length;
  $("cnt-trainers").textContent = data.trainers.length;
  $("step1Summary").textContent = `${data.summary.trainers} ${plural(data.summary.trainers, "тренер", "тренера", "тренеров")} в расчёте: ${data.trainers.map((t) => t.title).join(", ")}`;
  $("step2Summary").textContent = `${drv(drivers.length)}: ${drivers.join(", ")}`;
  for (const id of ["step1", "step2"]) $(id).classList.add("folded");
  showTab("drivers");
}

function showTab(name) {
  document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.dataset.tab === name));
  document.querySelectorAll(".tab-panel").forEach((x) => (x.hidden = x.dataset.panel !== name));
  document.querySelectorAll("#results .block textarea").forEach((ta) => { if (ta.offsetParent) autosize(ta); });
}

// ---------- файл мест
function mergeBook(add) {
  Object.assign(book.trainers, add.trainers);
  Object.assign(book.places, add.places);
  Object.assign(book.links, add.links);
  Object.assign(book.matrix, add.matrix);
  const have = new Set(book.learned.map((r) => [r[0], r[1], r[2], r[4]].join("|")));
  book.learned.push(...add.learned.filter((r) => !have.has([r[0], r[1], r[2], r[4]].join("|"))));
}
$("importBook").addEventListener("click", () => $("bookFile").click());
$("bookFile").addEventListener("change", async () => {
  const f = $("bookFile").files[0];
  $("bookFile").value = "";
  if (!f) return;
  try {
    const add = cleanBook(JSON.parse(await f.text()));
    if (!Object.keys(add.places).length && !Object.keys(add.trainers).length) throw new Error();
    mergeBook(add);
    saveBook();
    toast("Места и тренеры загружены");
    markStale();
  } catch { toast("Это не файл мест. Нужен «места.json»"); }
});
$("exportBook").addEventListener("click", () => {
  const a = el("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(book, null, 1)], { type: "application/json" }));
  a.download = "места.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
});

// ---------- кнопки
src.addEventListener("input", () => { store.set("src", src.value); updateLineCount(); markStale(); });
src.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) calculate(); });
$("driverCount").addEventListener("input", () => { store.set("driverCount", $("driverCount").value); renderDriverFields(); markStale(); });
$("calc").addEventListener("click", calculate);
$("recalc").addEventListener("click", saveNewPlaces);
$("paste").addEventListener("click", async () => {
  try {
    const t = await navigator.clipboard.readText();
    if (!t.trim()) { toast("Буфер обмена пуст"); return; }
    setText(src.value.trim() ? src.value.trimEnd() + "\n\n" + t : t);
  } catch { src.focus(); toast("Браузер не дал доступ. Нажмите в поле и вставьте вручную"); }
});
$("clear").addEventListener("click", () => {
  if (src.value && !confirm("Очистить поле с сообщениями?")) return;
  setText("");
  $("results").hidden = $("newPlaces").hidden = true;
  $("step1").classList.remove("folded");
});
$("sample").addEventListener("click", () => {
  if (src.value.trim() && !confirm("Заменить текст в поле примером?")) return;
  setText(SAMPLE);
});
document.querySelectorAll(".tab").forEach((t) => t.addEventListener("click", () => showTab(t.dataset.tab)));
const allTexts = (b) => [...$(b.dataset.target).querySelectorAll(".block:not(.empty) textarea")].map((t) => t.value).join("\n\n");
document.querySelectorAll(".copy-all").forEach((b) => b.addEventListener("click", async () => toast((await copyText(allTexts(b))) ? "Скопировано — вставьте в WhatsApp" : "Не удалось скопировать")));
document.querySelectorAll(".wa-all").forEach((b) => b.addEventListener("click", () => window.open(waLink(allTexts(b)), "_blank", "noopener")));
for (const id of ["step1", "step2"]) $(id).querySelector(".card-head").addEventListener("click", (e) => {
  if (e.target.closest("button")) return;
  if ($(id).classList.contains("folded") || e.target.closest(".fold-summary")) $(id).classList.toggle("folded");
});

updateLineCount();
renderDriverFields();
saveBook();
