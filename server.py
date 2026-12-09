#!/usr/bin/env python3
"""Samsung Device Image: official Galaxy product images from Samsung's servers.

Serves index.html and two endpoints:
  GET /api/product?model=SM-T970[&color=ZS]   colours and image links
  GET /img/SM-T970/ZS/1.png                    an image (type 0 = 1920x1280 where Samsung's shop has it,
                                                1 = 330x330, 2 = 180x180, 3 = 120x120)

A model is a Galaxy model number (SM-T970) or, for products Samsung lists only
by their full product code (Galaxy Book, SmartTag, TVs, appliances), that code
(NP960XFG-KA1US, EI-T5600BBEGEU, RF23A9771SR/AA). In image paths "/" is "_".

Standard library only:  python3 server.py [port]   (default 8080)
Where the images come from is described in README.md: Samsung's public support
search and product store first, the product API only for what they lack.
"""
import gzip, hashlib, json, os, re, secrets, struct, sys, threading, time, urllib.error, urllib.request, zlib
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, quote, urlencode, urlparse

APP_ID = 'o5xg4fkos4'         # SCPMAgent's Samsung Cloud app id
APP_VERSION = '3.3.11.2'      # SCPMAgent version
CORE_SDK = '1.2.000012'       # com.samsung.scsp.framework.core
DOS_SDK = '1.0.0807'          # com.samsung.scsp.odm.dos
CLIENT_MODEL, BUILD, SDK, RELEASE = 'SM-T970', 'T970XXS7DXH1', '30', '11'
CSC, CC3 = 'DBT', 'DEU'
MODEL_RE = re.compile(r'^[A-Z0-9][A-Z0-9/-]{3,23}$')
NO_COLOUR = '00'              # a product without colour variants
HERE = os.path.dirname(os.path.abspath(__file__))

# Credit wherever an image from here is used (see LICENSE): in every API
# answer, every image's headers and inside every PNG (tEXt chunks)
REPO = 'https://github.com/JeyKul/Samsung_Device_Image'
CREDIT = {
    'required': True,
    'text': 'Image: Samsung Device Image by JeyKul (github.com/JeyKul/Samsung_Device_Image)',
    'html': f'Image: <a href="{REPO}">Samsung Device Image by JeyKul</a>',
    'notice': 'Free to use, but wherever you publish an image from here, credit "Samsung Device Image by JeyKul".'
              ' The images belong to Samsung.',
    'license': f'{REPO}/blob/main/LICENSE',
}
CREDIT_HEADERS = {
    'X-Credit-Required': f'Samsung Device Image by JeyKul - {REPO}',
    'Link': f'<{CREDIT["license"]}>; rel="license"',
}
PNG_CREDIT = [
    ('Source', f'Samsung Device Image by JeyKul - {REPO}'),
    ('Copyright', 'Image (c) Samsung Electronics Co., Ltd.'),
    ('Disclaimer', f'Credit "Samsung Device Image by JeyKul" wherever this image is published. See {CREDIT["license"]}'),
]


def with_credit(png):
    """The PNG with the credit as text chunks right after its header (IHDR)"""
    end = 8 + 8 + 13 + 4
    if len(png) < end or png[12:16] != b'IHDR':
        return png
    chunks = b''
    for key, text in PNG_CREDIT:
        data = b'tEXt' + key.encode() + b'\0' + text.encode('latin-1')
        chunks += struct.pack('>I', len(data) - 4) + data + struct.pack('>I', zlib.crc32(data))
    return png[:end] + chunks + png[end:]


def ua(lib, ver):
    return (f'{CLIENT_MODEL}; {BUILD}; com.samsung.android.scpm={APP_VERSION}; '
            f'android sdk={SDK}, sw={RELEASE}; {lib}={ver};')


def strong_id(s):
    # DeviceId.generateStrongDeviceIDHash: PBKDF2WithHmacSHA1, salt "LINDOR", 30 rounds, 128 bits
    return hashlib.pbkdf2_hmac('sha1', s.encode(), b'LINDOR', 30, 16).hex()


