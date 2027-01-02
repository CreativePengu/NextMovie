"use strict";
/* NextMovie – öffentliche Website.
   Wischen geht auch ohne Account (Malik, 2027-01-02, V18):
   Gäste dürfen Trailer gucken und wischen, ihre Entscheidungen
   stehen aber nur im Speicher dieser geöffneten Seite – nichts
   wird gespeichert, nach Schließen/Neuladen ist alles wieder
   zurückgesetzt, und die Listen (Geguckt / Noch nicht geguckt
   usw.) zeigen ohne Account eine Anmelde-Sperre. Beim ersten
   Wischen ohne Account kommt einmal pro Seitenöffnung eine
   Warnung („Listen werden nicht gespeichert") mit „Trotzdem
   fortsetzen" oder „Anmelden". Das Anmeldefenster beim Öffnen
   ist wegklickbar, wenn man nur wischen will.
   Mit Account (E-Mail + Passwort, Supabase Auth) startet jeder
   frisch mit allen Titeln offen und seine Entscheidungen stehen
   pro Nutzer in der Tabelle "decisions", per RLS nur für den
   Besitzer. Keine gemeinsame Liste, die alle verändern.
   Passwörter verwaltet Supabase Auth nur als Hash, sie
   sind für niemanden lesbar, auch nicht für den Betreiber. Der
   Betreiber bekommt pro Registrierung eine Benachrichtigung nur
   mit der E-Mail-Adresse (siehe supabase/schema.sql), niemals mit
   dem Passwort.
   Trailer: nur offizielle YouTube-Einbettung, ID über /api/trailer
   (Cloudflare Worker, src/worker.js), Deutsch Standard, Englisch umschaltbar.
   Suchleiste bei Entdecken wie bei Netflix (beim Tippen eingrenzen),
   kompakte Ansicht für Handy + PC (am PC Trefferliste rechts neben
   der Karte, Listen zweispaltig), Mini-Bilder pro Titel als
   offizielles YouTube-Vorschaubild des Trailers (i.ytimg.com,
   kein kopiertes Poster). Stand 2026-12-29, gleicher Stand wie App. */

const CFG = window.NEXTMOVIE_CONFIG || {};
const SUPABASE_URL = (CFG.SUPABASE_URL || "").replace(/\/$/, "");
const ANON_KEY = CFG.SUPABASE_ANON_KEY || "";
const HAS_SUPABASE = /^https:\/\/.+\.supabase\.co$/.test(SUPABASE_URL) && ANON_KEY.length > 30 && !ANON_KEY.startsWith("HIER");

const PLATFORMS = [
  { id: "netflix", label: "Netflix" },
  { id: "prime", label: "Prime Video" },
  { id: "disney", label: "Disney+" },
  { id: "rtlplus", label: "RTL+" },
];
const PLATFORM_LABEL = Object.fromEntries(PLATFORMS.map((p) => [p.id, p.label]));
const STATUS_LABEL = {
  offen: "Offen", will: "Noch gucken", geguckt: "Geguckt",
  nein: "Gefällt mir gar nicht", interessant: "Klingt interessant",
};

const LS = {
  decisions: "nextmovie-decisions-v1",
  platforms: "nextmovie-platforms-v1",
  extras: "nextmovie-extras-v1",
  lang: "nextmovie-trailer-lang-v1",
  session: "nextmovie-session-v1",
  trailerCache: "nextmovie-trailer-cache-v1",
  mode: "nextmovie-mode-v1",
  simpleKind: "nextmovie-simple-kind-v1",
  // v2 (V15): neuer Schlüssel, damit „Neue zuerst" für alle
  // einmal als Standard an startet, auch wenn v1 auf aus stand.
  newestFirst: "nextmovie-newest-first-v2",
  clipMode: "nextmovie-clip-mode-v1",
  // V16: youtubeId -> true/false, ob der Trailer vom Kanal
  // KinoCheck kommt (Intro wird dann übersprungen).
  kinocheckCache: "nextmovie-kinocheck-cache-v1",
};
const lsGet = (k, fallback) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : fallback; } catch { return fallback; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* voll/privat */ } };

const state = {
  titles: [],
  decisions: {}, // name -> {status, favorite}, nur aus dem eigenen Account
  activePlatforms: new Set(lsGet(LS.platforms, PLATFORMS.map((p) => p.id))),
  activeExtras: new Set(lsGet(LS.extras, [])),
  view: "wischen", // wischen | will | geguckt | fav | offen | nein | interessant
  kind: "alle",
  category: "alle",
  search: "",
  listLimit: 60,
  lang: lsGet(LS.lang, "de") === "en" ? "en" : "de",
  session: lsGet(LS.session, null),
  user: null,
  // „Später" (Malik, 2026-12-29, Korrektur): bleibt in Offen,
  // rutscht nur ans Ende der Reihe und kommt später wieder.
  // Kein Klingt-interessant-Ordner, keine gespeicherte Entscheidung.
  laterOrder: [],
  lastDecision: null,
  seed: Math.random() * 100000,
  playingListKey: null,
  trailerClosedFor: null,
  deckSearch: "", // Suchleiste bei Entdecken
  searchOpen: false, // Trefferliste unter der Suche aufgeklappt (Handy)
  pinnedName: null, // angetippter Suchtreffer steht vorn auf der Karte
  // Ansicht (Malik, 2026-12-31): Einfach = nur Plattformen, Karte,
  // drei Knöpfe und die Listen Geguckt / Noch nicht geguckt.
  // Erweitert = alles wie bisher. Standard für neue Besucher ist
  // Einfach, die Wahl bleibt gespeichert.
  mode: lsGet(LS.mode, "einfach") === "erweitert" ? "erweitert" : "einfach",
  // Serie/Film-Auswahl nur im Einfach-Modus (Malik, 2027-01-02),
  // getrennt vom Erweitert-Filter (state.kind), damit Erweitert
  // unverändert bleibt. Wahl wird auf dem Gerät gemerkt.
  simpleKind: ["serie", "film"].includes(lsGet(LS.simpleKind, "alle"))
    ? lsGet(LS.simpleKind, "alle") : "alle",
  // „Neue zuerst" (Malik, 2027-01-02, V15): Standard AN.
  // Die neuesten Filme/Serien stehen automatisch ganz oben im
  // Swipestapel (Jahr absteigend, gleiches Jahr gemischt),
  // ohne dass man einen Button drücken muss. Der Button bleibt
  // zum Ausschalten (dann wieder gemischt); die Wahl wird auf
  // dem Gerät gemerkt und gilt in Einfach + Erweitert.
  newestFirst: lsGet(LS.newestFirst, true) !== false,
  // Trailer/Short beim Wischen (Malik, 2027-01-02): „trailer" =
  // ganzer Trailer ab Anfang, „short" = zufälliger 30-Sekunden-
  // Ausschnitt aus demselben Trailer-Video. Wahl wird auf dem
  // Gerät gemerkt und gilt für die nächsten Titel weiter.
  clipMode: lsGet(LS.clipMode, "trailer") === "short" ? "short" : "trailer",
  keepName: null, // aktueller Film bleibt beim Moduswechsel vorn
};
if (state.activePlatforms.size === 0) state.activePlatforms = new Set(PLATFORMS.map((p) => p.id));

const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const displayTitle = (t) => t.germanTitle || t.name;
const decisionOf = (t) => {
  const d = state.decisions[t.name] || { status: "offen", favorite: false };
  // Alter Stand: „Klingt interessant" gibt es nicht mehr als Ordner,
  // diese Titel sind wieder offen („Später" stellt nur ans Ende).
  return d.status === "interessant" ? { status: "offen", favorite: !!d.favorite } : d;
};

let toastTimer = null;
function toast(msg) {
  const el = $("#toast");
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3200);
}

/* ---------------- Gast-Wischen ohne Account (V18) ---------------- */
/* Nur im Speicher dieser Seitenöffnung, bewusst NICHT in
   localStorage: Warnung einmal pro Öffnen, Gast-Entscheidungen
   in state.decisions (pushDecision speichert ohne Account
   nichts). Seite schließen/neu laden = alles zurückgesetzt. */
let guestWarned = false;
let pendingGuestAction = null;
function ensureGuestDialog() {
  let dlg = $("#guest-dialog");
  if (dlg) return dlg;
  dlg = document.createElement("div");
  dlg.id = "guest-dialog";
  dlg.hidden = true;
  dlg.setAttribute("role", "dialog");
  dlg.setAttribute("aria-modal", "true");
  dlg.setAttribute("aria-label", "Ohne Account wischen");
  dlg.innerHTML = `<div class="dialog-card">
      <button type="button" class="dialog-close" id="guest-close" aria-label="Schließen">✕</button>
      <h2>Ohne Account wischen?</h2>
      <p class="dialog-sub">Du bist nicht angemeldet. Du kannst trotzdem wischen, aber deine Listen werden <strong>nicht gespeichert</strong>: Sobald du die Seite schließt oder neu öffnest, ist alles wieder zurückgesetzt. Geguckt und Noch nicht geguckt gibt es nur mit Account.</p>
      <div class="guest-actions">
        <button type="button" id="guest-continue">Trotzdem fortsetzen ohne Anmelden</button>
        <button type="button" id="guest-login">Anmelden</button>
      </div>
    </div>`;
  document.body.appendChild(dlg);
  const close = () => { dlg.hidden = true; };
  $("#guest-continue").addEventListener("click", () => {
    close();
    const action = pendingGuestAction;
    pendingGuestAction = null;
    if (action) action();
  });
  $("#guest-login").addEventListener("click", () => {
    close();
    pendingGuestAction = null; // dieser Swipe wird nicht ausgeführt
    openAuth();
  });
  // X / daneben tippen: Warnung weg, dieser Swipe wird nicht
  // ausgeführt. Gezeigt wurde sie damit einmal – beim nächsten
  // Wischen kommt sie in dieser Seitenöffnung nicht nochmal.
  const cancel = () => { close(); pendingGuestAction = null; renderAll(); };
  $("#guest-close").addEventListener("click", cancel);
  dlg.addEventListener("click", (e) => { if (e.target.id === "guest-dialog") cancel(); });
  return dlg;
}
/* true = Aktion darf laufen. false = Warnung steht, Aktion
   läuft erst nach „Trotzdem fortsetzen" (oder gar nicht). */
function guestGate(action) {
  if (state.user || guestWarned) return true;
  guestWarned = true; // nur einmal pro Seitenöffnung
  pendingGuestAction = action;
  ensureGuestDialog().hidden = false;
  renderAll(); // Trailer läuft nicht hinter der Warnung weiter
  setTimeout(() => $("#guest-continue")?.focus(), 50);
  return false;
}

/* ---------------- Daten laden ---------------- */
async function loadTitles() {
  if (HAS_SUPABASE) {
    try {
      const headers = { apikey: ANON_KEY, Authorization: `Bearer ${ANON_KEY}` };
      let res = await fetch(
        `${SUPABASE_URL}/rest/v1/titles?select=id,name,german_title,kind,genre,year,platforms,extra_offers,tags,de_trailer_youtube_id,en_trailer_youtube_id,thumb_youtube_id&order=german_title.asc&limit=5000`,
        { headers },
      );
      if (!res.ok) {
        // Ältere Datenbank ohne Mini-Bild-Spalte: ohne sie weiterladen,
        // Mini-Bilder kommen dann aus dem Trailer-Zwischenspeicher.
        res = await fetch(
          `${SUPABASE_URL}/rest/v1/titles?select=id,name,german_title,kind,genre,year,platforms,extra_offers,tags,de_trailer_youtube_id,en_trailer_youtube_id&order=german_title.asc&limit=5000`,
          { headers },
        );
      }
      if (res.ok) {
        const rows = await res.json();
        if (Array.isArray(rows) && rows.length > 0) {
          return rows.map((r) => ({
            id: r.id, name: r.name, germanTitle: r.german_title || r.name, kind: r.kind,
            genre: r.genre, year: r.year, platforms: r.platforms || [],
            extras: r.extra_offers || { channels: [], services: [], free: [], rent: null, buy: null },
            tags: r.tags || [], deTrailer: r.de_trailer_youtube_id, enTrailer: r.en_trailer_youtube_id,
            thumbYoutubeId: r.thumb_youtube_id || r.de_trailer_youtube_id || r.en_trailer_youtube_id || null,
          }));
        }
      }
    } catch { /* fällt auf eingebauten Katalog zurück */ }
  }
  const res = await fetch("data/titles.json");
  const data = await res.json();
  return data.titles;
}

