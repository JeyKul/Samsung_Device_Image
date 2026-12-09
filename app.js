// Samsung Device Image: serves index.html, /api/product and /img/MODEL/COLOUR/TYPE.png
// (type 0 = 1920x1280 where Samsung's shop has it, 1 = 330x330, 2 = 180x180, 3 = 120x120)
// Same flow as server.py (see README.md): Samsung's public support search and
// product store first, the product API only for what they lack. Runs on Vercel (api/handler.js) and
// Cloudflare Workers (worker.js); both hand requests to handle() below.

const APP_ID = 'o5xg4fkos4';        // SCPMAgent's Samsung Cloud app id
const APP_VERSION = '3.3.11.2';
const CORE_SDK = '1.2.000012';
const DOS_SDK = '1.0.0807';
const CLIENT_MODEL = 'SM-T970', BUILD = 'T970XXS7DXH1', SDK = '30', RELEASE = '11';
const CSC = 'DBT', CC3 = 'DEU';
const MODEL_RE = /^[A-Z0-9][A-Z0-9/-]{3,23}$/;
const NO_COLOUR = '00';            // a product without colour variants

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
      // parallel requests wait for one registration, not one each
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
// all need the same lookup. (The Cache API does nothing on workers.dev, so
// this is kept in memory.)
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

// ---- public sources: no account, no token --------------------------------

const STORE = 'https://resources.samsungosp.com/v1/products/';  // Samsung Account's product store
const SUPPORT = 'https://esapi.samsung.com/support/search/suggestdetail/v6';
const US_SUPPORT = 'https://www.samsung.com/us/api/support/v2/accounts/me/search/query';
const KOREA_SUPPORT = 'https://sribsrch.ecom.samsung.com/estoresearch-api/v1/scom/sec/suggestedSupportSearch';
const KOREA_SITEMAP = 'https://www.samsung.com/sec/support/sitemap.xml';
const PUBLIC_UA = `SamsungDeviceImage/1.0 (+${REPO})`;
// markets (last three letters of a retail code) the store most often keeps a
// colour under, most likely first (from Galaxy Companion's device_image.py)
const MARKETS = ['EUB', 'XAR', 'XSA', 'KOO', 'INS', 'EUX', 'XEF', 'DBT', 'XEO', 'ITV',
                 'XEU', 'PHE', 'XXV', 'XID', 'ZTO', 'XME', 'XNZ', 'TGY', 'XTC', 'CHN'];
const STORE_TRIES = 4;        // retail codes tried in the store per colour
const SEARCH_PAGES = 5;       // support search pages read per storefront at most
const SITEMAP_TTL = 24 * 3600 * 1000;
const STORE_TYPES = { 330: '1', 180: '2', 120: '3' };  // store resolution -> image type
const SKU_RE = /^(SM-[A-Z][0-9]{3}[A-Z0-9]{0,2})([A-Z]{2}[A-Z0-9]{4})$/;
// Full resolution (1920x1280, transparent): a colour's support page on
// samsung.com shows the shop's gallery image of that product code, which
// Samsung's image server hands out at its original size
const IMAGES = 'https://images.samsung.com/is/image/samsung/';
const HD_TYPE = '0';
const HD_TRIES = 6;           // support pages read per colour at most
const HD_TTL = 24 * 3600 * 1000;
const PAGE_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
// countries whose samsung.com shop sells a market's products (last three letters of a retail code)
const SHOP_SITES = { EUB: ['uk', 'de'], EUE: ['de'], EUX: ['de'], DBT: ['de'], XEU: ['uk'], XEF: ['fr'],
                     ITV: ['it'], PHE: ['es'], XEO: ['pl'], INS: ['in'], XSA: ['au'], XNZ: ['nz'],
                     XID: ['id'], XXV: ['vn'], XTC: ['ph'], XME: ['ae'], TGY: ['hk'], ZTO: ['br'] };

const publicGet = (url, init = {}) =>
  fetch(url, { ...init, headers: { 'User-Agent': PUBLIC_UA, ...(init.headers || {}) } });