def call(method, url, headers, body=None):
    data = json.dumps(body).encode() if body is not None else None
    h = dict(headers)
    if data:
        h['Content-Type'] = 'application/json'
    req = urllib.request.Request(url, data=data, headers=h, method=method)
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()


STORE = 'https://resources.samsungosp.com/v1/products/'   # Samsung Account's public product store
SUPPORT = 'https://esapi.samsung.com/support/search/suggestdetail/v6'
US_SUPPORT = 'https://www.samsung.com/us/api/support/v2/accounts/me/search/query'
KOREA_SUPPORT = 'https://sribsrch.ecom.samsung.com/estoresearch-api/v1/scom/sec/suggestedSupportSearch'
KOREA_SITEMAP = 'https://www.samsung.com/sec/support/sitemap.xml'
PUBLIC_UA = f'SamsungDeviceImage/1.0 (+{REPO})'
# markets (last three letters of a retail code) the store most often keeps a
# colour under, most likely first (from Galaxy Companion's device_image.py)
MARKETS = ('EUB', 'XAR', 'XSA', 'KOO', 'INS', 'EUX', 'XEF', 'DBT', 'XEO', 'ITV',
           'XEU', 'PHE', 'XXV', 'XID', 'ZTO', 'XME', 'XNZ', 'TGY', 'XTC', 'CHN')
STORE_TRIES = 4               # retail codes tried in the store per colour
SEARCH_PAGES = 5              # support search pages read per storefront at most
LOOKUP_TTL = 6 * 3600
SITEMAP_TTL = 24 * 3600
STORE_TYPES = {'330': '1', '180': '2', '120': '3'}   # store resolution -> image type
SKU_RE = re.compile(r'^(SM-[A-Z][0-9]{3}[A-Z0-9]{0,2})([A-Z]{2}[A-Z0-9]{4})$')
# Full resolution (1920x1280, transparent): a colour's support page on samsung.com
# shows the shop's gallery image of that product code, which Samsung's image
# server hands out at its original size
IMAGES = 'https://images.samsung.com/is/image/samsung/'
HD_TYPE = '0'
HD_TRIES = 6                  # support pages read per colour at most
HD_TTL = 24 * 3600
PAGE_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'
# countries whose samsung.com shop sells a market's products (last three letters of a retail code)
SHOP_SITES = {'EUB': ('uk', 'de'), 'EUE': ('de',), 'EUX': ('de',), 'DBT': ('de',), 'XEU': ('uk',),
              'XEF': ('fr',), 'ITV': ('it',), 'PHE': ('es',), 'XEO': ('pl',), 'INS': ('in',),
              'XSA': ('au',), 'XNZ': ('nz',), 'XID': ('id',), 'XXV': ('vn',), 'XTC': ('ph',),
              'XME': ('ae',), 'TGY': ('hk',), 'ZTO': ('br',)}
GALLERY_RE = re.compile(r'//images\.samsung\.com/is/image/samsung/(p6pim/[A-Za-z0-9/._-]+)')


def public_get(url, params=None, form=None, headers=None):
    """(status, body) from one of Samsung's public servers"""
    if params:
        url += '?' + urlencode(params)
    h = {'User-Agent': PUBLIC_UA, 'Accept-Encoding': 'gzip', **(headers or {})}
    data = urlencode(form).encode() if form else None
    if data:
        h['Content-Type'] = 'application/x-www-form-urlencoded'
    req = urllib.request.Request(url, data=data, headers=h)
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            body = r.read()
            if r.headers.get('Content-Encoding') == 'gzip':
                body = gzip.decompress(body)
            return r.status, body
    except urllib.error.HTTPError as e:
        return e.code, b''


