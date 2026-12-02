// Samsung Device Image as a Cloudflare Worker: serves index.html, /api/product and /img/MODEL/COLOUR/TYPE.png
// Same flow as server.py (see README.md). Deploy: npx wrangler deploy
import page from './index.html';

const APP_ID = 'o5xg4fkos4';        // SCPMAgent's Samsung Cloud app id
const APP_VERSION = '3.3.11.2';
const CORE_SDK = '1.2.000012';
const DOS_SDK = '1.0.0807';
const CLIENT_MODEL = 'SM-T970', BUILD = 'T970XXS7DXH1', SDK = '30', RELEASE = '11';
const CSC = 'DBT', CC3 = 'DEU';
const MODEL_RE = /^[A-Z0-9-]{4,20}$/;
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

const ua = (lib, ver) =>
  `${CLIENT_MODEL}; ${BUILD}; com.samsung.android.scpm=${APP_VERSION}; android sdk=${SDK}, sw=${RELEASE}; ${lib}=${ver};`;

// DeviceId.generateStrongDeviceIDHash: PBKDF2WithHmacSHA1, salt "LINDOR", 30 rounds, 128 bits
async function strongId(s) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(s), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-1', salt: enc.encode('LINDOR'), iterations: 30 }, key, 128);
  return [...new Uint8Array(bits)].map(b => b.toString(16).padStart(2, '0')).join('');
}

const randHex = n => [...crypto.getRandomValues(new Uint8Array(n))]
  .map(b => b.toString(16).padStart(2, '0')).join('');

// one registered client per isolate; renewed by registering again
let session = null;

async function register() {
  let r = await fetch('https://ers.samsungcloud.com/ers/v1/endpoints', {
    headers: {
      'x-sc-app-id': APP_ID, 'x-sc-device-model': CLIENT_MODEL, 'x-sc-os-type': 'android',
      'x-sc-os-version': SDK, 'x-sc-network-mnc': '', 'x-sc-network-mcc': '',
      'x-sc-device-csc': CSC, 'x-sc-device-cc': CC3, 'User-Agent': ua('core', CORE_SDK),
    },
  });
  if (!r.ok) throw new Error(`endpoint discovery failed (${r.status})`);
  const ers = await r.json();
  // a random device: Samsung only sees hashes of made-up ids
  r = await fetch(`${ers.play}/identity/v2/device/register?deviceCurrentTime=${Date.now()}`, {
    method: 'POST',
    headers: {
      'User-Agent': ua('core', CORE_SDK), 'x-sc-app-id': APP_ID, 'Content-Type': 'application/json',
      'x-sc-cdid': await strongId(randHex(8)), 'x-sc-pdid': await strongId('R' + randHex(5).toUpperCase()),
    },
    body: JSON.stringify({
      app: { version: APP_VERSION, sdkVersion: CORE_SDK },
      device: {
        osType: 'android', osVersion: SDK, platformVersion: '30000', type: 'tablet',
        countryCode: CC3, modelName: CLIENT_MODEL, alias: 'Galaxy Tab S7+', osUserId: '0',
        osUserInfoFlag: '0', modelCode: CLIENT_MODEL, csc: CSC,
      },
    }),
  });
  if (!r.ok) throw new Error(`device registration failed (${r.status})`);
  const tok = (await r.json()).tokens.find(t => t.type === 'device');
  session = {
    odm: ers.odm,
    auth: 'Bearer ' + tok.accessToken,
    expires: Date.now() + ((tok.expiresIn || 3600) - 60) * 1000,
  };
}

async function samsung(path, init = {}) {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!session || Date.now() > session.expires) await register();
    const r = await fetch(session.odm + path, {
      ...init,
      headers: {
        'User-Agent': ua('dos', DOS_SDK), Authorization: session.auth, 'x-sc-network': 'wifi',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      },
    });
    if (r.status !== 401) return r;
    session = null;
  }
  throw new Error('Samsung refused the token');
}

async function post(path, body) {
  const r = await samsung(path, { method: 'POST', body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`product lookup failed (${r.status})`);
  return r.json();
}

// {colour code: product} for every colour Samsung has images of. There is no
// listing call. Colour codes are two letters (SM-S918BZKWXSP: ZK; one market's
// code for a colour can differ from another's, e.g. a Tab S7+ in Mystic Black
// is ZK or DB), so all 676 are asked for in batches of 100, the most one
// request takes, in parallel.
async function colours(model) {
  const codes = [...LETTERS].flatMap(a => [...LETTERS].map(b => a + b));
  const batches = [];
  for (let i = 0; i < codes.length; i += 100) batches.push(codes.slice(i, i + 100));
  const results = await Promise.all(batches.map(b => post('/pki/v2/products/fetch-by-model-names-and-colors',
    { modelNamesAndColors: b.map(c => ({ modelName: model, color: c })) })));
  let found = Object.assign({}, ...results.map(j => (j.products || {})[model] || {}));
  if (!Object.keys(found).length) {
    const d = ((await post('/pki/v2/products/fetch', { modelNames: [model] })).products || {})[model];
    if (d) found = { [d.color || 'ZZ']: d };
  }
  return found;
}

const json = (code, obj) => new Response(JSON.stringify(obj), {
  status: code, headers: { 'Content-Type': 'application/json' },
});

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    try {
      if (url.pathname === '/' || url.pathname === '/index.html')
        return new Response(page, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });

      if (url.pathname === '/api/product') {
        const model = (url.searchParams.get('model') || '').trim().toUpperCase();
        let colour = (url.searchParams.get('color') || '').trim().toUpperCase();
        if (!MODEL_RE.test(model)) return json(400, { error: 'Enter a model number such as SM-T970' });
        const cols = await colours(model);
        const codes = Object.keys(cols).sort();
        if (!codes.length) return json(404, { error: `Samsung has no product data for ${model}` });
        if (!cols[colour]) colour = cols.ZK ? 'ZK' : codes[0];
        const p = cols[colour];
        const smallest = imgs => [...imgs].sort((a, b) => a.file.size - b.file.size)[0];
        const imgs = [...(p.images || [])].sort((a, b) => b.file.size - a.file.size);
        return json(200, {
          modelCode: p.modelCode || model, model, marketingName: p.marketingName || model, color: colour,
          colors: codes.map(c => ({
            code: c,
            thumb: (cols[c].images || []).length ? `img/${model}/${c}/${smallest(cols[c].images).type}.png` : null,
          })),
          images: imgs.map(i => ({ type: i.type, name: i.name, size: i.file.size,
                                   url: `img/${model}/${colour}/${i.type}.png` })),
        });
      }

      const m = url.pathname.match(/^\/img\/([A-Z0-9-]{4,20})\/([A-Z]{2})\/([0-9]+)\.png$/);
      if (m) {
        const cache = caches.default;
        const hit = await cache.match(request);
        if (hit) return hit;
        const p = (await colours(m[1]))[m[2]];
        const it = p && (p.images || []).find(i => i.type === m[3]);
        if (!it) return json(404, { error: 'no such image' });
        const r = await samsung(it.file.downloadApi);
        if (!r.ok) return json(502, { error: `image download failed (${r.status})` });
        const res = new Response(r.body, {
          headers: {
            'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400',
            'Content-Disposition': `inline; filename="${m[1]}_${m[2]}_${m[3]}.png"`,
          },
        });
        ctx.waitUntil(cache.put(request, res.clone()));
        return res;
      }
      return json(404, { error: 'not found' });
    } catch (e) {
      return json(502, { error: String(e.message || e) });
    }
  },
};