/* ---------------- Account (Supabase Auth per REST) ---------------- */
async function authFetch(path, options = {}) {
  const res = await fetch(`${SUPABASE_URL}/auth/v1/${path}`, {
    ...options,
    headers: { apikey: ANON_KEY, "Content-Type": "application/json", ...(options.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.msg || data.error_description || data.message || `Fehler ${res.status}`);
  return data;
}
function saveSession(data) {
  if (data && data.access_token) {
    state.session = { access_token: data.access_token, refresh_token: data.refresh_token, expires_at: Date.now() + (data.expires_in || 3600) * 1000 };
    state.user = data.user || state.user;
    lsSet(LS.session, state.session);
  }
}
async function ensureFreshSession() {
  if (!state.session) return false;
  if (Date.now() < state.session.expires_at - 60000) return true;
  try {
    const data = await authFetch("token?grant_type=refresh_token", {
      method: "POST", body: JSON.stringify({ refresh_token: state.session.refresh_token }),
    });
    saveSession(data);
    return true;
  } catch {
    state.session = null; state.user = null; lsSet(LS.session, null);
    return false;
  }
}
async function loadUserAndDecisions() {
  if (!HAS_SUPABASE || !(await ensureFreshSession())) {
    state.user = null;
    state.decisions = {};
    renderAccount();
    openAuth();
    renderAll();
    return;
  }
  try {
    state.user = await authFetch("user", { headers: { Authorization: `Bearer ${state.session.access_token}` } });
    const res = await fetch(`${SUPABASE_URL}/rest/v1/decisions?select=title_id,status,favorite&limit=5000`, {
      headers: { apikey: ANON_KEY, Authorization: `Bearer ${state.session.access_token}` },
    });
    if (res.ok) {
      const rows = await res.json();
      const byId = new Map(state.titles.map((t) => [t.id, t]));
      const remote = {};
      for (const r of rows) {
        const t = byId.get(r.title_id);
        if (t) remote[t.name] = { status: r.status, favorite: !!r.favorite };
      }
      // Nur die eigenen Entscheidungen aus dem Account. Neuer Account
      // = keine Einträge = alles offen (frischer Start).
      state.decisions = remote;
    } else {
      console.error("Entscheidungen laden fehlgeschlagen:", res.status, await res.text().catch(() => ""));
      toast("Deine Listen konnten nicht geladen werden – bitte Seite neu laden.");
    }
  } catch {
    state.user = null;
    state.decisions = {};
  }
  renderAccount();
  if (!state.user) openAuth();
  renderAll();
}
async function pushDecision(title, d) {
  if (!HAS_SUPABASE || !state.user || !(await ensureFreshSession())) return;
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/decisions?on_conflict=user_id,title_id`, {
      method: "POST",
      headers: {
        apikey: ANON_KEY, Authorization: `Bearer ${state.session.access_token}`,
        "Content-Type": "application/json", Prefer: "resolution=merge-duplicates",
      },
      body: JSON.stringify({ user_id: state.user.id, title_id: title.id, status: d.status, favorite: d.favorite }),
    });
    if (!res.ok) {
      // Fehler nicht mehr still schlucken (Bug 2026-12-29: Listen
      // waren nach Ab-/Anmelden leer, weil das Speichern in der
      // Datenbank fehlschlug, ohne dass es jemand sah).
      console.error("Entscheidung speichern fehlgeschlagen:", res.status, await res.text().catch(() => ""));
      toast("Speichern hat nicht geklappt – bitte nochmal tippen.");
    }
  } catch { toast("Speichern hat nicht geklappt – bitte Internet prüfen und nochmal tippen."); }
}

/* ---------------- Filter-Logik ---------------- */
const channelKey = (id) => `c:${id}`;
const serviceKey = (id) => `s:${id}`;
function matchesExtras(t) {
  const e = t.extras || {};
  if (state.activeExtras.has("buy-rent") && (e.rent || e.buy)) return true;
  if (state.activeExtras.has("free") && (e.free || []).length) return true;
  for (const c of e.channels || []) if (state.activeExtras.has(channelKey(c.id))) return true;
  for (const s of e.services || []) if (state.activeExtras.has(serviceKey(s.id))) return true;
  return false;
}
function matchesAvailability(t) {
  if ((t.platforms || []).some((p) => state.activePlatforms.has(p))) return true;
  return matchesExtras(t);
}
function matchesKindCategory(t) {
  const kind = state.mode === "einfach" ? state.simpleKind : state.kind;
  if (kind !== "alle" && t.kind !== kind) return false;
  if (state.category === "alle") return true;
  if (state.category.startsWith("genre:")) return t.genre === state.category.slice(6);
  if (state.category.startsWith("tag:")) return (t.tags || []).includes(state.category.slice(4));
  return true;
}
const normalize = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/ß/g, "ss");
function matchesSearch(t) {
  const q = normalize(state.search.trim());
  if (!q) return true;
  const hay = normalize([t.name, t.germanTitle, t.genre, t.year, ...(t.tags || []),
    ...(t.platforms || []).map((p) => PLATFORM_LABEL[p])].join(" "));
  return q.split(/\s+/).every((w) => hay.includes(w));
}
function visibleTitles() {
  return state.titles.filter((t) => {
    const d = decisionOf(t);
    // Entschiedene Titel bleiben in ihren Listen sichtbar, auch wenn sie
    // gerade nirgends laufen. Offen/Wischen nur mit aktiver Verfügbarkeit.
    const decided = d.status !== "offen" || d.favorite;
    if (!decided && !matchesAvailability(t)) return false;
    if (decided && !matchesAvailability(t) && state.view === "wischen") return false;
    return matchesKindCategory(t) && matchesSearch(t);
  });
}
function counts() {
  const c = { will: 0, geguckt: 0, fav: 0, offen: 0, nein: 0, interessant: 0, total: 0 };
  for (const t of state.titles) {
    if (!matchesKindCategory(t)) continue;
    const d = decisionOf(t);
    if (d.status === "offen" && !d.favorite && !matchesAvailability(t)) continue;
    c.total += 1;
    if (d.favorite) c.fav += 1;
    if (d.status in c) c[d.status] += 1;
  }
  return c;
}
/* Titel-Suche wie bei Netflix: Beim Tippen grenzt sich alles sofort
   ein – „G“ zeigt zuerst alle Titel, die mit G anfangen, „GU“, „GUA“
   bis „Guardians“ immer weniger, am Ende nur noch die verfügbaren
   Guardians of the Galaxy. Rangfolge: exakter Titel, Titelanfang,
   Wortanfang im Titel, sonst irgendwo im Titel; innerhalb davon
   alphabetisch und nach Jahr, damit mehrere Teile in der richtigen
   Reihenfolge stehen (Teil 1, 2, 3 …). Deutscher + Originaltitel. */
function titleSearchScore(t, rawQuery) {
  const q = normalize(rawQuery.trim());
  if (!q) return null;
  const tokens = q.split(/\s+/).filter(Boolean);
  let best = null;
  for (const rawName of [displayTitle(t), t.name]) {
    const name = normalize(rawName);
    let score = null;
    if (name === q) score = 0;
    else if (name.startsWith(q)) score = 1;
    else {
      const words = name.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
      if (words.some((w) => w.startsWith(q))) score = 2;
      else if (tokens.length > 1 && tokens.every((tok) => words.some((w) => w.startsWith(tok)))) score = 2;
      else if (name.includes(q)) score = 3;
    }
    if (score !== null && (best === null || score < best)) best = score;
  }
  return best;
}
function searchTitlesByName(titles, query) {
  return titles
    .map((t) => ({ t, score: titleSearchScore(t, query) }))
    .filter((r) => r.score !== null)
    .sort((a, b) => a.score - b.score
      || displayTitle(a.t).localeCompare(displayTitle(b.t), "de")
      || (a.t.year ?? 9999) - (b.t.year ?? 9999))
    .map((r) => r.t);
}
const searching = () => state.deckSearch.trim().length > 0;
/* Suchtreffer: nur Titel, die mit den aktiven Plattformen/Zusatz-
   Optionen wirklich verfügbar sind – wie in der App. */
function searchResults() {
  if (!searching()) return [];
  const pool = state.titles.filter((t) => matchesAvailability(t));
  return searchTitlesByName(pool, state.deckSearch);
}
function queue() {
  if (searching()) {
    // Mit Suche: nur die Treffer, in Treffer-Reihenfolge (Teil 1, 2, 3).
    // Angetippter Treffer steht vorn, auch wenn schon entschieden.
    const results = searchResults().filter((t) => {
      const d = decisionOf(t);
      return (d.status === "offen" && !d.favorite) || t.name === state.pinnedName;
    });
    if (state.pinnedName) {
      const i = results.findIndex((t) => t.name === state.pinnedName);
      if (i > 0) results.unshift(results.splice(i, 1)[0]);
    }
    return results;
  }
  const open = visibleTitles().filter((t) => {
    const d = decisionOf(t);
    return d.status === "offen" && !d.favorite && matchesAvailability(t);
  });
  const hash = (id) => { const x = Math.sin(state.seed + id * 999.91) * 10000; return x - Math.floor(x); };
  if (state.newestFirst) {
    // Neueste zuerst: Jahr absteigend, gleiches Jahr gemischt,
    // Titel ohne Jahr ans Ende.
    open.sort((a, b) => (b.year || 0) - (a.year || 0) || hash(a.id) - hash(b.id));
  } else {
    open.sort((a, b) => hash(a.id) - hash(b.id));
  }
  if (state.laterOrder.length) {
    const pos = new Map(state.laterOrder.map((name, i) => [name, i]));
    open.sort((a, b) => (pos.get(a.name) ?? -1) - (pos.get(b.name) ?? -1));
  }
  if (state.keepName) {
    const i = open.findIndex((t) => t.name === state.keepName);
    if (i > 0) open.unshift(open.splice(i, 1)[0]);
  }
  return open;
}

/* ---------------- Trailer ---------------- */
const trailerCache = lsGet(LS.trailerCache, {});
async function fetchTrailer(title, lang) {
  const key = `${title.name}|${lang}`;
  if (trailerCache[key]) return trailerCache[key];
  const known = lang === "de" ? title.deTrailer : title.enTrailer;
  if (known) return { youtubeId: known, trailerTitle: "Trailer", language: lang };
  const params = new URLSearchParams({ name: title.name, year: title.year || "", lang });
  const res = await fetch(`api/trailer?${params}`);
  if (!res.ok) throw new Error("kein Trailer");
  const data = await res.json();
  if (!data.youtubeId) throw new Error("kein Trailer");
  trailerCache[key] = data;
  lsSet(LS.trailerCache, trailerCache);
  return data;
}
// KinoCheck-Intro überspringen (Malik, 2027-01-02, V16):
// Trailer vom Kanal KinoCheck starten direkt bei Sekunde 3,
// alle anderen normal bei Sekunde 0. Der Kanal steht weder im
// Katalog noch bei bekannten Trailer-IDs aus der Datenbank,
// deshalb wird er einmal pro Video geprüft und dann auf dem
// Gerät gemerkt: erst Hinweis aus der API-Antwort (channel /
// isKinocheck vom Worker), sonst parallel über den eigenen
// Worker-Endpunkt /api/trailer-channel und direkt über die
// YouTube-oEmbed-Angabe (author_name). Klappt keine Prüfung
// (offline, alter Worker, Zeitüberschreitung), startet der
// Trailer ehrlich normal von vorn und es wird nichts Falsches
// gemerkt – beim nächsten Mal wird erneut geprüft.
const kinocheckCache = lsGet(LS.kinocheckCache, {});
function isKinocheckName(value) {
  const norm = String(value || "").toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "");
  return norm.startsWith("kinocheck") || norm.includes("youtubecomkinocheck");
}
function rememberKinocheck(youtubeId, value) {
  kinocheckCache[youtubeId] = value;
  const keys = Object.keys(kinocheckCache);
  if (keys.length > 2000) keys.slice(0, keys.length - 2000).forEach((k) => delete kinocheckCache[k]);
  lsSet(LS.kinocheckCache, kinocheckCache);
  return value;
}
async function fetchJsonWithTimeout(url, ms) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(String(res.status));
    return await res.json();
  } finally { clearTimeout(timer); }
}
async function isKinocheckTrailer(info) {
  const youtubeId = info && info.youtubeId;
  if (!youtubeId) return false;
  if (typeof info.isKinocheck === "boolean") return rememberKinocheck(youtubeId, info.isKinocheck);
  const channelHint = info.channel || info.authorName || info.authorUrl || "";
  if (channelHint) return rememberKinocheck(youtubeId, isKinocheckName(channelHint));
  if (isKinocheckName(info.trailerTitle)) return rememberKinocheck(youtubeId, true);
  if (typeof kinocheckCache[youtubeId] === "boolean") return kinocheckCache[youtubeId];
  const viaWorker = fetchJsonWithTimeout(`api/trailer-channel?id=${encodeURIComponent(youtubeId)}`, 1800)
    .then((d) => {
      if (typeof d.isKinocheck === "boolean") return d.isKinocheck;
      if (d.channel || d.authorName || d.authorUrl) return isKinocheckName(d.channel || d.authorName || d.authorUrl);
      throw new Error("kein Kanal");
    });
  const viaOembed = fetchJsonWithTimeout(
    `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${youtubeId}`)}&format=json`, 1800)
    .then((d) => {
      if (d.author_name || d.author_url) return isKinocheckName(d.author_name || d.author_url);
      throw new Error("kein Kanal");
    });
  try {
    const value = await Promise.any([viaWorker, viaOembed]);
    return rememberKinocheck(youtubeId, value === true);
  } catch { return false; }
}
function langToggleHtml() {
  return `<span class="lang-toggle">
      <button type="button" class="lang-btn ${state.lang === "de" ? "on" : ""}" data-lang="de" aria-label="Deutscher Trailer">Deutsch</button>
      <button type="button" class="lang-btn ${state.lang === "en" ? "on" : ""}" data-lang="en" aria-label="Englischer Trailer">Englisch</button>
    </span>`;
}
// Nur iPhone/iPad: Apple schaltet jeden neuen Trailer stumm,
// deshalb blinkt dort ein Ton-Knopf als Hinweis (Malik,
// 2026-12-29). Android und PC bekommen ihn nicht.
function isIOS() {
  return /iPhone|iPad|iPod/.test(navigator.userAgent)
    || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}
function clipControlsHtml() {
  const mode = state.clipMode;
  return `<span class="clip-controls" role="group" aria-label="Trailer oder Short">
      <button type="button" class="clip-btn ${mode === "trailer" ? "on" : ""}" data-clip-mode="trailer" aria-pressed="${mode === "trailer"}" aria-label="Trailer neu laden">↻ Trailer neu laden</button>
      <button type="button" class="clip-btn ${mode === "short" ? "on" : ""}" data-clip-mode="short" aria-pressed="${mode === "short"}" aria-label="Short neu laden, anderer Ausschnitt aus dem Trailer">↻ Short neu laden</button>
    </span>`;
}
function trailerHtml(title, autoplay, hideLang, clipControls) {
  const thumbId = thumbIdOf(title);
  const short = clipControls && state.clipMode === "short";
  return `<div class="trailer-wrap" data-trailer="${esc(title.name)}">
      ${thumbId ? `<img class="trailer-thumb" src="https://i.ytimg.com/vi/${esc(thumbId)}/hqdefault.jpg" alt="" draggable="false" onerror="this.remove()">` : ""}
      <div class="trailer-msg"><span>${short ? "Short" : "Trailer"} lädt …</span></div>
    </div>
    <div class="trailer-bar">
      ${clipControls ? clipControlsHtml() : `<span class="trailer-label">Trailer: ${esc(title.name)}${title.year ? ` (${title.year})` : ""}</span>`}
      <span class="spacer"></span>
      ${isIOS() ? `<button type="button" class="lang-btn sound-blink" data-sound-on aria-label="Trailer-Ton anmachen">🔇 Ton anmachen</button>` : ""}
      ${hideLang ? "" : langToggleHtml()}
    </div>`;
}
// Zufällige Startsekunde für den Short: nicht ganz am Anfang
// (dort steht oft nur das Studio-Logo) und nicht so spät, dass
// kurze Teaser schon vorbei sind. 30 Sekunden Ausschnitt.
let lastShortStart = null;
function randomShortStart() {
  let start = 8 + Math.floor(Math.random() * 43); // 8–50
  if (lastShortStart !== null && Math.abs(start - lastShortStart) < 10) {
    start = 8 + ((start - 8 + 21) % 43); // deutlich anderer Ausschnitt
  }
  lastShortStart = start;
  return start;
}
function wireClipControls(container, title) {
  container.querySelectorAll("[data-clip-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      // Trailer/Short geht auch ohne Account (V18).
      state.clipMode = btn.dataset.clipMode === "short" ? "short" : "trailer";
      lsSet(LS.clipMode, state.clipMode);
      container.querySelectorAll("[data-clip-mode]").forEach((b) => {
        const on = b.dataset.clipMode === state.clipMode;
        b.classList.toggle("on", on);
        b.setAttribute("aria-pressed", String(on));
      });
      void mountTrailer(container, title, true, true);
    });
  });
}
async function mountTrailer(container, title, autoplay, announce) {
  const wrap = container.querySelector(".trailer-wrap");
  if (!wrap) return;
  // Nur die Wisch-Karte hat Trailer/Short-Knöpfe; in den Listen
  // bleibt es immer der ganze Trailer.
  const clipMode = container.querySelector("[data-clip-mode]") ? state.clipMode : "trailer";
  const seq = (container._mountSeq = (container._mountSeq || 0) + 1);
  try {
    const info = await fetchTrailer(title, state.lang);
    if (info.youtubeId) title.thumbYoutubeId = info.youtubeId;
    if (!document.body.contains(wrap) || container._mountSeq !== seq) return;
    // Angemeldet startet der Trailer immer automatisch, mit Ton,
    // wo der Browser es erlaubt (Malik, 2026-12-29: keine
    // Stumm-Funktion). Blockiert das Handy den Ton-Start und das
    // Video bleibt pausiert stehen (iPhone-Test), wird derselbe
    // Trailer nach kurzer Prüfung stumm neu gestartet, damit er
    // wenigstens läuft statt auf Play zu warten.
    const touchDevice = window.matchMedia("(pointer: coarse)").matches;
    // Short = anderer Ausschnitt: zufälliger Start im selben
    // Trailer-Video, 30 Sekunden lang (start/end der offiziellen
    // YouTube-Einbettung). Trailer = von vorn, außer KinoCheck.
    const shortStart = clipMode === "short" ? randomShortStart() : null;
    // KinoCheck (V16): ganzer Trailer startet bei Sekunde 3
    // (Intro übersprungen), andere Trailer normal bei 0.
    // Beim Short liegt der Zufalls-Start (8–50) ohnehin
    // hinter dem Intro, dort ändert sich nichts.
    const kinocheck = shortStart === null ? await isKinocheckTrailer(info) : false;
    if (!document.body.contains(wrap) || container._mountSeq !== seq) return;
    const clipParams = shortStart !== null
      ? `&start=${shortStart}&end=${shortStart + 30}`
      : (kinocheck ? "&start=3" : "");
    const src = `https://www.youtube-nocookie.com/embed/${info.youtubeId}?autoplay=${autoplay ? 1 : 0}&playsinline=1&rel=0&enablejsapi=1${clipParams}`;
    wrap.innerHTML = `<iframe src="${src}" title="${shortStart === null ? "Trailer" : "Short"}: ${esc(displayTitle(title))}" allow="accelerometer; autoplay; encrypted-media; picture-in-picture" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>`;
    const frame = wrap.querySelector("iframe");
    container._clipFrame = frame;
    if (announce) {
      toast(shortStart !== null
        ? `Short neu geladen – Ausschnitt ab 0:${String(shortStart).padStart(2, "0")}, 30 Sekunden.`
        : (kinocheck
          ? "Trailer neu geladen – KinoCheck-Intro übersprungen, ab Sekunde 3."
          : "Trailer neu geladen – von vorn."));
    }
    const soundBtn = container.querySelector("[data-sound-on]");
    if (soundBtn && !soundBtn.dataset.wired) {
      soundBtn.dataset.wired = "1";
      soundBtn.addEventListener("click", () => {
        const current = container._clipFrame;
        if (!current) return;
        const cmd = (func, args = []) => {
          try { current.contentWindow.postMessage(JSON.stringify({ event: "command", func, args }), "*"); } catch { /* egal */ }
        };
        cmd("unMute"); cmd("setVolume", [100]); cmd("playVideo");
        soundBtn.classList.remove("sound-blink");
        soundBtn.textContent = "🔊 Ton an";
      });
    }
    if (soundBtn && announce) {
      // Neuer Trailer/Short startet auf iPhone wieder stumm.
      soundBtn.classList.add("sound-blink");
      soundBtn.textContent = "🔇 Ton anmachen";
    }
    if (autoplay && touchDevice) {
      let playing = false;
      const onMsg = (e) => {
        try {
          const d = typeof e.data === "string" ? JSON.parse(e.data) : e.data;
          if (d && d.event === "onStateChange" && d.info === 1) playing = true;
          if (d && d.event === "infoDelivery" && d.info && d.info.playerState === 1) playing = true;
        } catch { /* egal */ }
      };
      window.addEventListener("message", onMsg);
      frame.addEventListener("load", () => {
        try { frame.contentWindow.postMessage(JSON.stringify({ event: "listening" }), "*"); } catch { /* egal */ }
      });
      setTimeout(() => {
        window.removeEventListener("message", onMsg);
        if (playing || !document.body.contains(frame)) return;
        frame.src = `${src}&mute=1`;
      }, 3500);
    }
    if (info.language && info.language !== state.lang) {
      const bar = container.querySelector(".trailer-bar .trailer-label");
      if (bar) bar.textContent = info.language === "en" ? "Nur englischer Trailer gefunden" : "Nur deutscher Trailer gefunden";
    }
  } catch {
    if (!document.body.contains(wrap)) return;
    const q = encodeURIComponent(`${title.name} ${title.year || ""} Trailer ${state.lang === "de" ? "deutsch" : ""}`);
    wrap.innerHTML = `<div class="trailer-msg"><span>Kein ${clipMode === "short" ? "Short" : "Trailer"} gefunden.</span>
      <a href="https://www.youtube.com/results?search_query=${q}" target="_blank" rel="noopener">Auf YouTube suchen</a></div>`;
  }
}

