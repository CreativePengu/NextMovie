// Cloudflare Worker: liefert die Website-Dateien aus und findet unter
// /api/trailer die YouTube-Video-ID eines Trailers.
// (Vorher Pages Function in functions/api/trailer.js – Cloudflare legt
// neue Git-Projekte aber als Worker an, deshalb jetzt hier.)
// Es wird NICHTS heruntergeladen oder kopiert – die Website bettet den
// Trailer nur als offizielle YouTube-Einbettung ein.
// Deutsch: Suche "<Titel> <Jahr> Trailer deutsch", Bewertung wie in der
// NextMovie-App (deutsch/Netflix-Deutschland/KinoCheck/offiziell/Dauer,
// Abzug für Reaction/Review/Clip/Fortsetzung) + oEmbed-Prüfung, ob das
// Video einbettbar ist. Englisch entsprechend. Die Antwort enthält
// zusätzlich channel/isKinocheck, und /api/trailer-channel?id=… nennt
// den Kanal zu einer bekannten Video-ID (V16: KinoCheck-Intro wird im
// Frontend ab Sekunde 3 übersprungen). Kein Treffer in der
// Wunschsprache -> Treffer in der anderen Sprache, ehrlich beschriftet.

const HEADERS = {
  "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
  "accept-language": "de-DE,de;q=0.9",
};

function normalize(s) {
  return String(s || "").toLowerCase().normalize("NFD")
    .replace(/[̀-ͯ]/g, "").replace(/ß/g, "ss")
    .replace(/[^a-z0-9]+/g, " ").trim();
}
const isRecord = (v) => typeof v === "object" && v !== null;

function parseYtResults(html) {
  const match = html.match(/var ytInitialData = (\{.*?\});<\/script>/s);
  if (!match) return [];
  let data;
  try { data = JSON.parse(match[1]); } catch { return []; }
  const out = [];
  const seen = new Set();
  const runsText = (v) => isRecord(v) && Array.isArray(v.runs)
    ? v.runs.map((r) => (isRecord(r) && typeof r.text === "string" ? r.text : "")).join("") : "";
  const walk = (node) => {
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (!isRecord(node)) return;
    if (isRecord(node.videoRenderer)) {
      const v = node.videoRenderer;
      const videoId = typeof v.videoId === "string" ? v.videoId : "";
      if (/^[\w-]{11}$/.test(videoId) && !seen.has(videoId)) {
        seen.add(videoId);
        const length = isRecord(v.lengthText) && typeof v.lengthText.simpleText === "string" ? v.lengthText.simpleText : "";
        const parts = length.split(":").map(Number);
        const seconds = parts.length >= 2 && parts.every(Number.isFinite)
          ? parts.reduce((acc, p) => acc * 60 + p, 0) : null;
        out.push({ videoId, title: runsText(v.title), channel: runsText(v.ownerText), seconds });
      }
    }
    Object.values(node).forEach(walk);
  };
  walk(data);
  return out;
}

function isKinocheckName(value) {
  const norm = String(value || "").toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "");
  return norm.startsWith("kinocheck") || norm.includes("youtubecomkinocheck");
}

async function oembedInfo(videoId) {
  try {
    const url = `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}&format=json`;
    const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    const data = await res.json();
    return {
      channel: typeof data.author_name === "string" ? data.author_name : "",
      authorUrl: typeof data.author_url === "string" ? data.author_url : "",
    };
  } catch { return null; }
}

async function embeddable(videoId) {
  return (await oembedInfo(videoId)) !== null;
}

