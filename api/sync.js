// Familietavle – fælles data mellem iPad og telefoner.
// Kræver to ting i Vercel-projektet:
//   1) Upstash for Redis (Storage → Upstash), som giver KV_REST_API_URL og KV_REST_API_TOKEN
//   2) Miljøvariablen FAMILIE_KODE (den kode, I skriver på hver enhed)
// Data ligger i ét Redis-hash pr. familie med små felter (e:<id>, d:<dato>:<barn>, c:<navn>),
// så to ændringer kun støder sammen, hvis de rammer det samme felt.

const crypto = require('crypto');

const FIELD = /^[edc]:[A-Za-z0-9:_.-]{1,80}$/;
const MAX_OPS = 300;
const MAX_VAL = 20000;

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  if (x.length !== y.length) return false;
  return crypto.timingSafeEqual(x, y);
}

function toObject(flat) {
  const out = {};
  if (Array.isArray(flat)) {
    for (let i = 0; i + 1 < flat.length; i += 2) out[flat[i]] = flat[i + 1];
  } else if (flat && typeof flat === 'object') {
    Object.assign(out, flat);
  }
  return out;
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  const url = (process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '').replace(/\/+$/, '');
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '';
  const code = process.env.FAMILIE_KODE || '';
  if (!url || !token || code.length < 6) {
    res.statusCode = 503;
    return res.end(JSON.stringify({ error: 'not_configured' }));
  }

  const given = req.headers['x-fam'] || '';
  if (!safeEqual(given, code)) {
    res.statusCode = 401;
    return res.end(JSON.stringify({ error: 'bad_code' }));
  }

  const key = 'fam:' + crypto.createHash('sha256').update(code).digest('hex').slice(0, 24);
  const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };

  async function pipeline(cmds) {
    const r = await fetch(url + '/pipeline', { method: 'POST', headers, body: JSON.stringify(cmds) });
    if (!r.ok) throw new Error('redis_http_' + r.status);
    const j = await r.json();
    return j.map((x) => {
      if (x && x.error) throw new Error(x.error);
      return x ? x.result : null;
    });
  }

  try {
    if (req.method === 'GET') {
      const q = req.query || {};
      const known = parseInt(q.rev, 10);
      const [revRaw] = await pipeline([['HGET', key, '_rev']]);
      const rev = parseInt(revRaw || '0', 10);
      if (rev > 0 && rev === known) return res.end(JSON.stringify({ rev }));
      const [all] = await pipeline([['HGETALL', key]]);
      const data = toObject(all);
      delete data._rev;
      return res.end(JSON.stringify({ rev, data }));
    }

    if (req.method === 'POST') {
      let body = req.body;
      if (typeof body === 'string') {
        try { body = JSON.parse(body); } catch (e) { body = null; }
      }
      const ops = body && Array.isArray(body.ops) ? body.ops : null;
      if (!ops || ops.length > MAX_OPS) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ error: 'bad_ops' }));
      }
      const cmds = [];
      for (const op of ops) {
        if (!op || typeof op.k !== 'string' || !FIELD.test(op.k)) continue;
        if (op.v === null) cmds.push(['HDEL', key, op.k]);
        else if (typeof op.v === 'string' && op.v.length <= MAX_VAL) cmds.push(['HSET', key, op.k, op.v]);
      }
      cmds.push(['HINCRBY', key, '_rev', 1]);
      cmds.push(['HGETALL', key]);
      const results = await pipeline(cmds);
      const rev = parseInt(results[results.length - 2], 10);
      const data = toObject(results[results.length - 1]);
      delete data._rev;
      return res.end(JSON.stringify({ rev, data }));
    }

    res.statusCode = 405;
    return res.end(JSON.stringify({ error: 'method' }));
  } catch (e) {
    res.statusCode = 502;
    return res.end(JSON.stringify({ error: 'storage', detail: String(e && e.message || e).slice(0, 120) }));
  }
};