/* ---------------- Mini-Bilder ---------------- */
/* Passendes Mini-Bild pro Titel, ohne Urheberrechtsprobleme: kein
   kopiertes Poster, sondern das offizielle YouTube-Vorschaubild des
   Trailers, direkt von YouTube geladen (i.ytimg.com). Gespeichert
   wird nur die Video-ID. Fehlt sie noch, bleibt die Buchstaben-
   Kachel, und das Bild wird im Hintergrund nachgeladen (unten). */
const GENRE_COLORS = {
  Action: "#dc2626", Drama: "#7c3aed", "Komödie": "#f59e0b",
  "Horror & Thriller": "#065f46", "Sci-Fi & Fantasy": "#2563eb",
  "Animation & Familie": "#db2777", "Animation & Anime": "#db2777",
  "Doku & Reality": "#0e7490", Sonstiges: "#52525b",
};
function initials(name) {
  const words = String(name || "").replace(/[^\p{L}\p{N} ]/gu, "").split(" ").filter(Boolean);
  return ((words[0]?.[0] ?? "?") + (words[1]?.[0] ?? "")).toUpperCase();
}
function thumbIdOf(t) {
  if (t.thumbYoutubeId) return t.thumbYoutubeId;
  if (t.deTrailer) return t.deTrailer;
  if (t.enTrailer) return t.enTrailer;
  const cached = trailerCache[`${t.name}|de`] || trailerCache[`${t.name}|en`];
  return cached?.youtubeId || null;
}
function thumbHtml(t, cls = "thumb") {
  const id = thumbIdOf(t);
  const color = GENRE_COLORS[t.genre] || "#52525b";
  return `<span class="${cls}" data-thumb="${esc(t.name)}" aria-hidden="true" style="background:linear-gradient(155deg,${color} 0%,#17171d 78%)">`
    + (id
      ? `<img src="https://i.ytimg.com/vi/${esc(id)}/mqdefault.jpg" alt="" loading="lazy" draggable="false" onerror="this.remove()">`
      : `<span class="thumb-initials">${esc(initials(displayTitle(t)))}</span><span class="thumb-kind">${t.kind === "film" ? "🎬" : "📺"}</span>`)
    + `</span>`;
}
/* Fehlende Mini-Bilder im Hintergrund nachladen: für sichtbare Titel
   ohne Bild den Trailer suchen (deutsch, sonst englisch), ID merken.
   Kleine Häppchen nacheinander, damit nichts überlastet wird; wer
   keinen Trailer hat, wird gemerkt und nicht endlos neu gesucht. */