async function searchTrailer(name, year, language) {
  const coreName = name.replace(/\s*\([^)]*\)\s*$/, "").trim();
  const query = language === "de"
    ? `${coreName} ${year || ""} Trailer deutsch`.trim()
    : `${coreName} ${year || ""} official trailer`.trim();
  const locale = language === "de" ? "hl=de&gl=DE" : "hl=en&gl=US";
  const res = await fetch(
    `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}&${locale}`,
    { headers: HEADERS, signal: AbortSignal.timeout(8000) },
  );
  if (!res.ok) return null;
  const candidates = parseYtResults(await res.text());
  const coreNorm = normalize(coreName);
  const coreWords = coreNorm.split(" ").filter((w) => w.length >= 3);
  const sequel = coreNorm.match(/\s([2-9])$/);
  const scored = candidates.map((c, index) => {
    const t = normalize(c.title);
    const channel = normalize(c.channel);
    let score = Math.max(0, 30 - index * 2);
    if (!t.includes("trailer") && !t.includes("teaser")) return { c, score: -100 };
    const german = t.includes("deutsch") || t.includes("german")
      || channel.includes("netflix deutschland") || channel.includes("kinocheck");
    if (language === "de" && !german) return { c, score: -100 };
    if (language === "en" && german) score -= 60;
    if (/(reaction|review|kritik|erklaert|breakdown|fanmade|fan made|concept|parodie|zusammengefasst|clip)/.test(t)) score -= 60;
    const matched = coreWords.filter((w) => t.includes(w)).length;
    if (coreWords.length > 0 && matched === 0) return { c, score: -100 };
    score += matched * 15;
    if (t.startsWith(coreNorm)) score += 30;
    else if (t.includes(coreNorm)) score += 20;
    if (language === "de") {
      if (t.includes("deutsch") || t.includes("german")) score += 25;
      if (channel.includes("netflix deutschland")) score += 30;
      if (channel.includes("kinocheck")) score += 25;
    } else if (channel === "netflix" || channel.startsWith("netflix ")) score += 25;
    if (t.includes("offizieller trailer") || t.includes("official trailer")) score += 15;
    if (t.includes("teaser")) score -= 12;
    if (year && t.includes(String(year))) score += 10;
    const afterCore = t.startsWith(coreNorm) ? t.slice(coreNorm.length).trimStart() : "";
    const titleSequel = afterCore.match(/^([2-9])\b/);
    if (titleSequel && (!sequel || titleSequel[1] !== sequel[1])) score -= 45;
    if (/(?:staffel|season|teil|part)\s*[2-9]/.test(t)) score -= 6;
    if (c.seconds !== null) {
      if (c.seconds < 25 || c.seconds > 330) score -= 50;
      else if (c.seconds >= 60 && c.seconds <= 240) score += 10;
    }
    return { c, score };
  }).filter((x) => x.score > 40).sort((a, b) => b.score - a.score);
  for (const { c } of scored.slice(0, 3)) {
    const info = await oembedInfo(c.videoId);
    if (info) {
      const channel = info.channel || c.channel || "";
      return {
        youtubeId: c.videoId, trailerTitle: c.title, language,
        channel, authorUrl: info.authorUrl,
        isKinocheck: isKinocheckName(channel) || isKinocheckName(info.authorUrl),
      };
    }
  }
  return null;
}

async function handleTrailer(request) {
  const url = new URL(request.url);
  const name = (url.searchParams.get("name") || "").slice(0, 200);
  const year = (url.searchParams.get("year") || "").slice(0, 4);
  const lang = url.searchParams.get("lang") === "en" ? "en" : "de";
  if (!name) return Response.json({ error: "name fehlt" }, { status: 400 });
  try {
    let found = await searchTrailer(name, year, lang);
    if (!found) found = await searchTrailer(name, year, lang === "de" ? "en" : "de");
    if (!found) return Response.json({ error: "kein Trailer gefunden" }, { status: 404 });
    return Response.json(found, {
      headers: { "Cache-Control": "public, max-age=86400" },
    });
  } catch {
    return Response.json({ error: "Trailer-Suche fehlgeschlagen" }, { status: 502 });
  }
}

async function handleTrailerChannel(request) {
  const url = new URL(request.url);
  const id = url.searchParams.get("id") || "";
  if (!/^[\w-]{11}$/.test(id)) return Response.json({ error: "id fehlt" }, { status: 400 });
  const info = await oembedInfo(id);
  if (!info) return Response.json({ error: "Kanal nicht gefunden" }, { status: 404 });
  return Response.json({
    youtubeId: id, channel: info.channel, authorUrl: info.authorUrl,
    isKinocheck: isKinocheckName(info.channel) || isKinocheckName(info.authorUrl),
  }, { headers: { "Cache-Control": "public, max-age=604800" } });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/trailer-channel") {
      if (request.method !== "GET") {
        return Response.json({ error: "nur GET" }, { status: 405 });
      }
      return handleTrailerChannel(request);
    }
    if (url.pathname === "/api/trailer") {
      if (request.method !== "GET") {
        return Response.json({ error: "nur GET" }, { status: 405 });
      }
      return handleTrailer(request);
    }
    if (url.pathname.startsWith("/api/")) {
      return Response.json({ error: "nicht gefunden" }, { status: 404 });
    }
    return env.ASSETS.fetch(request);
  },
};