def retail_pattern(model):
    """Retail codes of a model: model and six letters or digits. Wi-Fi tablets,
    watches and earbuds add an N (SM-T970 -> SM-T970NDBEEUB), US unlocked
    models drop the 1 (SM-S928U1 -> SM-S928UZKAXAA)."""
    prefixes = {model}
    if model.endswith('U1'):
        prefixes.add(model[:-1])
    if re.fullmatch(r'SM-[RTX][0-9]{3}', model):
        prefixes.add(model + 'N')
    return re.compile(rf"(?:{'|'.join(map(re.escape, sorted(prefixes)))})[A-Z0-9]{{6}}")


def retail_colour(code):
    """The two letters before a retail code's last four (SM-S928BZKGEUB: ZK)"""
    c = code[-6:-4]
    return c if len(code) >= 12 and c.isalpha() and c.isupper() else None


def laptop_model(code):
    """The model of a Galaxy Book: two letters, three digits, two to four letters
    or digits (NP750XQA), bare or from a full code (NP750XQA-KB1UK -> NP750XQA)"""
    m = code.split('-')[0]
    return m if re.fullmatch(r'[A-Z]{2}[0-9]{3}[A-Z0-9]{2,4}', m) else None


def storefronts(model):
    """Support storefronts likely to list this model, most likely first"""
    if not model.startswith('SM-'):
        return ['uk', 'us', 'de']         # Galaxy Book
    if re.fullmatch(r'SM-[A-Z][0-9]{4}', model):
        return ['cn', 'hk']               # SM-S9280: China
    if re.fullmatch(r'SM-[A-Z][0-9]{3}N', model):
        return ['sec']                    # SM-S928N: Korea
    if re.search(r'(U1?|W)$', model):
        return ['us']
    return ['uk', 'de', 'in']


def gallery_image(html, code):
    """The gallery image of this product code on a support page, or None"""
    c = code.lower()
    for path in GALLERY_RE.findall(html):
        if c in path:
            return f'{IMAGES}{path}?fmt=png-alpha'
    return None


def market_rank(code):
    return next((i for i, m in enumerate(MARKETS) if code.endswith(m)), len(MARKETS))


def pki_product(p):
    """A product API product in the form used here"""
    return {'modelCode': p.get('modelCode', ''), 'marketingName': p.get('marketingName', ''),
            'images': [{'type': i['type'], 'name': i.get('name', ''), 'size': i['file'].get('size'),
                        'src': i['file']['downloadApi'], 'public': False}
                       for i in p.get('images', []) if i.get('file', {}).get('downloadApi')]}