const thumbChecked = new Set(lsGet("nextmovie-thumb-checked-v1", []));
let thumbFilling = false;
async function fillThumbnails(candidates) {
  if (thumbFilling) return;
  const missing = candidates.filter((t) => !thumbIdOf(t) && !thumbChecked.has(t.name)).slice(0, 12);
  if (!missing.length) return;
  thumbFilling = true;
  for (const t of missing) {
    try {
      const info = await fetchTrailer(t, "de");
      t.thumbYoutubeId = info.youtubeId;
      // Bild direkt an den sichtbaren Stellen einsetzen, ohne die
      // Ansicht neu zu rendern (Trailer läuft weiter, Suche behält Fokus).
      document.querySelectorAll(`[data-thumb="${CSS.escape(t.name)}"]`).forEach((el) => {
        el.innerHTML = `<img src="https://i.ytimg.com/vi/${esc(info.youtubeId)}/mqdefault.jpg" alt="" loading="lazy" draggable="false" onerror="this.remove()">`;
      });
    } catch {
      thumbChecked.add(t.name);
      lsSet("nextmovie-thumb-checked-v1", [...thumbChecked].slice(-2000));
    }
  }
  thumbFilling = false;
}

/* ---------------- Deep-Farben der Wisch-Karte ---------------- */
/* Wie ganz am Anfang (Malik, 2027-01-02, V17): Der Kasten um
   Titel + Trailer wechselt mit jedem neuen Trailer die Farbe.
   Alles tiefe, dunkle Netflix-artige Töne (dunkles Rot, Bordeaux,
   Nachtblau, Petrol, Violett, Smaragd ...), als Verlauf ins fast
   Schwarze, damit weiße Schrift und Trailer gut lesbar bleiben.
   Die Farbe hängt am Titel (gleicher Titel = gleiche Farbe,
   auch bei erneutem Rendern oder Moduswechsel) und ist beim
   nächsten Titel garantiert eine andere als beim vorigen. */
const CARD_THEMES = [
  ["#5c0a10", "#160407", "rgba(229,9,20,.45)"],   // tiefes Netflix-Rot
  ["#3d0a2e", "#12040e", "rgba(214,51,132,.40)"], // dunkles Magenta
  ["#0a1e4a", "#040814", "rgba(47,111,237,.42)"], // Nachtblau
  ["#06333a", "#031214", "rgba(20,184,166,.36)"], // Petrol
  ["#2a0a4a", "#0d0418", "rgba(147,51,234,.42)"], // Violett
  ["#06351f", "#03120a", "rgba(34,197,94,.34)"],  // Smaragd
  ["#4a2405", "#170b02", "rgba(245,158,11,.36)"], // dunkles Bernstein
  ["#4a0d1c", "#16040a", "rgba(225,29,72,.42)"],  // Bordeaux
  ["#0b2a4a", "#04101c", "rgba(0,168,225,.38)"],  // tiefes Prime-Blau
  ["#33124d", "#10061c", "rgba(192,38,211,.36)"], // dunkles Fuchsia
  ["#123524", "#05140d", "rgba(52,211,153,.30)"], // Tannengrün
  ["#3a1c05", "#140a02", "rgba(234,88,12,.38)"],  // dunkles Orange
];
const cardThemeByTitle = new Map();
let lastCardTitleKey = null;
let lastCardThemeIndex = -1;
function cardThemeStyle(t) {
  const key = `${t.name}|${t.year || ""}`;
  let idx = cardThemeByTitle.get(key);
  if (idx === undefined) {
    let hash = 0;
    for (const ch of key) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
    idx = hash % CARD_THEMES.length;
    cardThemeByTitle.set(key, idx);
  }
  // Neuer Titel, aber gleiche Farbe wie der vorige (auch beim
  // Zurückgehen per Rückgängig/Suche): eine weiter, damit der
  // Wechsel immer sichtbar ist, und die neue Farbe merken.
  if (key !== lastCardTitleKey && idx === lastCardThemeIndex) {
    idx = (idx + 1) % CARD_THEMES.length;
    cardThemeByTitle.set(key, idx);
  }
  lastCardTitleKey = key;
  lastCardThemeIndex = idx;
  const [a, b, glow] = CARD_THEMES[idx];
  return `style="--card-a:${a};--card-b:${b};--card-glow:${glow}"`;
}

/* ---------------- Bausteine ---------------- */
function badgesHtml(t) {
  const parts = (t.platforms || []).map((p) => `<span class="badge ${p}">${PLATFORM_LABEL[p]}</span>`);
  const e = t.extras || {};
  for (const c of e.channels || []) {
    if (state.activeExtras.has(channelKey(c.id))) parts.push(`<span class="badge extra">${esc(c.label)}${c.via === "amazon" ? " · Amazon-Kanal" : c.via === "apple" ? " · Apple-Kanal" : ""}</span>`);
  }
  for (const s of e.services || []) {
    if (state.activeExtras.has(serviceKey(s.id))) parts.push(`<span class="badge extra">${esc(s.label)}</span>`);
  }
  if (state.activeExtras.has("free")) for (const f of e.free || []) parts.push(`<span class="badge extra">Kostenlos: ${esc(f.label)}</span>`);
  if (state.activeExtras.has("buy-rent") && (e.rent || e.buy)) {
    parts.push(`<span class="badge extra">${[e.rent ? `Leihen ab ${e.rent.price}` : "", e.buy ? `Kauf ab ${e.buy.price}` : ""].filter(Boolean).join(" · ")}</span>`);
  }
  if (!(t.platforms || []).length && !matchesExtras(t)) parts.push(`<span class="badge meta">Gerade auf keiner der vier Plattformen</span>`);
  parts.push(`<span class="badge meta">${t.kind === "film" ? "Film" : "Serie"}${t.year ? ` · ${t.year}` : ""} · ${esc(t.genre)}</span>`);
  return `<div class="badges">${parts.join("")}</div>`;
}
function simpleBadgesHtml(t) {
  const parts = (t.platforms || []).map((p) => `<span class="badge ${p}">${PLATFORM_LABEL[p]}</span>`);
  return `<div class="badges">${parts.join("")}</div>`;
}
function platformLinksHtml(t) {
  const q = encodeURIComponent(displayTitle(t));
  const links = [];
  if ((t.platforms || []).includes("netflix")) links.push(`<a class="plink netflix" href="https://www.netflix.com/search?q=${q}" target="_blank" rel="noopener">Bei Netflix suchen</a>`);
  if ((t.platforms || []).includes("prime") || matchesExtras(t)) links.push(`<a class="plink prime" href="https://www.amazon.de/s?k=${q}&i=instant-video" target="_blank" rel="noopener">Bei Prime Video suchen</a>`);
  if ((t.platforms || []).includes("disney")) links.push(`<a class="plink disney" href="https://www.disneyplus.com/de-de" target="_blank" rel="noopener">Disney+ öffnen</a>`);
  if ((t.platforms || []).includes("rtlplus")) links.push(`<a class="plink rtlplus" href="https://plus.rtl.de" target="_blank" rel="noopener">RTL+ öffnen</a>`);
  return links.length ? `<div class="platform-links">${links.join("")}</div>` : "";
}
function tagsHtml(t) {
  return (t.tags || []).length ? `<div class="tags">${t.tags.slice(0, 6).map((x) => `<span class="tag">${esc(x)}</span>`).join("")}</div>` : "";
}

/* ---------------- Entscheidungen ---------------- */
// Nach einer Entscheidung bleibt die Seite an derselben Stelle
// stehen statt nach oben zu springen (Android-Handy, 2026-12-29:
// man musste nach jedem Wischen wieder zu Trailer und Knöpfen
// runterscrollen).
function renderKeepingScroll() {
  const y = window.scrollY;
  renderAll();
  requestAnimationFrame(() => window.scrollTo(0, y));
}
function decide(title, status, favorite) {
  // Ohne Account: erst einmalig warnen, dann nur im Speicher
  // dieser Seite entscheiden (pushDecision speichert nichts).
  if (!guestGate(() => decide(title, status, favorite))) return;
  const before = decisionOf(title);
  const next = { status, favorite: status === "nein" ? false : !!favorite };
  state.lastDecision = { title, before };
  state.keepName = null;
  state.laterOrder = state.laterOrder.filter((name) => name !== title.name);
  if (state.pinnedName === title.name) state.pinnedName = null;
  if (next.status === "offen" && !next.favorite) delete state.decisions[title.name];
  else state.decisions[title.name] = next;
  void pushDecision(title, next);
  state.trailerClosedFor = null;
  renderKeepingScroll();
}
/* Mini-Flug-Animation wie in der App: Geguckt links, Noch gucken
   rechts, Später oben rechts in die Ecke, Geguckt + Gefällt mir hoch
   Richtung Gefällt-mir-Reiter (kleiner werdend), Gefällt mir gar
   nicht unten links in die Ecke. */
