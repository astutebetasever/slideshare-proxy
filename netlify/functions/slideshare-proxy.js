// slideshare-proxy (Netlify): GET /.netlify/functions/slideshare-proxy?url=<slideshare-url>
// Fetches SlideShare HTML, parses slide images, returns JSON. CORS: *
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Content-Type': 'application/json; charset=utf-8'
};
const reply = (statusCode, obj, extra) => ({ statusCode, headers: { ...CORS, ...(extra || {}) }, body: JSON.stringify(obj) });

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: CORS, body: '' };
  const q = event.queryStringParameters || {};
  const raw = q.url || q.u || '';
  if (!raw) return reply(400, { error: 'Missing url parameter', usage: '/.netlify/functions/slideshare-proxy?url=https://www.slideshare.net/slideshow/example/123' });
  let target;
  try { target = new URL(raw); } catch { return reply(400, { error: 'Invalid url' }); }
  if (!/(^|\.)slideshare\.net$/i.test(target.hostname)) return reply(400, { error: 'Only slideshare.net URLs are allowed' });
  try {
    const upstream = await fetch(target.toString(), { redirect: 'follow', headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36', 'Accept': 'text/html,application/xhtml+xml', 'Accept-Language': 'en-US,en;q=0.9' } });
    const html = await upstream.text();
    if (!upstream.ok) return reply(502, { error: 'SlideShare fetch failed', status: upstream.status, source: target.toString() });
    const clean = html.replace(/\\u002F/gi, '/').replace(/\\\//g, '/').replace(/&amp;/g, '&');
    const titleMatch = clean.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i) || clean.match(/<title[^>]*>([^<]+)<\/title>/i);
    const found = clean.match(/https?:\/\/[^"'\s<>]+?\.(?:jpg|jpeg|png|webp)(?:\?[^"'\s<>]*)?/gi) || [];
    const bySlide = new Map();
    for (const item of found) {
      const url = item.replace(/[),.;]+$/, '');
      if (!/slidesharecdn\.com/i.test(url)) continue;
      if (/thumbnail|avatar|logo|sprite/i.test(url)) continue;
      const m = url.match(/^(.*?)-(\d+)-(\d+)\.(?:jpg|jpeg|png|webp)/i);
      const key = m ? m[1] + '-' + m[2] : url.split('?')[0];
      const width = m ? parseInt(m[3], 10) : 0;
      const index = m ? parseInt(m[2], 10) : null;
      const prev = bySlide.get(key);
      if (!prev || width > prev.width) bySlide.set(key, { index, width, url });
    }
    const slides = [...bySlide.values()].sort((a, b) => (a.index || 0) - (b.index || 0));
    return reply(200, { title: titleMatch ? titleMatch[1].trim() : null, source: target.toString(), count: slides.length, images: slides.map(s => s.url), slides }, { 'Cache-Control': 'public, max-age=3600, stale-while-revalidate=86400' });
  } catch (e) {
    return reply(502, { error: 'Fetch failed', message: String((e && e.message) || e) });
  }
};