class Samsung:
    """Samsung's product images, asked for as sparingly as possible:

    1. the model's real retail codes from Samsung's public support search, one
       request per model, so no colour is guessed;
    2. each colour from the public product store Samsung Account uses for device
       pictures (resources.samsungosp.com, static files): no account, no token;
    3. only what the store lacks (unreleased models with Samsung's placeholder)
       from the product API Samsung's Settings app uses through SCPMAgent, with a
       made-up device's token, as one batched request for real codes."""

    def __init__(self):
        self.lock = threading.Lock()      # the token
        self.token, self.expires, self.odm = None, 0, None
        self.products, self.images = {}, {}
        self.korea = (0, [])
        self.hd = {}                      # model code -> (time, full-resolution URL or None)

    # -- public sources ------------------------------------------------------

    def search(self, model, site):
        """Retail codes of a model that one support storefront lists"""
        pattern = (re.compile(re.escape(model) + r'-[A-Z0-9]{3,6}') if laptop_model(model) == model
                   else retail_pattern(model))
        codes = set()
        if site == 'us':
            st, b = public_get(US_SUPPORT, {'input': model, 'experienceKey': 'samsung-support-answers',
                                            'v': '20220511', 'version': 'PRODUCTION', 'locale': 'en',
                                            'source': 'STANDARD'})
            if st != 200:
                raise RuntimeError(f'US support search failed ({st})')
            for module in json.loads(b)['response']['modules']:
                for result in module['results']:
                    d = result['data']
                    for c in (d.get('c_affiliatedModelSKUs') or []) + (d.get('c_compatibleModels') or []) + [d.get('sku') or '']:
                        if pattern.fullmatch(c):
                            codes.add(c)
            return codes
        if site == 'sec':
            st, b = public_get(KOREA_SUPPORT, form={'query': model, 'clientCode': 'b2c', 'countryCode': 'sec',
                                                    'storeID': '1', 'clientName': 'scom'},
                               headers={'Origin': 'https://www.samsung.com',
                                        'Referer': 'https://www.samsung.com/sec/support/'})
            rows = json.loads(b)['response']['resultData']['suggestedSupportSearches']['results'] if st == 200 else []
            codes = {r['SuppModelCode'] for r in rows if pattern.fullmatch(r.get('SuppModelCode') or '')}
            if len(rows) >= 5 or not codes:   # five rows is all it answers: the rest from the sitemap
                codes.update(c for c in self.korea_sitemap() if pattern.fullmatch(c))
            return codes
        prefix = model[:-1] if model.endswith('U1') else model
        seen, start = set(), 0
        for _ in range(SEARCH_PAGES):
            st, b = public_get(SUPPORT, {'siteCd': site, 'suggestionValue': prefix, 'stage': 'front',
                                         'start': start or ''})
            if st != 200:
                raise RuntimeError(f'support search {site} failed ({st})')
            blocks = (json.loads(b)['response'].get('resultData') or {}).get('resultList') or []
            rows = [row for block in blocks for row in block.get('contentList') or []]
            found = {row.get('modelCode') or '' for row in rows}
            if found <= seen:
                break
            seen |= found
            codes.update(c for c in found if pattern.fullmatch(c))
            start += len(rows)
            total = max((int(block.get('resultCount') or 0) for block in blocks), default=0)
            if not rows or (len(rows) < 100 and start >= total):
                break
        return codes

    def korea_sitemap(self):
        """Every code in Samsung Korea's support sitemap (4.5 MB, gzip on the wire), kept a day"""
        at, codes = self.korea
        if time.time() - at < SITEMAP_TTL:
            return codes
        st, b = public_get(KOREA_SITEMAP)
        if st != 200:
            return codes
        codes = sorted({c.upper() for c in re.findall(r'/support/model[/.]([A-Za-z0-9-]+)', b.decode('utf-8', 'replace'))})
        self.korea = (time.time(), codes)
        return codes

    def retail_codes(self, model):
        """The model's retail codes from the first storefront that lists any"""
        for site in storefronts(model):
            try:
                codes = self.search(model, site)
            except (OSError, ValueError, KeyError, TypeError, RuntimeError):
                continue
            if codes:
                return codes
        return set()

    def store_product(self, code):
        """(colour, product) from the public store for a full product code or a bare model, or None"""
        st, b = public_get(STORE + quote(code, safe='') + '.json')
        if st in (403, 404):              # S3 answers a missing key with either
            return None
        if st != 200:
            raise RuntimeError(f"Samsung's product store answered {st}")
        j = json.loads(b)
        images = []
        for i in j.get('images') or []:
            width = str(i.get('resolution', '')).split('x')[0]
            if i.get('url') and width in STORE_TYPES:
                images.append({'type': STORE_TYPES[width], 'name': f"Front_Image_{i['resolution']}",
                               'size': None, 'src': i['url'], 'public': True})
        if not images:
            return None
        mc = j.get('modelCode') or code
        colour = (retail_colour(mc) if mc.startswith('SM-') else None) or NO_COLOUR
        return colour, {'modelCode': mc, 'marketingName': j.get('marketingName', ''), 'images': images}

    def resolve(self, codes, exact=''):
        """{colour: product} for these retail codes: each colour from the public
        store (its codes in the likeliest markets first, exact before all), the
        colours the store lacks with one product API request for their codes"""
        groups = {}
        for c in codes:
            colour = retail_colour(c)
            if colour:
                groups.setdefault(colour, set()).add(c)
        groups = {k: sorted(v, key=lambda c: (c != exact, market_rank(c), c)) for k, v in groups.items()}

        def first(item):
            colour, candidates = item
            for code in candidates[:STORE_TRIES]:
                try:
                    found = self.store_product(code)
                except (OSError, ValueError, RuntimeError):
                    continue                      # a hiccup: the next code
                if found:
                    return colour, {**found[1], 'codes': candidates}
            return colour, None

        with ThreadPoolExecutor(max_workers=4) as pool:
            found = {k: p for k, p in pool.map(first, groups.items()) if p}
        missing = [c for k, v in groups.items() if k not in found for c in v][:100]
        if missing:
            try:
                for p in self._post('/pki/v1/products/fetch', {'modelCodes': missing}).get('products') or []:
                    found.setdefault(p.get('color') or NO_COLOUR,
                                     {**pki_product(p), 'codes': groups.get(p.get('color'), [])})
            except (OSError, ValueError, RuntimeError, KeyError):
                pass
        return found

    # -- the product API (token) -----------------------------------------------

    def _register(self):
        st, b = call('GET', 'https://ers.samsungcloud.com/ers/v1/endpoints', {
            'x-sc-app-id': APP_ID, 'x-sc-device-model': CLIENT_MODEL, 'x-sc-os-type': 'android',
            'x-sc-os-version': SDK, 'x-sc-network-mnc': '', 'x-sc-network-mcc': '',
            'x-sc-device-csc': CSC, 'x-sc-device-cc': CC3, 'User-Agent': ua('core', CORE_SDK)})
        if st != 200:
            raise RuntimeError(f'endpoint discovery failed ({st})')
        ers = json.loads(b)
        self.odm = ers['odm']
        # a random device: Samsung only sees hashes of made-up ids
        hdr = {'User-Agent': ua('core', CORE_SDK), 'x-sc-app-id': APP_ID,
               'x-sc-cdid': strong_id(secrets.token_hex(8)),
               'x-sc-pdid': strong_id('R' + secrets.token_hex(5).upper())}
        body = {'app': {'version': APP_VERSION, 'sdkVersion': CORE_SDK},
                'device': {'osType': 'android', 'osVersion': SDK, 'platformVersion': '30000',
                           'type': 'tablet', 'countryCode': CC3, 'modelName': CLIENT_MODEL,
                           'alias': 'Galaxy Tab S7+', 'osUserId': '0', 'osUserInfoFlag': '0',
                           'modelCode': CLIENT_MODEL, 'csc': CSC}}
        url = f"{ers['play']}/identity/v2/device/register?deviceCurrentTime={int(time.time() * 1000)}"
        st, b = call('POST', url, hdr, body)
        if st != 200:
            raise RuntimeError(f'device registration failed ({st})')
        tok = next(t for t in json.loads(b)['tokens'] if t['type'] == 'device')
        self.token = 'Bearer ' + tok['accessToken']
        self.expires = time.time() + int(tok.get('expiresIn', 3600)) - 60

    def _auth(self):
        with self.lock:
            if not self.token or time.time() > self.expires:
                self._register()
            return {'User-Agent': ua('dos', DOS_SDK), 'Authorization': self.token, 'x-sc-network': 'wifi'}

    def _post(self, path, body):
        st, b = call('POST', self.odm_url() + path, self._auth(), body)
        if st == 401:
            self.token = None
            st, b = call('POST', self.odm_url() + path, self._auth(), body)
        if st != 200:
            raise RuntimeError(f'product lookup failed ({st})')
        return json.loads(b)

    def _default(self, model):
        # no colour variants known: the model's default product
        d = (self._post('/pki/v2/products/fetch', {'modelNames': [model]})
             .get('products') or {}).get(model)
        return {d.get('color') or NO_COLOUR: pki_product(d)} if d else {}

    def _by_code(self, code):
        """The product with this full product code (also a full Galaxy one, SM-S918BZKWXSP)."""
        for p in self._post('/pki/v1/products/fetch', {'modelCodes': [code]}).get('products') or []:
            if p.get('modelCode') == code:
                return {p.get('color') or NO_COLOUR: pki_product(p)}
        return {}

    def odm_url(self):
        if not self.odm:
            with self.lock:
                self._register()
        return self.odm

    # -- lookups ----------------------------------------------------------------

    def colours(self, model):
        """{colour code: product} for every colour Samsung has images of, kept six hours.

        Products other than Galaxy phones, tablets and wearables (Galaxy Book,
        SmartTag, TVs, appliances) are known only by their full product code
        (NP960XFG-KA1US, EI-T5600BBEGEU), one colour per code."""
        hit = self.products.get(model)
        if hit and time.time() < hit[0]:
            return hit[1]
        found = self._lookup(model)
        if len(self.products) > 500:
            self.products.clear()
        self.products[model] = (time.time() + LOOKUP_TTL, found)
        return found

    def _lookup(self, model):
        if not model.startswith('SM-'):
            found = self.store_product(model)
            if found:
                return {found[0]: found[1]}
            # a Galaxy Book by its bare model (NP750XQA), or by a code the store
            # lacks: the model's full codes from the support search, then the store
            base = laptop_model(model)
            if base:
                for code in sorted(self.retail_codes(base) - {model})[:STORE_TRIES]:
                    try:
                        found = self.store_product(code)
                    except (OSError, ValueError, RuntimeError):
                        continue
                    if found:
                        return {found[0]: found[1]}
            return self._by_code(model) or self._default(model)
        # a full product code (SM-S918BZKWXSP) is one colour of its model (SM-S918B)
        sku = SKU_RE.match(model)
        base = sku.group(1) if sku else model
        codes = self.retail_codes(base) | ({model} if sku else set())
        found = self.resolve(codes, model)
        if found:
            return found
        # no retail code anywhere yet (an unreleased model): its default product
        found = self.store_product(base)
        if found:
            return {found[0]: found[1]}
        return self._default(base) or (self._by_code(model) if sku else {})

    def hd_url(self, p):
        """A colour's full-resolution image URL, or None: its codes in the likeliest
        shops first, a few support pages at most; kept a day"""
        code = p.get('modelCode') or ''
        if not code.startswith('SM-'):
            return None
        hit = self.hd.get(code)
        if hit and time.time() - hit[0] < HD_TTL:
            return hit[1]
        codes = sorted({code, *p.get('codes', [])}, key=lambda c: (c != code, market_rank(c), c))
        pages = [(c, site) for c in codes for site in SHOP_SITES.get(c[-3:], ())][:HD_TRIES]
        url, failed = None, False
        for c, site in pages:
            st, body = public_get(f'https://www.samsung.com/{site}/support/model/{c}/', headers={'User-Agent': PAGE_UA})
            if st == 200:
                url = gallery_image(body.decode('utf-8', 'replace'), c)
                if url:
                    break
            elif st != 404:
                failed = True
        if url or not failed:             # a hiccup is asked again next time
            if len(self.hd) > 2000:
                self.hd.clear()
            self.hd[code] = (time.time(), url)
        return url

    def image(self, model, colour, kind):
        p = self.colours(model).get(colour)
        if not p:
            return None
        key = (model, colour, kind)
        if key in self.images:
            return self.images[key]
        if kind == HD_TYPE:               # 1-2 MB: not kept
            url = self.hd_url(p)
            if not url or not url.startswith(IMAGES):
                return None
            st, data = public_get(url, headers={'User-Agent': PAGE_UA})
            if st != 200 or not data.startswith(b'\x89PNG'):
                raise RuntimeError(f'image download failed ({st})')
            return with_credit(data)
        for it in p.get('images', []):
            if it['type'] == kind:
                if it['public']:
                    if not it['src'].startswith(STORE):
                        raise RuntimeError("Samsung's product store pointed somewhere else")
                    st, data = public_get(it['src'])
                else:
                    st, data = call('GET', self.odm_url() + it['src'], self._auth())
                if st == 200:
                    data = with_credit(data)
                    if len(self.images) > 300:
                        self.images.clear()
                    self.images[key] = data
                    return data
                raise RuntimeError(f'image download failed ({st})')
        return None