let flying = false;
function decideAnimated(title, status, favorite) {
  // Warnung vor der Flug-Animation, damit der Titel bei
  // „Anmelden" nicht schon weggewischt ist.
  if (!guestGate(() => decideAnimated(title, status, favorite))) return;
  const card = $("#swipe-card");
  if (!card || flying) { decide(title, status, favorite); return; }
  flying = true;
  const flight =
    status === "will" ? "translate(130%,0) rotate(14deg)"
    : status === "nein" ? "translate(-95%,95%) rotate(-12deg) scale(.85)"
    : favorite ? "translate(32%,-118%) rotate(6deg) scale(.5)"
    : "translate(-130%,0) rotate(-14deg)";
  card.style.transition = "transform 240ms ease-out, opacity 240ms ease-out";
  card.style.transform = flight;
  if (status === "nein" || favorite) card.style.opacity = "0.1";
  setTimeout(() => { flying = false; decide(title, status, favorite); }, 240);
}
/* Später: bleibt offen, rutscht ans Ende, kommt später wieder. */
function skipLater(title) {
  if (!guestGate(() => skipLater(title))) return;
  const card = $("#swipe-card");
  const apply = () => {
    state.keepName = null;
    state.laterOrder = [...state.laterOrder.filter((name) => name !== title.name), title.name];
    if (state.pinnedName === title.name) state.pinnedName = null;
    state.trailerClosedFor = null;
    renderKeepingScroll();
  };
  if (!card || flying) { apply(); return; }
  flying = true;
  card.style.transition = "transform 240ms ease-out, opacity 240ms ease-out";
  card.style.transform = "translate(95%,-95%) rotate(12deg) scale(.85)";
  card.style.opacity = "0.1";
  setTimeout(() => { flying = false; apply(); }, 240);
}
function undo() {
  if (!state.lastDecision) return;
  const { title, before } = state.lastDecision;
  state.lastDecision = null;
  state.pinnedName = title.name; // Rückgängig zeigt den Titel wieder vorn
  if (before.status === "offen" && !before.favorite) delete state.decisions[title.name];
  else state.decisions[title.name] = before;
  void pushDecision(title, before);
  renderAll();
}

