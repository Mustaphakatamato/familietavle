// Familietavle – fælles data mellem iPad og telefoner.
// Kræver to ting i Vercel-projektet:
//   1) Upstash for Redis (Storage → Upstash), som giver KV_REST_API_URL og KV_REST_API_TOKEN
//   2) Miljøvariablen FAMILIE_KODE (den kode, I skriver på hver enhed)
// Data ligger i ét Redis-hash pr. familie med små felter:
//   e:<id> aftaler · d:<dato>:<barn> flueben · c:<navn> indstillinger · p:<barn> billeder
// Flueben (d:) flettes pr. opgave, så to enheder aldrig overskriver hinandens flueben.
// Før dagens første ændring gemmes en kopi af det hele (sikkerhedskopi, 30 dage).

const crypto = require('crypto');

const FIELD = /^[edcp]:[A-Za-z0-9:_.-]{1,80}$/;
const BAK_ID = /^\d{4}-\d\d-\d\d(T\d{4})?$/;
const MAX_OPS = 300;
const MAX_VAL = 20000;
const BAK_DAYS = 30;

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

function flatten(obj, skip) {
  const out = [];
  for (const k of Object.keys(obj)) if (!skip || !skip(k)) out.push(k, obj[k]);
  return out;
}

function parseObj(s) {
  try { const o = JSON.parse(s); return o && typeof o === 'object' && !Array.isArray(o) ? o : null; } catch (e) { return null; }
}