// Retail codes of a model: model and six letters or digits. Wi-Fi tablets,
// watches and earbuds add an N (SM-T970 -> SM-T970NDBEEUB), US unlocked models
// drop the 1 (SM-S928U1 -> SM-S928UZKAXAA)
function retailPattern(model) {
  const prefixes = new Set([model]);
  if (model.endsWith('U1')) prefixes.add(model.slice(0, -1));
  if (/^SM-[RTX][0-9]{3}$/.test(model)) prefixes.add(model + 'N');
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^(?:${[...prefixes].map(esc).join('|')})[A-Z0-9]{6}$`);
}

// the two letters before a retail code's last four (SM-S928BZKGEUB: ZK)
const retailColour = code => {
  const c = code.slice(-6, -4);
  return code.length >= 12 && /^[A-Z]{2}$/.test(c) ? c : null;
};

// the model of a Galaxy Book: two letters, three digits, two to four letters
// or digits (NP750XQA), bare or from a full code (NP750XQA-KB1UK -> NP750XQA)
const laptopModel = code => {
  const m = code.split('-')[0];
  return /^[A-Z]{2}[0-9]{3}[A-Z0-9]{2,4}$/.test(m) ? m : null;
};

// support storefronts likely to list this model, most likely first
function storefronts(model) {
  if (!model.startsWith('SM-')) return ['uk', 'us', 'de'];   // Galaxy Book
  if (/^SM-[A-Z][0-9]{4}$/.test(model)) return ['cn', 'hk'];  // SM-S9280: China
  if (/^SM-[A-Z][0-9]{3}N$/.test(model)) return ['sec'];      // SM-S928N: Korea
  if (/(U1?|W)$/.test(model)) return ['us'];
  return ['uk', 'de', 'in'];
}

const marketRank = code => {
  const i = MARKETS.findIndex(m => code.endsWith(m));
  return i < 0 ? MARKETS.length : i;
};

let korea = { at: 0, codes: [] };

// every code in Samsung Korea's support sitemap (4.5 MB), kept a day
async function koreaSitemap() {
  if (Date.now() - korea.at < SITEMAP_TTL) return korea.codes;
  const r = await publicGet(KOREA_SITEMAP);
  if (!r.ok) return korea.codes;
  const xml = await r.text();
  const codes = [...new Set([...xml.matchAll(/\/support\/model[/.]([A-Za-z0-9-]+)/g)].map(m => m[1].toUpperCase()))];
  korea = { at: Date.now(), codes };
  return codes;
}

// retail codes of a model that one support storefront lists
async function search(model, site) {
  const pattern = laptopModel(model) === model ? new RegExp(`^${model}-[A-Z0-9]{3,6}$`) : retailPattern(model);
  const codes = new Set();
  const keep = c => { if (c && pattern.test(c)) codes.add(c); };
  if (site === 'us') {
    const q = new URLSearchParams({ input: model, experienceKey: 'samsung-support-answers', v: '20220511',
                                    version: 'PRODUCTION', locale: 'en', source: 'STANDARD' });
    const r = await publicGet(`${US_SUPPORT}?${q}`);
    if (!r.ok) throw new Error(`US support search failed (${r.status})`);
    for (const module of (await r.json()).response.modules)
      for (const { data: d } of module.results)
        [...(d.c_affiliatedModelSKUs || []), ...(d.c_compatibleModels || []), d.sku].forEach(keep);
    return codes;
  }
  if (site === 'sec') {
    const r = await publicGet(KOREA_SUPPORT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: 'https://www.samsung.com',
                 Referer: 'https://www.samsung.com/sec/support/' },
      body: new URLSearchParams({ query: model, clientCode: 'b2c', countryCode: 'sec', storeID: '1', clientName: 'scom' }),
    });
    const rows = r.ok ? (await r.json()).response.resultData.suggestedSupportSearches.results : [];
    rows.forEach(row => keep(row.SuppModelCode));
    // five rows is all it answers: the rest from the sitemap
    if (rows.length >= 5 || !codes.size) (await koreaSitemap()).forEach(keep);
    return codes;
  }
  const prefix = model.endsWith('U1') ? model.slice(0, -1) : model;
  const seen = new Set();
  let start = 0;
  for (let page = 0; page < SEARCH_PAGES; page++) {
    const q = new URLSearchParams({ siteCd: site, suggestionValue: prefix, stage: 'front', start: start || '' });
    const r = await publicGet(`${SUPPORT}?${q}`);
    if (!r.ok) throw new Error(`support search ${site} failed (${r.status})`);
    const blocks = ((await r.json()).response.resultData || {}).resultList || [];
    const rows = blocks.flatMap(b => b.contentList || []);
    const found = rows.map(row => row.modelCode || '');
    if (found.every(c => seen.has(c))) break;
    found.forEach(c => { seen.add(c); keep(c); });
    start += rows.length;
    const total = Math.max(0, ...blocks.map(b => Number(b.resultCount) || 0));
    if (!rows.length || (rows.length < 100 && start >= total)) break;
  }
  return codes;
}

// the model's retail codes from the first storefront that lists any
async function retailCodes(model) {
  for (const site of storefronts(model)) {
    try {
      const codes = await search(model, site);
      if (codes.size) return codes;
    } catch {}
  }
  return new Set();
}

// [colour, product] from the public store for a full product code or a bare model, or null
async function storeProduct(code) {
  const r = await publicGet(STORE + encodeURIComponent(code) + '.json');
  if (r.status === 403 || r.status === 404) return null;  // S3 answers a missing key with either
  if (!r.ok) throw new Error(`Samsung's product store answered ${r.status}`);
  const j = await r.json();
  const images = (j.images || [])
    .map(i => ({ i, width: String(i.resolution || '').split('x')[0] }))
    .filter(({ i, width }) => i.url && STORE_TYPES[width])
    .map(({ i, width }) => ({ type: STORE_TYPES[width], name: `Front_Image_${i.resolution}`,
                              size: null, src: i.url, public: true }));
  if (!images.length) return null;
  const mc = j.modelCode || code;
  return [(mc.startsWith('SM-') && retailColour(mc)) || NO_COLOUR,
          { modelCode: mc, marketingName: j.marketingName || '', images }];
}

