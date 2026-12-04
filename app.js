// Samsung Device Image: serves index.html, /api/product and /img/MODEL/COLOUR/TYPE.png
// Same flow as server.py (see README.md). Runs on Vercel (api/handler.js) and
// Cloudflare Workers (worker.js); both hand requests to handle() below.

const APP_ID = 'o5xg4fkos4';        // SCPMAgent's Samsung Cloud app id
const APP_VERSION = '3.3.11.2';
const CORE_SDK = '1.2.000012';
const DOS_SDK = '1.0.0807';
const CLIENT_MODEL = 'SM-T970', BUILD = 'T970XXS7DXH1', SDK = '30', RELEASE = '11';
const CSC = 'DBT', CC3 = 'DEU';
const MODEL_RE = /^[A-Z0-9][A-Z0-9/-]{3,23}$/;
const NO_COLOUR = '00';            // a product without colour variants
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

// Credit wherever an image from here is used (see LICENSE): in every API
// answer, every image's headers and inside every PNG (tEXt chunks)
const REPO = 'https://github.com/JeyKul/Samsung_Device_Image';
const CREDIT = {
  required: true,
  text: `Image: Samsung Device Image by JeyKul (${REPO.replace('https://', '')})`,
  html: `Image: <a href="${REPO}">Samsung Device Image by JeyKul</a>`,
  notice: 'Free to use, but wherever you publish an image from here, credit "Samsung Device Image by JeyKul". The images belong to Samsung.',
  license: `${REPO}/blob/main/LICENSE`,
};
const CREDIT_HEADERS = {
  'X-Credit-Required': 'Samsung Device Image by JeyKul - ' + REPO,
  Link: `<${CREDIT.license}>; rel="license"`,
};
const PNG_CREDIT = [
  ['Source', `Samsung Device Image by JeyKul - ${REPO}`],
  ['Copyright', 'Image (c) Samsung Electronics Co., Ltd.'],
  ['Disclaimer', `Credit "Samsung Device Image by JeyKul" wherever this image is published. See ${CREDIT.license}`],
];

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = bytes => {
  let c = 0xFFFFFFFF;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
};

// the PNG with the credit as text chunks right after its header (IHDR)
function withCredit(png) {
  const IHDR_END = 8 + 8 + 13 + 4;
  if (png.length < IHDR_END || String.fromCharCode(...png.slice(12, 16)) !== 'IHDR') return png;
  const enc = new TextEncoder();
  const chunks = PNG_CREDIT.map(([key, text]) => {
    const data = new Uint8Array([...enc.encode('tEXt' + key), 0, ...enc.encode(text)]);
    const out = new Uint8Array(data.length + 8);
    const v = new DataView(out.buffer);
    v.setUint32(0, data.length - 4);
    out.set(data, 4);
    v.setUint32(4 + data.length, crc32(data));
    return out;
  });
  const out = new Uint8Array(png.length + chunks.reduce((n, c) => n + c.length, 0));
  let at = IHDR_END;
  out.set(png.slice(0, IHDR_END));
  for (const c of chunks) { out.set(c, at); at += c.length; }
  out.set(png.slice(IHDR_END), at);
  return out;
}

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
let session = null, registering = null;

async function register() {
  let r = await fetch('https://ers.samsungcloud.com/ers/v1/endpoints', {
    headers: {
      'x-sc-app-id': APP_ID, 'x-sc-device-model': CLIENT_MODEL, 'x-sc-os-type': 'android',
      'x-sc-os-version': SDK, 'x-sc-network-mnc': '', 'x-sc-network-mcc': '',
      'x-sc-device-csc': CSC, 'x-sc-device-cc': CC3, 'User-Agent': ua('core', CORE_SDK),
    },
  });
  if (!r.ok) throw new Error(`endpoint discovery failed (${r.status} ${await why(r)})`);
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
  if (!r.ok) throw new Error(`device registration failed (${r.status} ${await why(r)})`);
  const tok = (await r.json()).tokens.find(t => t.type === 'device');
  session = {
    odm: ers.odm,
    auth: 'Bearer ' + tok.accessToken,
    expires: Date.now() + ((tok.expiresIn || 3600) - 60) * 1000,
  };
}

async function samsung(path, init = {}) {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!session || Date.now() > session.expires) {
      // parallel requests (the colour scan) wait for one registration, not one each
      registering ??= register().finally(() => { registering = null; });
      await registering;
    }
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

