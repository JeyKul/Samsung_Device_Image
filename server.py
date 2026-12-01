#!/usr/bin/env python3
"""Samsung Device Image: official Galaxy product images from Samsung's servers.

Serves index.html and two endpoints:
  GET /api/product?model=SM-T970   product info and image links
  GET /img/SM-T970/1.png           an image (type 1 = 330x330, 2 = 180x180, 3 = 120x120)

Standard library only:  python3 server.py [port]   (default 8080)
The Samsung API flow is described in README.md.
"""
import hashlib, json, os, re, secrets, sys, threading, time, urllib.error, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

APP_ID = 'o5xg4fkos4'         # SCPMAgent's Samsung Cloud app id
APP_VERSION = '3.3.11.2'      # SCPMAgent version
CORE_SDK = '1.2.000012'       # com.samsung.scsp.framework.core
DOS_SDK = '1.0.0807'          # com.samsung.scsp.odm.dos
CLIENT_MODEL, BUILD, SDK, RELEASE = 'SM-T970', 'T970XXS7DXH1', '30', '11'
CSC, CC3 = 'DBT', 'DEU'
MODEL_RE = re.compile(r'^[A-Z0-9-]{4,20}$')
HERE = os.path.dirname(os.path.abspath(__file__))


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

    def product(self, model):
        with self.lock:
            if model in self.products:
                return self.products[model]
            st, b = call('POST', self.odm_url() + '/pki/v1/products/fetch', self._auth(),
                         {'modelCodes': [model]})
            if st == 401:
                self.token = None
                st, b = call('POST', self.odm_url() + '/pki/v1/products/fetch', self._auth(),
                             {'modelCodes': [model]})
            if st != 200:
                raise RuntimeError(f'product lookup failed ({st})')
            prods = json.loads(b).get('products') or []
            p = prods[0] if prods else None
            self.products[model] = p
            return p

    def odm_url(self):
        if not self.odm:
            self._register()
        return self.odm

    def image(self, model, kind):
        p = self.product(model)
        if not p:
            return None
        with self.lock:
            key = (model, kind)
            if key in self.images:
                return self.images[key]
            for it in p.get('images', []):
                if it['type'] == kind:
                    st, data = call('GET', self.odm_url() + it['file']['downloadApi'], self._auth())
                    if st == 200:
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
        self.send(code, 'application/json', json.dumps(obj).encode())

    def do_GET(self):
        u = urlparse(self.path)
        try:
            if u.path in ('/', '/index.html'):
                with open(os.path.join(HERE, 'index.html'), 'rb') as f:
                    return self.send(200, 'text/html; charset=utf-8', f.read())
            if u.path == '/api/product':
                model = (parse_qs(u.query).get('model') or [''])[0].strip().upper()
                if not MODEL_RE.match(model):
                    return self.json(400, {'error': 'Enter a model number such as SM-T970'})
                p = samsung.product(model)
                if not p:
                    return self.json(404, {'error': f'Samsung has no product data for {model}'})
                imgs = sorted(p.get('images', []), key=lambda i: -i['file']['size'])
                return self.json(200, {
                    'modelCode': p.get('modelCode', model), 'marketingName': p.get('marketingName', model),
                    'color': p.get('color'),
                    'images': [{'type': i['type'], 'name': i['name'], 'size': i['file']['size'],
                                'url': f"img/{model}/{i['type']}.png"} for i in imgs]})
            m = re.match(r'^/img/([A-Z0-9-]{4,20})/([0-9]+)\.png$', u.path)
            if m:
                data = samsung.image(m.group(1), m.group(2))
                if data is None:
                    return self.json(404, {'error': 'no such image'})
                return self.send(200, 'image/png', data, {
                    'Content-Disposition': f'inline; filename="{m.group(1)}_{m.group(2)}.png"',
                    'Cache-Control': 'public, max-age=86400'})
            return self.json(404, {'error': 'not found'})
        except Exception as e:  # report Samsung-side failures to the page
            return self.json(502, {'error': str(e)})


if __name__ == '__main__':
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8080
    print(f'http://localhost:{port}/')
    ThreadingHTTPServer(('', port), Handler).serve_forever()