// a product API product in the form used here
const pkiProduct = p => ({
  modelCode: p.modelCode || '', marketingName: p.marketingName || '',
  images: (p.images || []).filter(i => i.file && i.file.downloadApi)
    .map(i => ({ type: i.type, name: i.name || '', size: i.file.size ?? null, src: i.file.downloadApi, public: false })),
});

// {colour: product} for these retail codes: each colour from the public store
// (its codes in the likeliest markets first, exact before all), the colours the
// store lacks with one product API request for their codes
async function resolve(codes, exact) {
  const groups = {};
  for (const c of codes) {
    const colour = retailColour(c);
    if (colour) (groups[colour] ??= new Set()).add(c);
  }
  const sorted = Object.entries(groups).map(([colour, set]) => [colour,
    [...set].sort((a, b) => (a !== exact) - (b !== exact) || marketRank(a) - marketRank(b) || a.localeCompare(b))]);
  const found = {};
  const first = async ([colour, candidates]) => {
    for (const code of candidates.slice(0, STORE_TRIES)) {
      try {
        const hit = await storeProduct(code);
        if (hit) { found[colour] = { ...hit[1], codes: candidates }; return; }
      } catch {}  // a hiccup: the next code
    }
  };
  for (let i = 0; i < sorted.length; i += 4) await Promise.all(sorted.slice(i, i + 4).map(first));
  const missing = sorted.filter(([c]) => !found[c]).flatMap(([, v]) => v).slice(0, 100);
  if (missing.length) {
    try {
      for (const p of (await post('/pki/v1/products/fetch', { modelCodes: missing })).products || [])
        found[p.color || NO_COLOUR] ??= { ...pkiProduct(p), codes: groups[p.color] ? [...groups[p.color]] : [] };
    } catch {}
  }
  return found;
}

// the gallery image of this product code on a support page
// (//images.samsung.com/is/image/samsung/p6pim/uk/2401/gallery/uk-...-sm-s928bzkgeub-539463970)
function galleryImage(html, code) {
  const c = code.toLowerCase();
  for (const m of html.matchAll(/\/\/images\.samsung\.com\/is\/image\/samsung\/(p6pim\/[A-Za-z0-9\/._-]+)/g))
    if (m[1].includes(c)) return `${IMAGES}${m[1]}?fmt=png-alpha`;
  return null;
}

// a colour's full-resolution image URL, or null: its codes in the likeliest
// shops first, a few support pages at most; kept a day
const hdKnown = new Map();
async function hdUrl(p) {
  const code = p.modelCode || '';
  if (!code.startsWith('SM-')) return null;
  const hit = hdKnown.get(code);
  if (hit && Date.now() < hit.until) return hit.url;
  const codes = [...new Set([code, ...(p.codes || [])])]
    .sort((a, b) => (a !== code) - (b !== code) || marketRank(a) - marketRank(b) || a.localeCompare(b));
  const pages = codes.flatMap(c => (SHOP_SITES[c.slice(-3)] || []).map(site => [c, site])).slice(0, HD_TRIES);
  let url = null, failed = false;
  for (const [c, site] of pages) {
    try {
      const r = await fetch(`https://www.samsung.com/${site}/support/model/${c}/`, { headers: { 'User-Agent': PAGE_UA } });
      if (r.ok) { url = galleryImage(await r.text(), c); if (url) break; }
      else if (r.status !== 404) failed = true;
    } catch { failed = true; }
  }
  // a hiccup is asked again next time; "there is none" is kept a day
  if (url || !failed) {
    hdKnown.set(code, { url, until: Date.now() + HD_TTL });
    if (hdKnown.size > 2000) hdKnown.delete(hdKnown.keys().next().value);
  }
  return url;
}