/* ---------------- Ansichten ---------------- */
function renderAccount() {
  const el = $("#account-area");
  if (!HAS_SUPABASE) {
    el.innerHTML = `<span class="who">Accounts werden eingerichtet</span>`;
    return;
  }
  if (state.user) {
    el.innerHTML = `<span class="who">Angemeldet als ${esc(state.user.email || "")}</span>
      <button type="button" id="logout-btn" aria-label="Abmelden">⏻ Abmelden</button>`;
    $("#logout-btn").addEventListener("click", async () => {
      try { await authFetch("logout", { method: "POST", headers: { Authorization: `Bearer ${state.session.access_token}` } }); } catch { /* egal */ }
      state.session = null; state.user = null; state.decisions = {};
      state.laterOrder = []; state.lastDecision = null; state.pinnedName = null;
      lsSet(LS.session, null);
      toast("Abgemeldet. Deine Listen bleiben im Account gespeichert.");
      renderAccount();
      openAuth();
      renderAll();
    });
  } else {
    el.innerHTML = `<button type="button" id="account-btn">Account / Einloggen</button>`;
    $("#account-btn").addEventListener("click", () => openAuth());
  }
}
function renderPlatformBar() {
  const c = {};
  for (const t of state.titles) for (const p of t.platforms || []) c[p] = (c[p] || 0) + 1;
  $("#platform-bar").innerHTML = PLATFORMS.map((p) => `
    <button type="button" class="platform-btn ${state.activePlatforms.has(p.id) ? "on" : ""}" data-p="${p.id}"
      aria-pressed="${state.activePlatforms.has(p.id)}" aria-label="${p.label} ${state.activePlatforms.has(p.id) ? "ausblenden" : "anzeigen"}">
      ${p.label}<small>${c[p.id] || 0} Titel</small></button>`).join("");
  document.querySelectorAll(".platform-btn").forEach((btn) => btn.addEventListener("click", () => {
    const id = btn.dataset.p;
    if (state.activePlatforms.has(id)) {
      if (state.activePlatforms.size === 1) { toast("Mindestens eine Plattform bleibt an."); return; }
      state.activePlatforms.delete(id);
    } else state.activePlatforms.add(id);
    lsSet(LS.platforms, [...state.activePlatforms]);
    state.keepName = null;
    state.laterOrder = [];
    state.pinnedName = null;
    renderAll();
  }));
}
function extraOptions() {
  const channels = new Map(), services = new Map();
  let buyRent = 0, free = 0;
  for (const t of state.titles) {
    const e = t.extras || {};
    if (e.rent || e.buy) buyRent += 1;
    if ((e.free || []).length) free += 1;
    for (const ch of e.channels || []) {
      const k = channelKey(ch.id);
      const cur = channels.get(k) || { key: k, label: ch.label + (ch.via === "amazon" ? " · Amazon" : ch.via === "apple" ? " · Apple" : ""), count: 0 };
      cur.count += 1; channels.set(k, cur);
    }
    for (const s of e.services || []) {
      const k = serviceKey(s.id);
      const cur = services.get(k) || { key: k, label: s.label, count: 0 };
      cur.count += 1; services.set(k, cur);
    }
  }
  const sort = (a, b) => b.count - a.count || a.label.localeCompare(b.label, "de");
  return { channels: [...channels.values()].sort(sort), services: [...services.values()].sort(sort), buyRent, free };
}
function renderExtraBar() {
  const o = extraOptions();
  const chip = (key, label, count) => `<button type="button" class="chip ${state.activeExtras.has(key) ? "on" : ""}" data-extra="${esc(key)}" aria-pressed="${state.activeExtras.has(key)}">${esc(label)} (${count})</button>`;
  $("#extra-summary").textContent = state.activeExtras.size
    ? `Zusatzkanäle & Kauf/Leihe: ${state.activeExtras.size} aktiv`
    : "Zusatzkanäle & Kauf/Leihe: aus";
  $("#extra-options").innerHTML = `
    <div class="chip-row">${chip("buy-rent", "Kaufen / Leihen", o.buyRent)}${chip("free", "Kostenlos mit Werbung", o.free)}</div>
    ${o.channels.length ? `<h3>Zusatzkanäle</h3><div class="chip-row">${o.channels.map((c) => chip(c.key, c.label, c.count)).join("")}</div>` : ""}
    ${o.services.length ? `<h3>Andere Abos</h3><div class="chip-row">${o.services.map((c) => chip(c.key, c.label, c.count)).join("")}</div>` : ""}`;
  document.querySelectorAll("[data-extra]").forEach((btn) => btn.addEventListener("click", () => {
    const k = btn.dataset.extra;
    if (state.activeExtras.has(k)) state.activeExtras.delete(k); else state.activeExtras.add(k);
    lsSet(LS.extras, [...state.activeExtras]);
    state.laterOrder = [];
    state.pinnedName = null;
    renderAll();
  }));
}
function renderTabs() {
  const c = counts();
  // Reihenfolge wie in der App (Malik, 2026-12-29): Entdecken,
  // Noch gucken, Geguckt, Gefällt mir, Gefällt mir gar nicht, Offen.
  // Der Gar-nicht-Ordner steht zwischen „Gefällt mir" und „Offen"
  // und ist genauso groß wie die anderen Ordner-Reiter; seine Titel
  // fallen NICHT zurück in Offen. „Später" dagegen bleibt offen und
  // rutscht nur ans Ende. Offen = 0 heißt: alles entschieden.
  const tabs = [
    ["wischen", "Entdecken", c.offen], ["will", "Noch gucken", c.will],
    ["geguckt", "Geguckt", c.geguckt], ["fav", "Gefällt mir", c.fav],
    ["nein", "Gefällt mir gar nicht", c.nein], ["offen", "Offen", c.offen],
  ];
  $("#tabs").innerHTML = tabs.map(([id, label, n]) =>
    `<button type="button" class="tab ${id === "wischen" ? "main" : ""} ${state.view === id ? "on" : ""}" data-view="${id}">${label} <span class="n">${n}</span></button>`).join("");
  document.querySelectorAll(".tab").forEach((btn) => btn.addEventListener("click", () => {
    state.view = btn.dataset.view;
    state.listLimit = 60;
    renderAll();
  }));
}
function categoryOptions() {
  const genres = [...new Set(state.titles.map((t) => t.genre))].sort((a, b) => a.localeCompare(b, "de"));
  const tagCount = new Map();
  for (const t of state.titles) for (const tag of t.tags || []) tagCount.set(tag, (tagCount.get(tag) || 0) + 1);
  const tags = [...tagCount.entries()].filter(([, n]) => n >= 5).sort((a, b) => b[1] - a[1]).slice(0, 40);
  return { genres, tags };
}
function renderSwipe() {
  const el = $("#view-swipe");
  if (state.mode === "einfach") { renderSwipeSimple(el); return; }
  const c = counts();
  const q = queue();
  const current = q[0];
  const { genres, tags } = categoryOptions();
  const decided = c.total - c.offen;
  const progress = c.total ? Math.round((decided / c.total) * 100) : 0;
  const tools = `<div class="swipe-tools">
      <select id="kind-filter" aria-label="Film oder Serie">
        <option value="alle" ${state.kind === "alle" ? "selected" : ""}>Filme + Serien</option>
        <option value="film" ${state.kind === "film" ? "selected" : ""}>Nur Filme</option>
        <option value="serie" ${state.kind === "serie" ? "selected" : ""}>Nur Serien</option>
      </select>
      <select id="category-filter" aria-label="Kategorie oder Stichwort">
        <option value="alle" ${state.category === "alle" ? "selected" : ""}>Alle Kategorien</option>
        <optgroup label="Genre">${genres.map((g) => `<option value="genre:${esc(g)}" ${state.category === `genre:${g}` ? "selected" : ""}>${esc(g)}</option>`).join("")}</optgroup>
        <optgroup label="Stichwörter">${tags.map(([tag, n]) => `<option value="tag:${esc(tag)}" ${state.category === `tag:${tag}` ? "selected" : ""}>${esc(tag)} (${n})</option>`).join("")}</optgroup>
      </select>
      ${newestToggleHtml()}
      <span class="progress">${decided}/${c.total} · ${progress}%</span>
    </div>`;
  if (!current && searching()) {
    const n = searchResults().length;
    el.innerHTML = `${tools}<div class="empty">
      <h2>${n === 0 ? `Nichts gefunden für „${esc(state.deckSearch.trim())}“` : "Alle Treffer entschieden 🎉"}</h2>
      <p>${n === 0
        ? "Kein verfügbarer Titel passt dazu. Schalte oben eine Plattform ein oder über „Zusatzkanäle &amp; Kauf/Leihe“ einen Zusatzkanal/Kauf dazu – oder lösch die Suche und entdeck weiter."
        : `Die ${n} ${n === 1 ? "Treffer hast" : "Treffer hast"} du alle schon entschieden – oder lösch die Suche und entdeck weiter.`}</p>
      <p><button type="button" id="clear-deck-search">Suche löschen</button></p>
    </div>${undoHtml()}`;
  } else if (!current) {
    el.innerHTML = `${tools}<div class="empty">
      <h2>Alles durchgewischt 🎉</h2>
      <p>Für die aktiven Plattformen und Filter ist nichts mehr offen – alles entschieden, nichts fällt zurück in die Offen-Liste.<br>
      Noch gucken: ${c.will} · Geguckt: ${c.geguckt} · Gefällt mir: ${c.fav} · Gefällt mir gar nicht: ${c.nein}</p>
      ${c.will === 0 ? "<p>Auch Noch gucken ist leer: Für diese Abos hast du gerade nichts mehr zu gucken – du könntest das Abo pausieren oder beenden, bis wieder neue Titel kommen.</p>" : ""}
      <p><button type="button" id="goto-will">Noch-gucken-Liste öffnen</button></p>
    </div>${undoHtml()}`;
  } else {
    el.innerHTML = `${tools}
    <article class="card" id="swipe-card" ${cardThemeStyle(current)}>
      <div class="stamp left" id="stamp-left">GEGUCKT</div>
      <div class="stamp right" id="stamp-right">NOCH GUCKEN</div>
      ${badgesHtml(current)}
      <div class="title-row">${thumbHtml(current, "thumb thumb-card")}<h1>${esc(displayTitle(current))}</h1>${langToggleHtml()}</div>
      <div class="sub">${current.kind === "film" ? "Film" : "Serie"}${current.year ? ` · ${current.year}` : ""} · ${esc(current.genre)} – links wischen = geguckt, rechts = noch gucken</div>
      ${tagsHtml(current)}
      ${trailerHtml(current, true, true, true)}
      ${platformLinksHtml(current)}
    </article>
    <div class="decide">
      <button type="button" class="btn-geguckt" id="btn-geguckt">✕ Geguckt</button>
      <button type="button" class="btn-spaeter" id="btn-spaeter" aria-label="Später – bleibt offen, rutscht ans Ende und kommt später wieder">Später</button>
      <button type="button" class="btn-will" id="btn-will">Noch gucken ♥</button>
    </div>
    <div class="decide2">
      <button type="button" id="btn-nein">Gefällt mir gar nicht</button>
      <button type="button" id="btn-fav">Geguckt + Gefällt mir ★</button>
    </div>
    ${undoHtml()}`;
    // Trailer läuft auch ohne Account (V18), aber nicht laut
    // hinter dem offenen Anmeldefenster: Solange es offen ist,
    // steht nur das Vorschaubild; Wegklicken rendert neu und
    // startet den Trailer dann.
    wireClipControls(el, current);
    if ($("#auth-dialog").hidden && !($("#guest-dialog") && !$("#guest-dialog").hidden)) void mountTrailer(el, current, true);
    const next = q.find((t) => t.name !== current.name);
    if (next) setTimeout(() => { void fetchTrailer(next, state.lang).then((info) => isKinocheckTrailer(info)).catch(() => {}); }, 1500);
    $("#btn-geguckt").addEventListener("click", () => decideAnimated(current, "geguckt", false));
    $("#btn-will").addEventListener("click", () => decideAnimated(current, "will", decisionOf(current).favorite));
    $("#btn-spaeter").addEventListener("click", () => skipLater(current));
    $("#btn-nein").addEventListener("click", () => decideAnimated(current, "nein", false));
    $("#btn-fav").addEventListener("click", () => decideAnimated(current, "geguckt", true));
    attachSwipe(current);
  }
  el.querySelector(".newest-toggle").addEventListener("click", toggleNewestFirst);
  $("#kind-filter").addEventListener("change", (e) => { state.kind = e.target.value; state.laterOrder = []; renderAll(); });
  $("#category-filter").addEventListener("change", (e) => { state.category = e.target.value; state.laterOrder = []; renderAll(); });
  const gw = $("#goto-will"); if (gw) gw.addEventListener("click", () => { state.view = "will"; renderAll(); });
  const cds = $("#clear-deck-search"); if (cds) cds.addEventListener("click", clearDeckSearch);
  // Mini-Bilder für Karte + nächste Titel im Hintergrund nachladen
  void fillThumbnails(q.slice(0, 13));
  wireCommon(el, current);
}
function renderSwipeSimple(el) {
  const q = queue();
  const current = q[0];
  if (!current) {
    el.innerHTML = `<div class="empty"><h2>Alles durchgewischt 🎉</h2>
      <p>Für die eingeschalteten Plattformen und diese Auswahl ist nichts mehr offen.<br>
      Deine Listen findest du oben bei „Geguckt“ und „Noch nicht geguckt“.</p></div>`;
    return;
  }
  state.keepName = current.name;
  el.innerHTML = `
    <article class="card card-simple" id="swipe-card" ${cardThemeStyle(current)}>
      <div class="stamp left" id="stamp-left">GEGUCKT</div>
      <div class="stamp right" id="stamp-right">NOCH NICHT GEGUCKT</div>
      ${simpleBadgesHtml(current)}
      <div class="title-row"><h1>${esc(displayTitle(current))}</h1></div>
      <div class="sub">${current.kind === "film" ? "Film" : "Serie"}${current.year ? ` · ${current.year}` : ""} · ${esc(current.genre)}</div>
      ${trailerHtml(current, true, true, true)}
    </article>
    <div class="decide decide-simple">
      <button type="button" class="btn-geguckt" id="btn-geguckt">Geguckt</button>
      <button type="button" class="btn-spaeter" id="btn-spaeter" aria-label="Später – bleibt offen, rutscht ans Ende und kommt später wieder">Später</button>
      <button type="button" class="btn-will" id="btn-will">Noch nicht geguckt</button>
    </div>`;
  wireClipControls(el, current);
  if ($("#auth-dialog").hidden && !($("#guest-dialog") && !$("#guest-dialog").hidden)) void mountTrailer(el, current, true);
  const next = q.find((t) => t.name !== current.name);
  if (next) setTimeout(() => { void fetchTrailer(next, state.lang).then((info) => isKinocheckTrailer(info)).catch(() => {}); }, 1500);
  $("#btn-geguckt").addEventListener("click", () => decideAnimated(current, "geguckt", false));
  $("#btn-will").addEventListener("click", () => decideAnimated(current, "will", decisionOf(current).favorite));
  $("#btn-spaeter").addEventListener("click", () => skipLater(current));
  attachSwipe(current);
  void fillThumbnails(q.slice(0, 13));
}
function undoHtml() {
  return `<div class="undo-row">${state.lastDecision
    ? `<button type="button" id="undo-btn">↩ Rückgängig: „${esc(displayTitle(state.lastDecision.title))}“</button>` : ""}</div>`;
}
function attachSwipe(current) {
  const card = $("#swipe-card");
  if (!card) return;
  let startX = null, dx = 0;
  card.addEventListener("pointerdown", (e) => {
    if (e.target.closest("button, a, iframe, select")) return;
    startX = e.clientX; dx = 0;
    card.classList.add("dragging");
    card.setPointerCapture(e.pointerId);
  });
  card.addEventListener("pointermove", (e) => {
    if (startX === null) return;
    dx = e.clientX - startX;
    card.style.transform = `translateX(${dx}px) rotate(${dx / 28}deg)`;
    $("#stamp-left").style.opacity = dx < -25 ? Math.min(1, -dx / 110) : 0;
    $("#stamp-right").style.opacity = dx > 25 ? Math.min(1, dx / 110) : 0;
  });
  const end = () => {
    if (startX === null) return;
    startX = null;
    card.classList.remove("dragging");
    card.style.transform = "";
    if (dx <= -90) decideAnimated(current, "geguckt", false);
    else if (dx >= 90) decideAnimated(current, "will", decisionOf(current).favorite);
    dx = 0;
  };
  card.addEventListener("pointerup", end);
  card.addEventListener("pointercancel", end);
}
function listTitlesForView() {
  const all = visibleTitles();
  const filtered = all.filter((t) => {
    const d = decisionOf(t);
    if (state.view === "fav") return d.favorite;
    if (state.view === "offen") return d.status === "offen" && !d.favorite && matchesAvailability(t);
    return d.status === state.view;
  });
  if (state.search.trim()) {
    // Titel-Treffer zuerst (exakt, Anfang, Wortanfang), Teile in Reihenfolge
    return filtered.sort((a, b) =>
      (titleSearchScore(a, state.search) ?? 50) - (titleSearchScore(b, state.search) ?? 50)
      || displayTitle(a).localeCompare(displayTitle(b), "de")
      || (a.year ?? 9999) - (b.year ?? 9999));
  }
  return filtered.sort((a, b) => displayTitle(a).localeCompare(displayTitle(b), "de"));
}
function renderList() {
  // Listen-Sperre ohne Account (V18): Geguckt / Noch nicht
  // geguckt (und alle anderen Listen) gibt es nur angemeldet.
  // Zurück zu Entdecken geht ohne Anmeldung weiter.
  if (!state.user) {
    $("#list-tools").hidden = true;
    $("#list-chips").innerHTML = "";
    $("#list-items").innerHTML = `<div class="empty list-lock">
      <h2>🔒 Listen nur mit Account</h2>
      <p>Wischen geht ohne Anmeldung, aber Geguckt und Noch nicht geguckt werden nur in deinem Account gespeichert. Ohne Account ist nach dem Schließen oder Neuladen der Seite alles wieder zurückgesetzt.</p>
      <div class="guest-actions">
        <button type="button" id="lock-login">Anmelden</button>
        <button type="button" id="lock-back">Zurück zu Entdecken</button>
      </div>
    </div>`;
    $("#lock-login").addEventListener("click", () => openAuth());
    $("#lock-back").addEventListener("click", () => { state.view = "wischen"; renderAll(); });
    return;
  }
  const c = counts();
  $("#list-chips").innerHTML = `<div class="chip-row">
    <button type="button" class="chip" id="pick-btn">🎲 Heute? Zufalls-Titel</button>
  </div>`;
  $("#pick-btn").addEventListener("click", () => {
    const pool = state.titles.filter((t) => decisionOf(t).status === "will" && matchesAvailability(t));
    const fallback = pool.length ? pool : queue();
    if (!fallback.length) { toast("Kein Titel für den Zufalls-Pick – erst was auf Noch gucken setzen."); return; }
    const pick = fallback[Math.floor(Math.random() * fallback.length)];
    state.view = "offen";
    state.search = displayTitle(pick);
    $("#search").value = state.search;
    state.playingListKey = pick.name;
    renderAll();
    toast(`Heute: ${displayTitle(pick)}`);
  });
  const items = listTitlesForView();
  const shown = items.slice(0, state.listLimit);
  const emptyText = {
    will: "Noch nichts hier. Wische Titel nach rechts, dann landen sie hier.",
    geguckt: "Noch nichts als geguckt markiert. Wische nach links.",
    fav: "Noch keine Gefällt-mir-Titel. Knopf „Geguckt + Gefällt mir“ bei Entdecken.",
    offen: "Nichts mehr offen für diese Filter.",
    nein: "Dein Gar-nicht-Ordner ist leer. Titel, die dir gar nicht gefallen, landen hier – nicht zurück in Offen.",
    interessant: "Hier ist noch nichts. „Später“ bei Entdecken lässt Titel offen und stellt sie nur ans Ende der Reihe.",
  }[state.view] || "Leer.";
  $("#list-items").innerHTML = items.length === 0
    ? `<div class="empty"><p>${emptyText}</p></div>`
    : shown.map((t) => state.mode === "einfach" ? itemHtmlSimple(t) : itemHtml(t)).join("") +
      (items.length > shown.length
        ? `<button type="button" class="more-btn" id="more-btn">Mehr anzeigen (${shown.length} von ${items.length})</button>` : "");
  const more = $("#more-btn");
  if (more) more.addEventListener("click", () => { state.listLimit += 60; renderList(); });
  document.querySelectorAll("[data-act]").forEach((btn) => btn.addEventListener("click", () => {
    const t = state.titles.find((x) => x.name === btn.dataset.name);
    if (!t) return;
    const d = decisionOf(t);
    const act = btn.dataset.act;
    if (act === "trailer") { state.playingListKey = state.playingListKey === t.name ? null : t.name; renderList(); return; }
    if (act === "geguckt") decide(t, "geguckt", d.favorite);
    else if (act === "will") decide(t, "will", d.favorite);
    else if (act === "nein") decide(t, "nein", false);
    else if (act === "fav") decide(t, "geguckt", true);
    else if (act === "offen") decide(t, "offen", false);
  }));
  const playing = shown.find((t) => t.name === state.playingListKey);
  if (playing) {
    const holder = document.querySelector(`[data-item="${CSS.escape(playing.name)}"]`);
    if (holder) void mountTrailer(holder, playing, true);
  }
  wireCommon($("#view-list"), playing || null);
  void fillThumbnails(shown);
}
function itemHtml(t) {
  const d = decisionOf(t);
  const playing = state.playingListKey === t.name;
  return `<article class="item" data-item="${esc(t.name)}">
    <div class="item-head">${thumbHtml(t, "thumb thumb-item")}
      <div class="item-head-text">
        ${badgesHtml(t)}
        <h3>${esc(displayTitle(t))}${d.favorite ? " ★" : ""}</h3>
        <div class="sub">${t.kind === "film" ? "Film" : "Serie"}${t.year ? ` · ${t.year}` : ""} · ${esc(t.genre)} · ${STATUS_LABEL[d.status]}</div>
      </div>
    </div>
    ${tagsHtml(t)}
    ${playing ? trailerHtml(t, true) : ""}
    ${platformLinksHtml(t)}
    <div class="item-actions">
      <button type="button" data-act="trailer" data-name="${esc(t.name)}">${playing ? "Trailer schließen" : "▶ Trailer"}</button>
      ${d.status !== "will" ? `<button type="button" class="green" data-act="will" data-name="${esc(t.name)}">→ Noch gucken</button>` : `<button type="button" class="red" data-act="geguckt" data-name="${esc(t.name)}">→ Geguckt</button>`}
      ${d.status !== "geguckt" && d.status !== "will" ? `<button type="button" class="red" data-act="geguckt" data-name="${esc(t.name)}">→ Geguckt</button>` : ""}
      <button type="button" class="white" data-act="fav" data-name="${esc(t.name)}">Geguckt + Gefällt mir ★</button>
      <button type="button" class="white" data-act="nein" data-name="${esc(t.name)}">Gefällt mir gar nicht</button>
      ${d.status !== "offen" || d.favorite ? `<button type="button" data-act="offen" data-name="${esc(t.name)}">Aus Liste entfernen · zurück zu Entdecken</button>` : ""}
    </div>
  </article>`;
}
function itemHtmlSimple(t) {
  const d = decisionOf(t);
  const playing = state.playingListKey === t.name;
  return `<article class="item" data-item="${esc(t.name)}">
    <div class="item-head">${thumbHtml(t, "thumb thumb-item")}
      <div class="item-head-text">
        ${simpleBadgesHtml(t)}
        <h3>${esc(displayTitle(t))}</h3>
        <div class="sub">${t.kind === "film" ? "Film" : "Serie"}${t.year ? ` · ${t.year}` : ""} · ${esc(t.genre)}</div>
      </div>
    </div>
    ${playing ? trailerHtml(t, true, true) : ""}
    ${platformLinksHtml(t)}
    <div class="item-actions">
      <button type="button" data-act="trailer" data-name="${esc(t.name)}">${playing ? "Trailer schließen" : "▶ Trailer"}</button>
      ${d.status === "will"
        ? `<button type="button" class="red" data-act="geguckt" data-name="${esc(t.name)}">→ Geguckt</button>`
        : `<button type="button" class="green" data-act="will" data-name="${esc(t.name)}">→ Noch nicht geguckt</button>`}
      <button type="button" data-act="offen" data-name="${esc(t.name)}">Aus Liste entfernen · zurück zu Entdecken</button>
    </div>
  </article>`;
}
function wireCommon(container, currentTitle) {
  container.querySelectorAll("[data-lang]").forEach((btn) => btn.addEventListener("click", () => {
    state.lang = btn.dataset.lang;
    lsSet(LS.lang, state.lang);
    renderAll();
  }));
  const undoBtn = container.querySelector("#undo-btn");
  if (undoBtn) undoBtn.addEventListener("click", undo);
}
/* ---------------- Entdecken-Suche + „Als Nächstes“ ---------------- */
function highlightHtml(t, query) {
  const name = displayTitle(t);
  const q = query.trim();
  if (!q) return esc(name);
  const i = normalize(name).indexOf(normalize(q));
  if (i < 0) return esc(name);
  return `${esc(name.slice(0, i))}<mark>${esc(name.slice(i, i + q.length))}</mark>${esc(name.slice(i + q.length))}`;
}
function resultRowHtml(t, query) {
  const d = decisionOf(t);
  const status = d.favorite ? "Gefällt mir ★" : STATUS_LABEL[d.status];
  return `<button type="button" class="result-row" data-pick="${esc(t.name)}"
      aria-label="${esc(displayTitle(t))} anzeigen, ${esc(status)}">
    ${thumbHtml(t, "thumb thumb-row")}
    <span class="result-text">
      <span class="result-title">${highlightHtml(t, query)}</span>
      <span class="result-sub">${t.kind === "film" ? "Film" : "Serie"}${t.year ? ` · ${t.year}` : ""} · ${esc(t.genre)} · ${esc(status)}</span>
      ${badgesHtml(t)}
    </span>
    <span class="result-arrow" aria-hidden="true">›</span>
  </button>`;
}
function pickSearchResult(name) {
  state.pinnedName = name;
  state.searchOpen = false;
  $("#deck-search").blur();
  renderAll();
}
function wireResultRows(container) {
  container.querySelectorAll("[data-pick]").forEach((btn) =>
    btn.addEventListener("click", () => pickSearchResult(btn.dataset.pick)));
}
function clearDeckSearch() {
  state.deckSearch = "";
  state.pinnedName = null;
  state.searchOpen = false;
  $("#deck-search").value = "";
  renderAll();
}
function renderDeckSearch() {
  const wrap = $("#deck-search-wrap");
  const swipe = state.view === "wischen";
  wrap.hidden = !swipe;
  if (!swipe) return;
  const input = $("#deck-search");
  if (input.value !== state.deckSearch) input.value = state.deckSearch;
  const results = searchResults();
  const count = $("#deck-search-count");
  count.hidden = !searching();
  count.textContent = searching() ? `${results.length} ${results.length === 1 ? "Treffer" : "Treffer"}` : "";
  $("#deck-search-clear").hidden = !searching();
  input.setAttribute("aria-expanded", String(state.searchOpen && searching()));
  const box = $("#deck-search-results");
  const show = state.searchOpen && searching();
  box.hidden = !show;
  if (!show) { box.innerHTML = ""; return; }
  box.innerHTML = results.length === 0
    ? `<p class="search-empty">Nichts gefunden für „${esc(state.deckSearch.trim())}“. Schalte oben eine Plattform ein oder über „Zusatzkanäle &amp; Kauf/Leihe“ einen Zusatzkanal/Kauf dazu.</p>`
    : `<p class="search-head">${results.length} ${results.length === 1 ? "verfügbarer Treffer" : "verfügbare Treffer"}${results.length > 30 ? " · erste 30, weiter tippen grenzt ein" : ""}</p>`
      + results.slice(0, 30).map((t) => resultRowHtml(t, state.deckSearch)).join("");
  wireResultRows(box);
  void fillThumbnails(results.slice(0, 30));
}
function renderAside() {
  const aside = $("#aside");
  const swipe = state.view === "wischen";
  aside.hidden = !swipe;
  if (!swipe) return;
  const results = searchResults();
  const titles = searching() ? results : queue().slice(1, 31);
  $("#aside-title").textContent = searching()
    ? `${results.length} ${results.length === 1 ? "Treffer" : "Treffer"} für „${state.deckSearch.trim()}“`
    : "Als Nächstes";
  $("#aside-items").innerHTML = titles.length === 0
    ? `<p class="search-empty">${searching() ? "Keine verfügbaren Treffer." : "Nichts mehr offen."}</p>`
    : titles.slice(0, 30).map((t) => resultRowHtml(t, searching() ? state.deckSearch : "")).join("");
  wireResultRows($("#aside-items"));
  void fillThumbnails(titles.slice(0, 30));
}
function newestToggleHtml() {
  const on = state.newestFirst;
  return `<button type="button" class="newest-toggle ${on ? "on" : ""}" aria-pressed="${on}" aria-label="Neue Filme und Serien zuerst anzeigen">${on ? "✓ " : ""}Neue zuerst</button>`;
}
function toggleNewestFirst() {
  state.newestFirst = !state.newestFirst;
  lsSet(LS.newestFirst, state.newestFirst);
  // Reihenfolge ab jetzt neu: aktueller Titel wird nicht vorn
  // festgehalten und „Später" beginnt wieder von vorn, damit
  // „Neue zuerst" wirklich mit dem neuesten Titel startet.
  state.keepName = null;
  state.laterOrder = [];
  renderAll();
  toast(state.newestFirst
    ? "Neue zuerst an – beim Wischen kommen die neuesten Titel zuerst."
    : "Neue zuerst aus – beim Wischen wieder gemischt.");
}
function setMode(mode) {
  if (state.mode === mode) return;
  const current = queue()[0];
  if (current && state.view === "wischen") state.keepName = current.name;
  state.mode = mode;
  lsSet(LS.mode, mode);
  if (mode === "einfach" && !["wischen", "will", "geguckt"].includes(state.view)) state.view = "wischen";
  if (mode === "einfach") { state.deckSearch = ""; state.pinnedName = null; state.searchOpen = false; const ds = $("#deck-search"); if (ds) ds.value = ""; }
  renderAll();
}
function renderModeSwitch() {
  document.body.classList.toggle("mode-einfach", state.mode === "einfach");
  document.body.classList.toggle("mode-erweitert", state.mode === "erweitert");
  let el = $("#mode-switch");
  if (!el) {
    el = document.createElement("div");
    el.id = "mode-switch";
    el.setAttribute("role", "group");
    el.setAttribute("aria-label", "Ansicht wählen: Einfach oder Erweitert");
    const topbar = $("#topbar");
    topbar.appendChild(el);
  }
  el.innerHTML = `
    <button type="button" data-mode="einfach" class="${state.mode === "einfach" ? "on" : ""}" aria-pressed="${state.mode === "einfach"}">Einfach</button>
    <button type="button" data-mode="erweitert" class="${state.mode === "erweitert" ? "on" : ""}" aria-pressed="${state.mode === "erweitert"}">Erweitert</button>`;
  el.querySelectorAll("[data-mode]").forEach((btn) =>
    btn.addEventListener("click", () => setMode(btn.dataset.mode)));
  let tabs = $("#simple-tabs");
  if (!tabs) {
    tabs = document.createElement("nav");
    tabs.id = "simple-tabs";
    tabs.setAttribute("aria-label", "Entdecken und Listen");
    $("#platform-bar").after(tabs);
  }
  const c = counts();
  const simpleTabs = [["wischen", "Entdecken"], ["geguckt", `Geguckt (${c.geguckt})`], ["will", `Noch nicht geguckt (${c.will})`]];
  tabs.innerHTML = simpleTabs.map(([id, label]) =>
    `<button type="button" class="simple-tab ${id === "wischen" ? "main" : ""} ${state.view === id ? "on" : ""}" data-simple-view="${id}">${label}</button>`).join("");
  tabs.hidden = state.mode !== "einfach";
  tabs.querySelectorAll("[data-simple-view]").forEach((btn) =>
    btn.addEventListener("click", () => { state.view = btn.dataset.simpleView; state.listLimit = 60; renderAll(); }));
  // Serie/Film-Auswahl (Malik, 2027-01-02): zwischen den
  // Streamingdiensten und den Listen, nur im Einfach-Modus.
  let kindBar = $("#simple-kind");
  if (!kindBar) {
    kindBar = document.createElement("div");
    kindBar.id = "simple-kind";
    kindBar.setAttribute("role", "group");
    kindBar.setAttribute("aria-label", "Serie oder Film auswählen");
    tabs.before(kindBar);
  }
  const kindOptions = [["alle", "Alle"], ["serie", "Serie"], ["film", "Film"]];
  kindBar.innerHTML = kindOptions.map(([id, label]) =>
    `<button type="button" data-simple-kind="${id}" class="${state.simpleKind === id ? "on" : ""}" aria-pressed="${state.simpleKind === id}">${label}</button>`).join("")
    + newestToggleHtml();
  kindBar.querySelector(".newest-toggle").addEventListener("click", toggleNewestFirst);
  kindBar.hidden = state.mode !== "einfach";
  kindBar.querySelectorAll("[data-simple-kind]").forEach((btn) =>
    btn.addEventListener("click", () => {
      if (state.simpleKind === btn.dataset.simpleKind) return;
      state.simpleKind = btn.dataset.simpleKind;
      lsSet(LS.simpleKind, state.simpleKind);
      state.keepName = null;
      state.laterOrder = [];
      state.pinnedName = null;
      state.listLimit = 60;
      renderAll();
    }));
}
function renderAll() {
  renderModeSwitch();
  renderPlatformBar();
  renderExtraBar();
  renderTabs();
  const swipe = state.view === "wischen";
  $("#view-swipe").hidden = !swipe;
  $("#view-list").hidden = swipe;
  renderDeckSearch();
  if (swipe) renderSwipe(); else renderList();
  renderAside();
  const einfach = state.mode === "einfach";
  $("#tabs").hidden = einfach;
  $("#extra-bar").hidden = einfach;
  if (einfach) {
    $("#deck-search-wrap").hidden = true;
    $("#aside").hidden = true;
    $("#list-tools").hidden = true;
  } else {
    $("#list-tools").hidden = false;
  }
}

