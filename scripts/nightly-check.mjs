// NextMovie – nächtliche Prüfung (läuft per GitHub Actions um 3 Uhr
// deutscher Zeit, siehe .github/workflows/nightly-check.yml).
//
// Was sie macht: Jeden Titel in der Supabase-Datenbank einzeln gegen
// JustWatch Deutschland prüfen und korrigieren, auf welcher Plattform
// (Netflix, Prime Video, Disney+, RTL+) er in Deutschland wirklich im
// Abo läuft – plus Zusatzkanäle, andere Abos, kostenlos mit Werbung
// und Kauf-/Leihpreise. Entscheidungen der Nutzer werden NICHT
// angefasst. Die Website bleibt dabei online, sie liest einfach die
// frischen Daten aus der Datenbank.
//
// Benötigte Umgebungsvariablen (als GitHub-Secrets, Anleitung Schritt 7):
//   SUPABASE_URL                 z. B. https://abcdefgh.supabase.co
//   SUPABASE_SERVICE_ROLE_KEY    geheimer Schlüssel, NUR hier verwenden
//
// Testlauf ohne Datenbank:  node scripts/nightly-check.mjs --dry-run

const DRY_RUN = process.argv.includes("--dry-run");
const SUPABASE_URL = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";

const PLATFORMS = ["netflix", "prime", "disney", "rtlplus"];
const PACKAGE_PLATFORM = { nfx: "netflix", nfa: "netflix", nfk: "netflix", amp: "prime", pva: "prime", dnp: "disney", rps: "rtlplus" };
const DIGITAL_STORES = new Set(["amz", "itu", "mds", "sks", "wki", "fmd", "etv", "vdb"]);
const IGNORED_PACKAGES = new Set(["jut", "jwt", "jst"]);
const SERVICE_LABELS = {
  "Paramount Plus": "Paramount+", "MGM Plus": "MGM+", "Apple TV": "Apple TV+",
  "Joyn Plus": "Joyn+", "Disney Plus": "Disney+", Arthaus: "Arthaus+",
  "Amazon Prime Video Free with Ads": "Prime Video kostenlos mit Werbung",
};

function classifyOffers(offers) {
  const platformSet = new Set();
  const extras = { channels: [], services: [], free: [], rent: null, buy: null };
  const seen = new Set();
  const push = (list, s) => { const k = `${s.id}|${s.via ?? ""}`; if (!seen.has(k)) { seen.add(k); list.push(s); } };
  const bestPrice = (current, offer) => {
    const value = offer.retailPrice
      ? Number(offer.retailPrice.replace("€", "").replace(/\./g, "").replace(",", ".").trim()) : NaN;
    const amazon = (current?.amazon ?? false) || offer.package.shortName === "amz";
    if (!Number.isFinite(value) || value <= 0) return current ? { ...current, amazon } : null;
    const price = `${value.toFixed(2).replace(".", ",")} €`;
    if (!current) return { price, amazon };
    const cur = Number(current.price.replace("€", "").replace(",", ".").trim());
    return value < cur ? { price, amazon } : { ...current, amazon };
  };
  for (const offer of offers) {
    const short = offer.package.shortName;
    const clear = offer.package.clearName;
    if (IGNORED_PACKAGES.has(short)) continue;
    const type = offer.monetizationType;
    if (type === "FLATRATE" || type === "FLATRATE_AND_BUY") {
      const platform = PACKAGE_PLATFORM[short];
      if (platform) { platformSet.add(platform); continue; }
      const via = /apple tv channel$/i.test(clear) ? "apple"
        : /channel$/i.test(clear) && /amazon/i.test(clear) ? "amazon" : null;
      const base = clear.replace(/\s+amazon channel$/i, "").replace(/\s+apple tv channel$/i, "")
        .replace(/^amazon\s+/i, "").replace(/\s+channel$/i, "").trim();
      push(via ? extras.channels : extras.services, { id: short, label: SERVICE_LABELS[base] ?? base, via });
    } else if (type === "FREE" || type === "ADS") {
      if (PACKAGE_PLATFORM[short] || short === "atp") continue;
      push(extras.free, { id: short, label: SERVICE_LABELS[clear] ?? clear, via: null });
    } else if (type === "RENT" && DIGITAL_STORES.has(short)) extras.rent = bestPrice(extras.rent, offer);
    else if (type === "BUY" && DIGITAL_STORES.has(short)) extras.buy = bestPrice(extras.buy, offer);
  }
  const byLabel = (a, b) => a.label.localeCompare(b.label, "de");
  extras.channels.sort(byLabel); extras.services.sort(byLabel); extras.free.sort(byLabel);
  return { platforms: PLATFORMS.filter((p) => platformSet.has(p)), extras };
}

const normalize = (s) => String(s || "").toLowerCase().normalize("NFD")
  .replace(/[̀-ͯ]/g, "").replace(/ß/g, "ss").replace(/[^a-z0-9]+/g, " ").trim();

const JUSTWATCH_QUERY = `query($country: Country!, $language: Language!, $first: Int!, $filter: TitleFilter) {
  popularTitles(country: $country, first: $first, filter: $filter) {
    edges { node { id objectType
      content(country: $country, language: $language) { title originalReleaseYear }
      offers(country: $country, platform: WEB) { monetizationType retailPrice(language: $language) package { shortName clearName } } } }
  }
}`;