// {colour code: product} for every colour Samsung has images of: the model's
// real retail codes from Samsung's public support search, each colour from the
// public product store, the product API (with a made-up device's token) only
// for what those lack. Products other than Galaxy phones, tablets and wearables
// (Galaxy Book, SmartTag, TVs, appliances) are known only by their full product
// code (NP960XFG-KA1US, EI-T5600BBEGEU), one colour per code.
async function colours(model) {
  const one = hit => hit ? { [hit[0]]: hit[1] } : null;
  if (!model.startsWith('SM-')) {
    const hit = one(await storeProduct(model));
    if (hit) return hit;
    // a Galaxy Book by its bare model (NP750XQA), or by a code the store
    // lacks: the model's full codes from the support search, then the store
    const base = laptopModel(model);
    if (base) {
      const codes = [...await retailCodes(base)].filter(c => c !== model).sort().slice(0, STORE_TRIES);
      for (const code of codes) {
        try { const h = one(await storeProduct(code)); if (h) return h; } catch {}
      }
    }
    const c = await byCode(model);
    return Object.keys(c).length ? c : defaultColour(model);
  }
  // a full product code (SM-S918BZKWXSP) is one colour of its model (SM-S918B)
  const sku = model.match(SKU_RE);
  const base = sku ? sku[1] : model;
  const codes = await retailCodes(base);
  if (sku) codes.add(model);
  const found = await resolve(codes, model);
  if (Object.keys(found).length) return found;
  // no retail code anywhere yet (an unreleased model): its default product
  const hit = one(await storeProduct(base));
  if (hit) return hit;
  const d = await defaultColour(base);
  return Object.keys(d).length || !sku ? d : byCode(model);
}

// no colour variants known: the model's default product (product API)
async function defaultColour(model) {
  const d = ((await post('/pki/v2/products/fetch', { modelNames: [model] })).products || {})[model];
  return d ? { [d.color || NO_COLOUR]: pkiProduct(d) } : {};
}

// the product with this full product code (product API)
async function byCode(code) {
  const p = ((await post('/pki/v1/products/fetch', { modelCodes: [code] })).products || [])
    .find(p => p.modelCode === code);
  return p ? { [p.color || NO_COLOUR]: pkiProduct(p) } : {};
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
        const smallest = imgs => [...imgs].sort((a, b) => b.type - a.type)[0];  // type 3 = 120x120
        const imgs = [...(p.images || [])].sort((a, b) => a.type - b.type);
        if (await hdUrl(p).catch(() => null))
          imgs.unshift({ type: HD_TYPE, name: 'Full_resolution_1920x1280', size: null });
        return json(200, {
          credit: CREDIT,
          modelCode: p.modelCode || model, model, marketingName: p.marketingName || model, color: colour,
          missing: wanted && wanted !== colour ? wanted : null,  // asked-for colour Samsung has no images of
          colors: codes.map(c => ({
            code: c,
            thumb: (cols[c].images || []).length ? `img/${slug}/${c}/${smallest(cols[c].images).type}.png` : null,
          })),
          images: imgs.map(i => ({ type: i.type, name: i.name, size: i.size,
                                   url: `img/${slug}/${colour}/${i.type}.png` })),
        });
      }

      const m = url.pathname.match(/^\/img\/([A-Z0-9_-]{4,24})\/([A-Z0-9]{2})\/([0-9]+)\.png$/);
      if (m && MODEL_RE.test(m[1].replace(/_/g, '/'))) {
        const key = url.pathname;
        let png = pictures.get(key);
        if (!png) {
          const p = (await lookup(m[1].replace(/_/g, '/')))[m[2]];
          if (p && m[3] === HD_TYPE) {
            const src = await hdUrl(p);
            if (!src || !src.startsWith(IMAGES)) return json(404, { error: 'no full-resolution image' });
            const r = await fetch(src, { headers: { 'User-Agent': PAGE_UA } });
            const bytes = new Uint8Array(await r.arrayBuffer());
            if (!r.ok || bytes[0] !== 0x89 || bytes[1] !== 0x50) return json(502, { error: `image download failed (${r.status})` });
            png = withCredit(bytes);
          } else {
            const it = p && (p.images || []).find(i => i.type === m[3]);
            if (!it) return json(404, { error: 'no such image' });
            if (it.public && !it.src.startsWith(STORE)) return json(502, { error: "Samsung's product store pointed somewhere else" });
            const r = it.public ? await publicGet(it.src) : await samsung(it.src);
            if (!r.ok) return json(502, { error: `image download failed (${r.status} ${await why(r)})` });
            png = withCredit(new Uint8Array(await r.arrayBuffer()));
          }
          if (m[3] !== HD_TYPE) pictures.set(key, png);  // full resolution is 1-2 MB: not kept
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