/* ---------------- Account-Dialog ---------------- */
// Wer auf diesem Gerät schon einen Account hatte, landet direkt im
// Einloggen statt bei „Account erstellen" (Malik, 2026-12-29: sonst
// kam erst die falsche Bestätigungs-Mail-Meldung und Einloggen ging
// erst beim zweiten Klick).
let authMode = lsGet("nextmovie-has-account-v1", false) ? "login" : "signup";
function closeAuth() {
  $("#auth-dialog").hidden = true;
  // Neu rendern, damit der Trailer auf der Karte startet
  // (er läuft nicht hinter dem offenen Anmeldefenster).
  renderAll();
}
function openAuth() {
  $("#auth-dialog").hidden = false;
  // Wegklickbar auch ohne Account (V18): Wer nur wischen will,
  // schließt das Fenster einfach. Listen bleiben gesperrt.
  $("#auth-close").hidden = false;
  if (!state.user && !$("#auth-guest")) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = "auth-guest";
    btn.textContent = "Ohne Anmelden nur wischen (Listen werden nicht gespeichert)";
    btn.addEventListener("click", closeAuth);
    $("#auth-switch").before(btn);
  }
  const guestBtn = $("#auth-guest");
  if (guestBtn) guestBtn.hidden = !!state.user;
  $("#auth-error").hidden = true;
  $("#auth-info").hidden = true;
  updateAuthMode();
  renderAll(); // Trailer läuft nicht hinter dem Fenster weiter
  setTimeout(() => $("#auth-email").focus(), 50);
}
function updateAuthMode() {
  $("#auth-title").textContent = authMode === "signup" ? "Account erstellen" : "Einloggen";
  $("#auth-submit").textContent = authMode === "signup" ? "Account erstellen" : "Einloggen";
  $("#auth-switch").textContent = authMode === "signup" ? "Schon einen Account? Einloggen" : "Noch kein Account? Erstellen";
  $("#auth-password").autocomplete = authMode === "signup" ? "new-password" : "current-password";
}
function authMessage(text, isError) {
  const err = $("#auth-error"), info = $("#auth-info");
  err.hidden = !isError; info.hidden = isError;
  (isError ? err : info).textContent = text;
}
function germanAuthError(msg) {
  const m = String(msg || "");
  if (/already registered|already exists/i.test(m)) return "Diese E-Mail hat schon einen Account. Bitte einloggen.";
  if (/invalid login credentials/i.test(m)) return "E-Mail oder Passwort stimmt nicht.";
  if (/email not confirmed/i.test(m)) return "Bitte erst die Bestätigungs-Mail öffnen und den Link antippen, dann einloggen.";
  if (/password/i.test(m) && /6|8|short|weak/i.test(m)) return "Passwort zu kurz: mindestens 8 Zeichen.";
  if (/rate limit|too many/i.test(m)) return "Zu viele Versuche. Bitte kurz warten und nochmal probieren.";
  if (/invalid email/i.test(m)) return "Diese E-Mail-Adresse sieht nicht gültig aus.";
  return m || "Das hat nicht geklappt. Bitte nochmal versuchen.";
}
function wireAuth() {
  $("#auth-close").addEventListener("click", closeAuth);
  $("#auth-dialog").addEventListener("click", (e) => { if (e.target.id === "auth-dialog") closeAuth(); });
  $("#auth-switch").addEventListener("click", () => { authMode = authMode === "signup" ? "login" : "signup"; updateAuthMode(); });
  $("#auth-resend").addEventListener("click", async () => {
    const email = $("#auth-email").value.trim();
    if (!email) { authMessage("Bitte oben deine E-Mail eintragen, dann „Bestätigungs-Mail erneut senden“ antippen.", true); return; }
    try {
      await authFetch("resend", {
        method: "POST",
        body: JSON.stringify({ type: "signup", email, options: { emailRedirectTo: location.origin + location.pathname } }),
      });
      authMessage("Bestätigungs-Mail ist erneut unterwegs. Bitte Postfach (auch Spam) prüfen und den Link antippen, dann einloggen.", false);
    } catch (e) { authMessage(germanAuthError(e.message), true); }
  });
  $("#auth-reset").addEventListener("click", async () => {
    const email = $("#auth-email").value.trim();
    if (!email) { authMessage("Bitte oben deine E-Mail eintragen, dann „Passwort vergessen“ antippen.", true); return; }
    try {
      await authFetch("recover", { method: "POST", body: JSON.stringify({ email, redirect_to: location.origin + location.pathname }) });
      authMessage("E-Mail zum Zurücksetzen ist unterwegs. Bitte Postfach (auch Spam) prüfen.", false);
    } catch (e) { authMessage(germanAuthError(e.message), true); }
  });
  $("#auth-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const email = $("#auth-email").value.trim();
    const password = $("#auth-password").value;
    if (authMode === "signup" && password.length < 8) {
      authMessage("Passwort muss mindestens 8 Zeichen haben.", true);
      return;
    }
    const submit = $("#auth-submit");
    submit.disabled = true;
    submit.textContent = "Bitte warten …";
    try {
      if (authMode === "signup") {
        const data = await authFetch("signup", {
          method: "POST",
          body: JSON.stringify({ email, password, options: { emailRedirectTo: location.origin + location.pathname } }),
        });
        if (data.access_token) {
          lsSet("nextmovie-has-account-v1", true);
          saveSession(data);
          $("#auth-dialog").hidden = true;
          await loadUserAndDecisions();
          toast("Account erstellt – du startest frisch mit allen Titeln offen. Deine Listen werden in deinem Account gespeichert.");
        } else if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
          // Diese E-Mail hat schon einen Account (Malik, 2026-12-29):
          // ehrlich sagen, dass er existiert, statt eine neue
          // Bestätigungs-Mail zu behaupten. Die „Fast fertig"-
          // Meldung gibt es nur bei wirklich neuer Registrierung.
          lsSet("nextmovie-has-account-v1", true);
          authMode = "login"; updateAuthMode();
          $("#auth-resend").hidden = true;
          authMessage("Dieser Account existiert bereits. Bitte melde dich an.", true);
        } else {
          lsSet("nextmovie-has-account-v1", true);
          authMessage("Fast fertig: Wir haben dir eine Bestätigungs-Mail geschickt. Erst den Link in der Mail antippen, dann hier einloggen. Ohne Bestätigung bleibt der Account gesperrt, damit niemand eine fremde E-Mail-Adresse benutzen kann.", false);
          $("#auth-resend").hidden = false;
          authMode = "login"; updateAuthMode();
        }
      } else {
        const data = await authFetch("token?grant_type=password", {
          method: "POST", body: JSON.stringify({ email, password }),
        });
        lsSet("nextmovie-has-account-v1", true);
        saveSession(data);
        $("#auth-dialog").hidden = true;
        await loadUserAndDecisions();
        toast("Eingeloggt. Deine Listen sind da.");
      }
    } catch (err) {
      if (/email not confirmed/i.test(String(err.message || ""))) $("#auth-resend").hidden = false;
      authMessage(germanAuthError(err.message), true);
    } finally {
      submit.disabled = false;
      updateAuthMode();
    }
  });
}

