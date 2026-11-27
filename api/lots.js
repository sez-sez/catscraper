// GET /api/lots?q=słowo&cat=c/333-watches&max=5&unknown=0&debug=0
const H = {
  'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
  'accept-language': 'en-US,en;q=0.9',
  accept: 'text/html,application/json',
};

const walk = (o, f, seen = new Set()) => {
  if (!o || typeof o !== 'object' || seen.has(o)) return;
  seen.add(o);
  f(o);
  for (const v of Object.values(o)) walk(v, f, seen);
};

const money = (v) => {
  if (v == null) return null;
  if (typeof v === 'number') return v;
  if (typeof v === 'string') { const n = parseFloat(v.replace(',', '.')); return isNaN(n) ? null : n; }
  if (typeof v === 'object') return money(v.EUR ?? v.eur ?? v.amount ?? v.value);
  return null;
};

const priceOf = (o) =>
  money(o.currentBid ?? o.currentBidAmount ?? o.bidAmount ?? o.current_bid ?? o.price ?? o.startingBid);

const imgOf = (o) => {
  const c = o.image ?? o.imageUrl ?? o.thumbnail ?? o.images ?? o.imageUrls;
  const arr = Array.isArray(c) ? c : c ? [c] : [];
  return arr.map((x) => (typeof x === 'string' ? x : x?.url ?? x?.src ?? x?.large ?? x?.medium)).filter(Boolean);
};

function nextData(html) {
  const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  return m ? JSON.parse(m[1]) : null;
}

function collectLots(data) {
  const map = new Map();
  walk(data, (o) => {
    const id = o.id ?? o.lotId;
    const title = o.title ?? o.name;
    if ((typeof id === 'number' || /^\d{6,}$/.test(String(id))) && typeof title === 'string') {
      const images = imgOf(o);
      if (!images.length && priceOf(o) == null) return;
      const prev = map.get(String(id)) || {};
      map.set(String(id), {
        id: String(id),
        title,
        price: priceOf(o) ?? prev.price ?? null,
        images: images.length ? images : prev.images || [],
        closes: o.closingTime ?? o.closeTime ?? o.endTime ?? prev.closes ?? null,
      });
    }
  });
  return [...map.values()];
}

// Ceny często nie są w wynikach wyszukiwania - dociągamy je z wewnętrznego endpointu (nieudokumentowany!)
async function fillPrices(lots) {
  const missing = lots.filter((l) => l.price == null).map((l) => l.id);
  if (!missing.length) return;
  const base = process.env.BATCH_URL || 'https://www.catawiki.com/buyer/api/v3/bidding/lots?ids=';
  try {
    const r = await fetch(base + missing.slice(0, 50).join(','), { headers: H });
    const j = await r.json();
    walk(j, (o) => {
      const id = String(o.id ?? o.lotId ?? '');
      const l = lots.find((x) => x.id === id);
      const p = priceOf(o);
      if (l && p != null && l.price == null) l.price = p;
    });
  } catch (e) { /* zostaw price = null */ }
}

module.exports = async (req, res) => {
  const { q = '', cat = '', max = '5', unknown = '0', debug = '0' } = req.query;
  const limit = parseFloat(max) || 5;
  const path = String(cat).replace(/^https?:\/\/[^/]+/, '').replace(/^\/+(en|nl|de|fr|es|it)\//, '').replace(/^\/+/, '');
  const url = path
    ? `https://www.catawiki.com/en/${path}${q ? (path.includes('?') ? '&' : '?') + 'q=' + encodeURIComponent(q) : ''}`
    : `https://www.catawiki.com/en/s?q=${encodeURIComponent(q)}`;

  try {
    const r = await fetch(url, { headers: H });
    if (!r.ok) return res.status(502).json({ error: `Catawiki zwróciło ${r.status}`, url });
    const data = nextData(await r.text());
    if (!data) return res.status(502).json({ error: 'Brak __NEXT_DATA__ (blokada bota lub zmiana strony)', url });
    if (debug === '1') return res.status(200).json(data);

    const lots = collectLots(data);
    await fillPrices(lots);
    const out = lots
      .filter((l) => (l.price == null ? unknown === '1' : l.price <= limit))
      .map((l) => ({ ...l, url: `https://www.catawiki.com/en/l/${l.id}` }));

    res.setHeader('Cache-Control', 's-maxage=30, stale-while-revalidate=60');
    res.status(200).json({ source: url, found: lots.length, lots: out });
  } catch (e) {
    res.status(500).json({ error: String(e), url });
  }
};