// Dato og klokkeslæt i Danmark
function cph() {
  const p = {};
  for (const x of new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Copenhagen', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date())) p[x.type] = x.value;
  return { day: p.year + '-' + p.month + '-' + p.day, hm: (p.hour === '24' ? '00' : p.hour) + p.minute };
}

// Finder Upstash-nøglerne uanset hvilket præfiks Vercel har givet dem
// (KV_REST_API_URL, UPSTASH_REDIS_REST_URL, STORAGE_KV_REST_API_URL osv.)
function findEnv(kind) {
  const env = process.env;
  const direct = kind === 'url'
    ? ['KV_REST_API_URL', 'UPSTASH_REDIS_REST_URL']
    : ['KV_REST_API_TOKEN', 'UPSTASH_REDIS_REST_TOKEN'];
  for (const k of direct) if (env[k]) return env[k];
  const re = kind === 'url' ? /(REST_API_URL|REDIS_REST_URL)$/ : /(REST_API_TOKEN|REDIS_REST_TOKEN)$/;
  for (const k of Object.keys(env)) {
    if (re.test(k) && !/READ_ONLY/.test(k) && env[k]) return env[k];
  }
  return '';
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  const url = findEnv('url').replace(/\/+$/, '');
  const token = findEnv('token');
  const code = (process.env.FAMILIE_KODE || '').trim();
  const q = req.query || {};

  // Opsætnings-tjek uden hemmeligheder: /api/sync?check=1
  if (req.method === 'GET' && q.check) {
    return res.end(JSON.stringify({ database: !!(url && token), familiekode: code.length >= 6 }));
  }

  if (!url || !token || code.length < 6) {
    const missing = [];
    if (!url || !token) missing.push('database');
    if (code.length < 6) missing.push('familiekode');
    res.statusCode = 503;
    return res.end(JSON.stringify({ error: 'not_configured', missing }));
  }

  const given = req.headers['x-fam'] || '';
  if (!safeEqual(given, code)) {
    res.statusCode = 401;
    return res.end(JSON.stringify({ error: 'bad_code' }));
  }

  const h = crypto.createHash('sha256').update(code).digest('hex').slice(0, 24);
  const key = 'fam:' + h;
  const bakIndex = 'baks:' + h;
  const bakKey = (id) => 'bak:' + h + ':' + id;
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

  // Kommandoer, der gemmer en kopi af hele tavlen under id
  function backupCmds(id, all) {
    const flat = flatten(all, (k) => k === '_rev');
    if (!flat.length) return [];
    return [
      ['DEL', bakKey(id)],
      ['HSET', bakKey(id), ...flat],
      ['EXPIRE', bakKey(id), (BAK_DAYS + 5) * 86400],
      ['ZADD', bakIndex, Date.now(), id],
      ['ZREMRANGEBYRANK', bakIndex, 0, -(BAK_DAYS + 1)],
    ];
  }

  function reply(rev, flat) {
    const data = toObject(flat);
    delete data._rev;
    return res.end(JSON.stringify({ rev, data }));
  }

  try {
    if (req.method === 'GET') {
      // Liste over sikkerhedskopier: /api/sync?backups=1
      if (q.backups) {
        const [ids] = await pipeline([['ZREVRANGE', bakIndex, 0, BAK_DAYS]]);
        const list = Array.isArray(ids) ? ids.filter((x) => BAK_ID.test(x)) : [];
        if (!list.length) return res.end(JSON.stringify({ backups: [] }));
        const keys = await pipeline(list.map((id) => ['HKEYS', bakKey(id)]));
        const out = [];
        list.forEach((id, i) => {
          const ks = Array.isArray(keys[i]) ? keys[i] : [];
          if (!ks.length) return;
          let ev = 0, dd = 0;
          for (const k of ks) { if (k.startsWith('e:')) ev++; else if (k.startsWith('d:')) dd++; }
          out.push({ id, events: ev, days: dd });
        });
        return res.end(JSON.stringify({ backups: out }));
      }
      const known = parseInt(q.rev, 10);
      const [revRaw] = await pipeline([['HGET', key, '_rev']]);
      const rev = parseInt(revRaw || '0', 10);
      if (rev > 0 && rev === known) return res.end(JSON.stringify({ rev }));
      const [all] = await pipeline([['HGETALL', key]]);
      return reply(rev, all);
    }

    if (req.method === 'POST') {
      let body = req.body;
      if (typeof body === 'string') {
        try { body = JSON.parse(body); } catch (e) { body = null; }
      }
      const now = cph();

      // Gendan en sikkerhedskopi. Tavlen, som den er lige nu, gemmes først.
      if (body && typeof body.restore === 'string') {
        const id = body.restore;
        if (!BAK_ID.test(id)) { res.statusCode = 400; return res.end(JSON.stringify({ error: 'bad_backup' })); }
        const [bak, cur] = await pipeline([['HGETALL', bakKey(id)], ['HGETALL', key]]);
        const b = toObject(bak), c = toObject(cur);
        if (!Object.keys(b).length) { res.statusCode = 404; return res.end(JSON.stringify({ error: 'no_backup' })); }
        const rev = parseInt(c._rev || '0', 10) + 1;
        const cmds = backupCmds(now.day + 'T' + now.hm, c);
        cmds.push(['DEL', key]);
        const flat = flatten(b, (k) => k === '_rev');
        if (flat.length) cmds.push(['HSET', key, ...flat]);
        cmds.push(['HSET', key, '_rev', String(rev)]);
        cmds.push(['HGETALL', key]);
        const results = await pipeline(cmds);
        return reply(rev, results[results.length - 1]);
      }

      const ops = body && Array.isArray(body.ops) ? body.ops : null;
      if (!ops || ops.length > MAX_OPS) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ error: 'bad_ops' }));
      }
      const valid = ops.filter((op) => op && typeof op.k === 'string' && FIELD.test(op.k) &&
        (op.v === null || (typeof op.v === 'string' && op.v.length <= MAX_VAL)));
      const dSets = valid.filter((op) => op.k.startsWith('d:') && op.v !== null);

      // Læs dagens backup-markør og de flueben, der skal flettes
      const pre = await pipeline([['GET', 'bakd:' + h], ...dSets.map((op) => ['HGET', key, op.k])]);
      const cmds = [];
      if (pre[0] !== now.day) {
        const [all] = await pipeline([['HGETALL', key]]);
        const bc = backupCmds(now.day, toObject(all));
        if (bc.length) cmds.push(...bc, ['SET', 'bakd:' + h, now.day, 'EX', 3 * 86400]);
      }
      const existing = {};
      dSets.forEach((op, i) => { existing[op.k] = pre[i + 1]; });
      for (const op of valid) {
        if (op.v === null) { cmds.push(['HDEL', key, op.k]); continue; }
        let v = op.v;
        if (op.k.startsWith('d:')) {
          const inc = parseObj(v), old = parseObj(existing[op.k]);
          if (inc && old) v = JSON.stringify(Object.assign(old, inc));
        }
        cmds.push(['HSET', key, op.k, v]);
      }
      cmds.push(['HINCRBY', key, '_rev', 1]);
      cmds.push(['HGETALL', key]);
      const results = await pipeline(cmds);
      const rev = parseInt(results[results.length - 2], 10);
      return reply(rev, results[results.length - 1]);
    }

    res.statusCode = 405;
    return res.end(JSON.stringify({ error: 'method' }));
  } catch (e) {
    res.statusCode = 502;
    return res.end(JSON.stringify({ error: 'storage', detail: String(e && e.message || e).slice(0, 120) }));
  }
};