/* ---------------- Start ---------------- */
document.addEventListener("keydown", (e) => {
  if (state.view !== "wischen" || !$("#auth-dialog").hidden) return;
  const guestDlg = $("#guest-dialog");
  if (guestDlg && !guestDlg.hidden) return;
  if (e.target.matches("input, select, textarea")) return;
  const current = queue()[0];
  if (!current) return;
  const d = decisionOf(current);
  if (e.key === "ArrowLeft") decideAnimated(current, "geguckt", false);
  else if (e.key === "ArrowRight") decideAnimated(current, "will", d.favorite);
  else if (state.mode === "einfach") return;
  else if (e.key === "ArrowUp") decideAnimated(current, "geguckt", true);
  else if (e.key === "ArrowDown") decideAnimated(current, "nein", false);
});
$("#deck-search").addEventListener("input", (e) => {
  state.deckSearch = e.target.value;
  state.pinnedName = null;
  state.searchOpen = searching();
  renderAll();
});
$("#deck-search").addEventListener("focus", () => {
  if (searching()) { state.searchOpen = true; renderDeckSearch(); }
});
$("#deck-search").addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    const first = searchResults()[0];
    if (first) pickSearchResult(first.name);
  } else if (e.key === "Escape") {
    clearDeckSearch();
  }
});
$("#deck-search-clear").addEventListener("click", clearDeckSearch);
document.addEventListener("click", (e) => {
  if (state.searchOpen && !e.target.closest("#deck-search-wrap")) {
    state.searchOpen = false;
    renderDeckSearch();
  }
});
$("#search").addEventListener("input", (e) => {
  state.search = e.target.value;
  state.listLimit = 60;
  renderList();
});

function parseAuthHash() {
  if (!location.hash || !location.hash.includes("access_token=")) return;
  const params = new URLSearchParams(location.hash.slice(1));
  const accessToken = params.get("access_token");
  const refreshToken = params.get("refresh_token");
  if (accessToken && refreshToken) {
    saveSession({
      access_token: accessToken,
      refresh_token: refreshToken,
      expires_in: Number(params.get("expires_in") || 3600),
    });
  }
  history.replaceState(null, "", location.pathname + location.search);
}
(async function init() {
  parseAuthHash();
  wireAuth();
  try {
    state.titles = await loadTitles();
  } catch {
    $("#view-swipe").innerHTML = `<div class="empty"><h2>Titel konnten nicht geladen werden</h2><p>Bitte Internet prüfen und Seite neu laden.</p></div>`;
    return;
  }
  renderAccount();
  // Ohne gespeicherte Anmeldung kommt das Anmeldefenster
  // direkt (wegklickbar, V18) – vor dem ersten Rendern,
  // damit kein Trailer laut dahinter startet.
  if (!state.session) openAuth();
  renderAll();
  void loadUserAndDecisions();
})();
