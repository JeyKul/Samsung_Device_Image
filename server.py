#!/usr/bin/env python3
"""Samsung Device Image: official Galaxy product images from Samsung's servers.

Serves index.html and two endpoints:
  GET /api/product?model=SM-T970[&color=ZS]   colours and image links
  GET /img/SM-T970/ZS/1.png                    an image (type 1 = 330x330, 2 = 180x180, 3 = 120x120)

A model is a Galaxy model number (SM-T970) or, for products Samsung lists only
by their full product code (Galaxy Book, SmartTag, TVs, appliances), that code
(NP960XFG-KA1US, EI-T5600BBEGEU, RF23A9771SR/AA). In image paths "/" is "_".

Standard library only:  python3 server.py [port]   (default 8080)
The Samsung API flow is described in README.md.
"""
import hashlib, json, os, re, secrets, string, struct, sys, threading, time, urllib.error, urllib.request, zlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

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


class Samsung:
    """One registered client, shared by all requests; the token is renewed by re-registering."""

    def __init__(self):
        self.lock = threading.Lock()
        self.token, self.expires, self.odm = None, 0, None
        self.products, self.images = {}, {}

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

    def colours(self, model):
        """{colour code: product} for every colour Samsung has images of.

        There is no listing call. Colour codes are two letters (SM-S918BZKWXSP:
        ZK; one market's code for a colour can differ from another's, e.g. a
        Tab S7+ in Mystic Black is ZK or DB), so all 676 are asked for in
        batches of 100, the most one request takes.

        Products other than Galaxy phones, tablets and wearables (Galaxy Book,
        SmartTag, TVs, appliances) are known only by their full product code
        (NP960XFG-KA1US, EI-T5600BBEGEU), one colour per code, so a model that
        does not start with SM- is looked up that way (the colour scan refuses
        such names: 400 "Invalid request body")."""
        with self.lock:
            if model not in self.products:
                galaxy = model.startswith('SM-')
                if galaxy:
                    try:
                        found = self._scan(model)
                    except RuntimeError as e:
                        # Since 4 December 2026 Samsung refuses the colour scan to device
                        # tokens (403 "allowedScope: scpm.device"). Then rebuild the list
                        # from the full product code instead. The scan is tried first, so
                        # colours return the moment Samsung allows it again.
                        if '403' not in str(e):
                            raise
                        found = self._reconstruct(model)
                    found = found or self._default(model) or self._by_code(model)
                else:
                    found = self._by_code(model) or self._default(model)
                self.products[model] = found
            return self.products[model]

    def _scan(self, model):
        codes = [a + b for a in string.ascii_uppercase for b in string.ascii_uppercase]
        found = {}
        for i in range(0, len(codes), 100):
            pairs = [{'modelName': model, 'color': c} for c in codes[i:i + 100]]
            j = self._post('/pki/v2/products/fetch-by-model-names-and-colors',
                           {'modelNamesAndColors': pairs})
            found.update((j.get('products') or {}).get(model) or {})
        return found

    def _reconstruct(self, model):
        """Rebuild the colour list without the blocked scan: the default product
        carries a full code (SM-S928B -> SM-S928BZK4EUB), whose two colour letters
        are swapped for every code and looked up by product code, which Samsung
        still allows (same request volume as the old scan)."""
        d = (self._post('/pki/v2/products/fetch', {'modelNames': [model]})
             .get('products') or {}).get(model)
        if not d:
            return {}
        code, colour = d.get('modelCode') or '', d.get('color') or ''
        if len(colour) != 2 or colour == NO_COLOUR:
            return {colour or NO_COLOUR: d}
        at = code.find(colour, max(0, len(model) - 2))  # where the colour sits in the code
        if at < 0:
            return {}
        codes = [code[:at] + a + b + code[at + 2:]
                 for a in string.ascii_uppercase for b in string.ascii_uppercase]
        found = {}
        for i in range(0, len(codes), 100):
            for p in self._post('/pki/v1/products/fetch', {'modelCodes': codes[i:i + 100]}).get('products') or []:
                found.setdefault(p.get('color') or NO_COLOUR, p)
        return found

    def _default(self, model):
        # no colour variants known: the model's default product
        d = (self._post('/pki/v2/products/fetch', {'modelNames': [model]})
             .get('products') or {}).get(model)
        return {d.get('color') or NO_COLOUR: d} if d else {}

    def _by_code(self, code):
        """The product with this full product code (also a full Galaxy one, SM-S918BZKWXSP)."""
        for p in self._post('/pki/v1/products/fetch', {'modelCodes': [code]}).get('products') or []:
            if p.get('modelCode') == code:
                return {p.get('color') or NO_COLOUR: p}
        return {}

    def odm_url(self):
        if not self.odm:
            self._register()
        return self.odm

    def image(self, model, colour, kind):
        p = self.colours(model).get(colour)
        if not p:
            return None
        with self.lock:
            key = (model, colour, kind)
            if key in self.images:
                return self.images[key]
            for it in p.get('images', []):
                if it['type'] == kind:
                    st, data = call('GET', self.odm_url() + it['file']['downloadApi'], self._auth())
                    if st == 200:
                        data = with_credit(data)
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
                imgs = sorted(p.get('images', []), key=lambda i: -i['file']['size'])
                return self.json(200, {
                    'credit': CREDIT,
                    'modelCode': p.get('modelCode', model), 'model': model,
                    'marketingName': p.get('marketingName', model), 'color': colour,
                    # asked-for colour Samsung has no images of
                    'missing': wanted if wanted and wanted != colour else None,
                    'colors': [{'code': c, 'thumb': f"img/{slug}/{c}/{min(v.get('images', []), key=lambda i: i['file']['size'])['type']}.png"
                                if v.get('images') else None} for c, v in sorted(cols.items())],
                    'images': [{'type': i['type'], 'name': i['name'], 'size': i['file']['size'],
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