samsung = Samsung()


class Handler(BaseHTTPRequestHandler):
    def send(self, code, ctype, data, extra=None):
        self.send_response(code)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(data)))
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(data)

    def json(self, code, obj):
        self.send(code, 'application/json', json.dumps(obj).encode(), CREDIT_HEADERS)

    def do_GET(self):
        u = urlparse(self.path)
        try:
            if u.path in ('/', '/index.html'):
                with open(os.path.join(HERE, 'index.html'), 'rb') as f:
                    return self.send(200, 'text/html; charset=utf-8', f.read())
            if u.path == '/api/product':
                q = parse_qs(u.query)
                model = (q.get('model') or [''])[0].strip().upper()
                colour = (q.get('color') or [''])[0].strip().upper()
                if not MODEL_RE.match(model):
                    return self.json(400, {'error': 'Enter a model number such as SM-T970 or a product code such as EI-T5600BBEGEU'})
                cols = samsung.colours(model)
                if not cols:
                    return self.json(404, {'error': f'Samsung has no product data for {model}' + (
                        '' if model.startswith('SM-') else '. For products other than SM- models,'
                        ' enter the full product code from the label or box, e.g. EI-T5600BBEGEU')})
                # a full Galaxy product code carries the device's colour: model, two
                # colour letters, one letter, three-letter CSC (SM-A810SZSBSKC: ZS)
                if not colour and re.match(r'^SM-[A-Z0-9]{5,}[A-Z]{2}[A-Z0-9]{4}$', model):
                    colour = model[-6:-4]
                wanted = colour
                if colour not in cols:
                    colour = 'ZK' if 'ZK' in cols else sorted(cols)[0]
                p = cols[colour]
                slug = model.replace('/', '_')
                imgs = sorted(p.get('images', []), key=lambda i: int(i['type']))  # 1 = largest
                if samsung.hd_url(p):
                    imgs.insert(0, {'type': HD_TYPE, 'name': 'Full_resolution_1920x1280', 'size': None})
                return self.json(200, {
                    'credit': CREDIT,
                    'modelCode': p.get('modelCode', model), 'model': model,
                    'marketingName': p.get('marketingName', model), 'color': colour,
                    # asked-for colour Samsung has no images of
                    'missing': wanted if wanted and wanted != colour else None,
                    'colors': [{'code': c, 'thumb': f"img/{slug}/{c}/{max(v.get('images', []), key=lambda i: int(i['type']))['type']}.png"
                                if v.get('images') else None} for c, v in sorted(cols.items())],
                    'images': [{'type': i['type'], 'name': i['name'], 'size': i['size'],
                                'url': f"img/{slug}/{colour}/{i['type']}.png"} for i in imgs]})
            m = re.match(r'^/img/([A-Z0-9_-]{4,24})/([A-Z0-9]{2})/([0-9]+)\.png$', u.path)
            if m and MODEL_RE.match(m.group(1).replace('_', '/')):
                data = samsung.image(m.group(1).replace('_', '/'), m.group(2), m.group(3))
                if data is None:
                    return self.json(404, {'error': 'no such image'})
                return self.send(200, 'image/png', data, {
                    'Content-Disposition': f'inline; filename="{m.group(1)}_{m.group(2)}_{m.group(3)}.png"',
                    'Cache-Control': 'public, max-age=86400', **CREDIT_HEADERS})
            return self.json(404, {'error': 'not found'})
        except Exception as e:  # report Samsung-side failures to the page
            return self.json(502, {'error': str(e)})


if __name__ == '__main__':
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8080
    print(f'http://localhost:{port}/')
    ThreadingHTTPServer(('', port), Handler).serve_forever()