// Samsung's own reason ("rmsg") when it refuses a request, or the start of
// whatever else answered (a firewall's HTML page has no rmsg)
async function why(r) {
  const t = await r.text().catch(() => '');
  try { const j = JSON.parse(t); if (j.rmsg || j.message) return j.rmsg || j.message; } catch {}
  const server = r.headers.get('server') || '';
  return (server ? `server ${server}: ` : '') + t.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
}

async function post(path, body) {
  const r = await samsung(path, { method: 'POST', body: JSON.stringify(body) });
  if (!r.ok) {
    const m = await why(r);
    throw new Error(`product lookup failed (${r.status}${m ? ': ' + m : ''})`);
  }
  return r.json();
}

// One lookup per model and isolate: the page, its images and colour thumbnails
// all need the same lookup, which costs 7 requests to Samsung for a Galaxy model.
// (The Cache API does nothing on workers.dev, so this is kept in memory.)
const known = new Map();
const LOOKUP_TTL = 6 * 3600 * 1000;

function lookup(model) {
  const hit = known.get(model);
  if (hit && Date.now() < hit.until) return hit.found;
  const found = colours(model);
  known.set(model, { found, until: Date.now() + LOOKUP_TTL });
  found.catch(() => known.delete(model));  // don't keep a failure
  if (known.size > 500) known.delete(known.keys().next().value);
  return found;
}

// {colour code: product} for every colour Samsung has images of. There is no
// listing call. Colour codes are two letters (SM-S918BZKWXSP: ZK; one market's
// code for a colour can differ from another's, e.g. a Tab S7+ in Mystic Black
// is ZK or DB), so all 676 are asked for in batches of 100, the most one
// request takes, in parallel.
// Products other than Galaxy phones, tablets and wearables (Galaxy Book,
// SmartTag, TVs, appliances) are known only by their full product code
// (NP960XFG-KA1US, EI-T5600BBEGEU), one colour per code, so a model that does
// not start with SM- is looked up that way (the colour scan refuses such names:
// 400 "Invalid request body").
async function colours(model) {
  // Since 4 December 2026 Samsung refuses the colour scan to device tokens
  // (403 "allowedScope: scpm.device"). Then rebuild the list from the full
  // product code instead. The scan is tried first, so colours return the
  // moment Samsung allows it again.
  const scanOrReconstruct = m =>
    scan(m).catch(e => { if (String(e.message).includes('403')) return reconstruct(m); throw e; });
  const tries = model.startsWith('SM-') ? [scanOrReconstruct, defaultColour, byCode] : [byCode, defaultColour];
  for (const t of tries) {
    const found = await t(model);
    if (Object.keys(found).length) return found;
  }
  return {};
}

// Rebuild the colour list without the blocked scan: the default product carries
// a full code (SM-S928B -> SM-S928BZK4EUB), whose two colour letters are swapped
// for every code and looked up by product code (same volume as the old scan).
async function reconstruct(model) {
  const d = ((await post('/pki/v2/products/fetch', { modelNames: [model] })).products || {})[model];
  if (!d) return {};
  const code = d.modelCode || '', colour = d.color || '';
  if (colour.length !== 2 || colour === NO_COLOUR) return { [colour || NO_COLOUR]: d };
  const at = code.indexOf(colour, Math.max(0, model.length - 2));  // where the colour sits in the code
  if (at < 0) return {};
  const codes = [...LETTERS].flatMap(a => [...LETTERS].map(b => code.slice(0, at) + a + b + code.slice(at + 2)));
  const batches = [];
  for (let i = 0; i < codes.length; i += 100) batches.push(codes.slice(i, i + 100));
  const results = await Promise.all(batches.map(b => post('/pki/v1/products/fetch', { modelCodes: b })));
  const found = {};
  for (const j of results)
    for (const p of j.products || []) found[p.color || NO_COLOUR] ??= p;
  return found;
}

async function scan(model) {
  const codes = [...LETTERS].flatMap(a => [...LETTERS].map(b => a + b));
  const batches = [];
  for (let i = 0; i < codes.length; i += 100) batches.push(codes.slice(i, i + 100));
  const results = await Promise.all(batches.map(b => post('/pki/v2/products/fetch-by-model-names-and-colors',
    { modelNamesAndColors: b.map(c => ({ modelName: model, color: c })) })));
  return Object.assign({}, ...results.map(j => (j.products || {})[model] || {}));
}