async function justwatchSearch(name) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch("https://apis.justwatch.com/graphql", {
        method: "POST",
        headers: { "content-type": "application/json", "user-agent": "Mozilla/5.0" },
        body: JSON.stringify({
          variables: { country: "DE", language: "de", first: 10, filter: { searchQuery: name } },
          query: JUSTWATCH_QUERY,
        }),
        signal: AbortSignal.timeout(12000),
      });
      if (res.status === 429) { await new Promise((r) => setTimeout(r, 4000 * (attempt + 1))); continue; }
      if (!res.ok) return null;
      const data = await res.json().catch(() => null);
      const edges = data?.data?.popularTitles?.edges;
      if (!Array.isArray(edges)) return null;
      return edges.map((e) => e?.node).filter((n) => n && n.content);
    } catch {
      await new Promise((r) => setTimeout(r, 1200));
    }
  }
  return null;
}

function matchJustwatch(row, nodes) {
  const wantType = row.kind === "film" ? "MOVIE" : "SHOW";
  const candidates = nodes.filter((n) => n.objectType === wantType);
  const q = normalize(row.name);
  const strip = (x) => x.replace(/^(the|der|die|das|den|ein|eine) /, "");
  const yearOk = (n) => !row.year || !n.content.originalReleaseYear
    || Math.abs(n.content.originalReleaseYear - row.year) <= 1;
  const titleMatch = (n) => {
    const c = normalize(n.content.title);
    return c === q || strip(c) === strip(q) || c.startsWith(q + " ")
      || c.endsWith(" " + q) || strip(c).startsWith(strip(q) + " ");
  };
  const flatCount = (n) => (n.offers ?? []).filter((o) => o.monetizationType === "FLATRATE").length;
  const titleMatches = candidates.filter((n) => titleMatch(n) && yearOk(n));
  const first = candidates[0];
  const firstOk = first && row.year && first.content.originalReleaseYear
    && Math.abs(first.content.originalReleaseYear - row.year) <= 1 ? first : null;
  if (titleMatches.some((n) => flatCount(n) > 0)) {
    return [...titleMatches].sort((a, b) => flatCount(b) - flatCount(a))[0] ?? null;
  }
  if (firstOk && flatCount(firstOk) > 0) return firstOk;
  if (titleMatches.length > 0) return titleMatches[0];
  return firstOk;
}

async function supabaseFetch(path, options = {}) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...options,
    headers: {
      apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`,
      "Content-Type": "application/json", ...(options.headers || {}),
    },
  });
  if (!res.ok) throw new Error(`Supabase ${path}: HTTP ${res.status} ${await res.text()}`);
  return res.status === 204 ? null : res.json().catch(() => null);
}

async function loadAllTitles() {
  const all = [];
  for (let offset = 0; ; offset += 1000) {
    const rows = await supabaseFetch(
      `titles?select=id,name,kind,year,platforms&order=id.asc&limit=1000&offset=${offset}`,
    );
    all.push(...rows);
    if (rows.length < 1000) break;
  }
  return all;
}

async function main() {
  let titles;
  if (DRY_RUN) {
    const { readFile } = await import("node:fs/promises");
    const data = JSON.parse(await readFile(new URL("../data/titles.json", import.meta.url), "utf8"));
    titles = data.titles.slice(0, 12);
    console.log(`Testlauf: prüfe ${titles.length} Titel, schreibe nichts.`);
  } else {
    if (!SUPABASE_URL || !SERVICE_KEY) {
      console.error("FEHLER: SUPABASE_URL und SUPABASE_SERVICE_ROLE_KEY müssen als GitHub-Secrets gesetzt sein (ANLEITUNG.txt Schritt 7).");
      process.exit(1);
    }
    titles = await loadAllTitles();
    console.log(`Prüfe ${titles.length} Titel gegen JustWatch Deutschland …`);
  }

  let checked = 0, corrected = 0, unmatched = 0, unavailable = 0;
  let index = 0;
  async function worker() {
    while (index < titles.length) {
      const row = titles[index++];
      const nodes = await justwatchSearch(row.name);
      const matched = nodes ? matchJustwatch(row, nodes) : null;
      const checkedAt = new Date().toISOString();
      if (matched) {
        const { platforms, extras } = classifyOffers(matched.offers ?? []);
        if (JSON.stringify(platforms) !== JSON.stringify(row.platforms ?? [])) corrected += 1;
        const hasExtras = extras.channels.length + extras.services.length + extras.free.length > 0 || extras.rent || extras.buy;
        if (platforms.length === 0 && !hasExtras) unavailable += 1;
        if (DRY_RUN) {
          console.log(`- ${row.name}: ${platforms.join(", ") || "keine Hauptplattform"}${hasExtras ? " + Zusatzangebote" : ""}`);
        } else {
          await supabaseFetch(`titles?id=eq.${row.id}`, {
            method: "PATCH",
            body: JSON.stringify({
              platforms, extra_offers: extras, german_title: matched.content.title,
              justwatch_id: matched.id, availability_checked_at: checkedAt,
            }),
          });
        }
      } else {
        unmatched += 1;
        if (!DRY_RUN) {
          await supabaseFetch(`titles?id=eq.${row.id}`, {
            method: "PATCH",
            body: JSON.stringify({ availability_checked_at: checkedAt }),
          });
        }
      }
      checked += 1;
      if (checked % 200 === 0) console.log(`  … ${checked}/${titles.length}`);
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, titles.length) }, worker));
  console.log(`Fertig: ${checked} geprüft, ${corrected} Plattform-Angaben korrigiert, ${unavailable} gerade nirgends verfügbar, ${unmatched} ohne sicheren Treffer (Angabe bleibt).`);
}

main().catch((e) => { console.error(e); process.exit(1); });