// no colour variants known: the model's default product
async function defaultColour(model) {
  const d = ((await post('/pki/v2/products/fetch', { modelNames: [model] })).products || {})[model];
  return d ? { [d.color || NO_COLOUR]: d } : {};
}

// the product with this full product code (also a full Galaxy one, SM-S918BZKWXSP)
async function byCode(code) {
  const p = ((await post('/pki/v1/products/fetch', { modelCodes: [code] })).products || [])
    .find(p => p.modelCode === code);
  return p ? { [p.color || NO_COLOUR]: p } : {};
}

const json = (code, obj) => new Response(JSON.stringify(obj), {
  status: code, headers: { 'Content-Type': 'application/json', ...CREDIT_HEADERS },
});

// Images already fetched, per isolate (the Cache API is not everywhere: it
// does nothing on workers.dev and is absent on Vercel)
const pictures = new Map();

// page: the text of index.html
export async function handle(request, page) {
    const url = new URL(request.url);
    try {
      if (url.pathname === '/' || url.pathname === '/index.html')
        return new Response(page, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });

      if (url.pathname === '/api/product') {
        const model = (url.searchParams.get('model') || '').trim().toUpperCase();
        let colour = (url.searchParams.get('color') || '').trim().toUpperCase();
        if (!MODEL_RE.test(model)) return json(400, { error: 'Enter a model number such as SM-T970 or a product code such as EI-T5600BBEGEU' });
        const cols = await lookup(model);
        const codes = Object.keys(cols).sort();
        if (!codes.length) return json(404, {
          error: `Samsung has no product data for ${model}` + (model.startsWith('SM-') ? '' :
            '. For products other than SM- models, enter the full product code from the label or box, e.g. EI-T5600BBEGEU'),
        });
        // a full Galaxy product code carries the device's colour: model, two
        // colour letters, one letter, three-letter CSC (SM-A810SZSBSKC: ZS)
        const wanted = colour || (/^SM-[A-Z0-9]{5,}[A-Z]{2}[A-Z0-9]{4}$/.test(model) ? model.slice(-6, -4) : '');
        colour = wanted;
        if (!cols[colour]) colour = cols.ZK ? 'ZK' : codes[0];
        const p = cols[colour];
        const slug = model.replace(/\//g, '_');  // "/" in product codes (RF23A9771SR/AA)
        const smallest = imgs => [...imgs].sort((a, b) => a.file.size - b.file.size)[0];
        const imgs = [...(p.images || [])].sort((a, b) => b.file.size - a.file.size);
        return json(200, {
          credit: CREDIT,
          modelCode: p.modelCode || model, model, marketingName: p.marketingName || model, color: colour,
          missing: wanted && wanted !== colour ? wanted : null,  // asked-for colour Samsung has no images of
          colors: codes.map(c => ({
            code: c,
            thumb: (cols[c].images || []).length ? `img/${slug}/${c}/${smallest(cols[c].images).type}.png` : null,
          })),
          images: imgs.map(i => ({ type: i.type, name: i.name, size: i.file.size,
                                   url: `img/${slug}/${colour}/${i.type}.png` })),
        });
      }

      const m = url.pathname.match(/^\/img\/([A-Z0-9_-]{4,24})\/([A-Z0-9]{2})\/([0-9]+)\.png$/);
      if (m && MODEL_RE.test(m[1].replace(/_/g, '/'))) {
        const key = url.pathname;
        let png = pictures.get(key);
        if (!png) {
          const p = (await lookup(m[1].replace(/_/g, '/')))[m[2]];
          const it = p && (p.images || []).find(i => i.type === m[3]);
          if (!it) return json(404, { error: 'no such image' });
          const r = await samsung(it.file.downloadApi);
          if (!r.ok) return json(502, { error: `image download failed (${r.status} ${await why(r)})` });
          png = withCredit(new Uint8Array(await r.arrayBuffer()));
          pictures.set(key, png);
          if (pictures.size > 300) pictures.delete(pictures.keys().next().value);
        }
        return new Response(png, {
          headers: {
            'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400',
            'Content-Disposition': `inline; filename="${m[1]}_${m[2]}_${m[3]}.png"`,
            ...CREDIT_HEADERS,
          },
        });
      }
      return json(404, { error: 'not found' });
    } catch (e) {
      return json(502, { error: String(e.message || e) });
    }
}
