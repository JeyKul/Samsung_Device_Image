# Samsung Device Image

Get the official product image of a Galaxy device, the one Samsung's Settings
app shows under *About phone/tablet*, from Samsung's own servers.

Enter a model number (`SM-T970`, `SM-S918B`, `SM-R930`, ...), pick a colour, get
the three sizes Samsung keeps (330×330, 180×180, 120×120 PNG), right-click →
*Save image as…*.

Galaxy Books, SmartTags, TVs and home appliances (the pictures Samsung's own
apps and SmartThings show) work too, by their **full product code** from the
label or box: `NP960XFG-KA1US`, `EI-T5600BBEGEU`, `QE55Q80CATXXU`,
`RF23A9771SR/AA`. Samsung lists these only per product code, so there is no
colour picker for them: each code is one colour.

**Live:** https://samsungdeviceimage.vercel.app/?model=SM-T970

The images belong to Samsung. This project only asks Samsung's servers for
them, the same way Samsung's software on a Galaxy device does.

## Credit required

Free to use, but wherever you use it, name it. If you publish or show an
image or anything else you got from the website or its API (in an article, a
post, a video, a shop listing, an ad, an app, a website), credit it there:

> Image: Samsung Device Image by JeyKul (github.com/JeyKul/Samsung_Device_Image)

A line in the caption, the description, the credits or the image's source line
is enough. A website, app or bot built on this code must show the same credit
to its users. The images themselves still belong to Samsung. The full terms
are in [LICENSE](LICENSE).

Every image file carries the credit inside it (PNG text chunks `Source`,
`Copyright`, `Disclaimer`, as exiftool and image viewers show them), every API
answer has it in a `credit` field, and every response has an
`X-Credit-Required` header and a `Link: <…LICENSE>; rel="license"` header.

## Run it

**Locally** (Python 3, standard library only):

```sh
python3 server.py          # http://localhost:8080/
python3 server.py 9000     # another port
```

**On Vercel** (free Hobby plan is plenty): import this repository at
<https://vercel.com/new>, framework preset *Other*, no build command; every
push redeploys. `index.html` is served as a static file, and `vercel.json`
sends `/api/product` and `/img/...` to the function in `api/handler.js`.

**On Cloudflare Workers:** `npx wrangler deploy` (entry `worker.js`). Since
December 2026 Cloudflare answers this Worker's requests to Samsung's product
server (`odm.samsungcloud.com`, on AWS) with its own `403 Forbidden`
(`server: cloudflare`), so the Worker no longer works there.

`api/handler.js` and `worker.js` are thin entries around `app.js`, which does the work.
A plain static page (GitHub Pages) cannot do this on its own: Samsung's
servers send no CORS headers, so a browser may not call them. Every version
runs the requests server-side and hands the browser the result.

Endpoints, in every version:

| Path | Returns |
|---|---|
| `/` | the page |
| `/api/product?model=SM-T970&color=ZS` | `{modelCode, model, marketingName, color, colors: [{code, thumb}], images: [{type, name, size, url}]}`; without `color`, black (`ZK`) or the first one |
| `/img/SM-T970/ZS/1.png` | the image (`1` = 330×330, `2` = 180×180, `3` = 120×120) |

For a product without colour variants the colour is `00`, and a `/` in a
product code is `_` in image paths (`/img/RF23A9771SR_AA/00/1.png`).

## How it works

Found by reading **SCPMAgent** (`com.samsung.android.scpm`, Samsung Cloud
Platform Manager), a system app on One UI: Settings registers with it, and it
downloads the product data that Settings turns into `DeviceImage.png`. The
classes that matter: `com.samsung.scsp.odm.dos.product.ScspProduct` (product
API), `com.samsung.scsp.framework.core.ers.ErsImpl` (endpoint discovery),
`...core.identity.AbstractRegisterApi` and `DeviceId` (registration),
`...core.network.HeaderSetup` and `SContextHolder.UserAgentFactory` (headers).
The product SDK is marked `accountRequired = false`: no Samsung account.

### 1. Endpoint discovery

```
GET https://ers.samsungcloud.com/ers/v1/endpoints
x-sc-app-id: o5xg4fkos4            (SCPMAgent's app id)
x-sc-device-model: SM-T970
x-sc-os-type: android
x-sc-os-version: 30
x-sc-device-csc: DBT
x-sc-device-cc: DEU
x-sc-network-mcc / x-sc-network-mnc: (empty on Wi-Fi)
User-Agent: SM-T970; T970XXS7DXH1; com.samsung.android.scpm=3.3.11.2; android sdk=30, sw=11; core=1.2.000012;

→ {"default": "https://api.samsungcloud.com",
   "play":    "https://play.samsungcloud.com",
   "odm":     "https://odm.samsungcloud.com"}
```

Fallback server: `https://ers.samsungcloudplatform.com/ers/v1/endpoints`.

### 2. Device registration (a device token, no account)

```
POST {play}/identity/v2/device/register?deviceCurrentTime=<ms since epoch>
x-sc-app-id: o5xg4fkos4
x-sc-cdid:   PBKDF2-HMAC-SHA1(<Android ID>, salt "LINDOR", 30 rounds, 16 bytes), hex
x-sc-pdid:   the same of the device serial (or IMEI)
User-Agent:  as above
Content-Type: application/json

{"app":    {"version": "3.3.11.2", "sdkVersion": "1.2.000012"},
 "device": {"osType": "android", "osVersion": "30", "platformVersion": "30000",
            "type": "tablet", "countryCode": "DEU", "modelName": "SM-T970",
            "alias": "Galaxy Tab S7+", "osUserId": "0", "osUserInfoFlag": "0",
            "modelCode": "SM-T970", "csc": "DBT"}}

→ {"dvcId": "...", "tokens": [{"type": "device", "accessToken": "...", "expiresIn": ...}]}
```

Only hashes of the two ids are sent. This project hashes random ids, so no
real device is registered. The token is renewed by registering again (the
app itself uses `{play}/identity/v2/device/token/renew`).

### 3. Product data

```
POST {odm}/pki/v1/products/fetch
Authorization: Bearer <device accessToken>
User-Agent: ...; dos=1.0.0807;
Content-Type: application/json

{"modelCodes": ["SM-T970"]}

→ {"products": [{"modelCode": "SM-T970", "marketingName": "Galaxy Tab S7+", "color": "ZK",
                 "images": [{"type": "1", "name": "Front_Image_330x330",
                             "file": {"downloadApi": "/pki/v1/files/<id>", "extension": "png",
                                      "size": 77329, "revision": 2}}, ...]}]}
```

This call refuses an `x-sc-app-id` header (the token carries the app).
`modelCodes` also takes full product codes (`SM-T970NZKAEUB`), and it is the
only call that knows products outside the Galaxy `SM-` range: Galaxy Book
(`NP960XFG-KA1US`), SmartTag (`EI-T5600BBEGEU`), TVs (`QE55Q80CATXXU`),
appliances (`RF23A9771SR/AA`, `VR50T95735W/WA`). These are registered under the
full code as their `modelName`, with no `color`; the v2 calls below report the
bare model numbers (`NP960XFG`, `EI-T5600`) as `unregistered`. Also in
the SDK: `/pki/v2/products/fetch` and `/pki/v2/products/fetch-by-model-names-and-colors`
(`{"modelNamesAndColors": [{"modelName": ..., "color": ...}]}`).

### Colours

```
POST {odm}/pki/v2/products/fetch-by-model-names-and-colors
{"modelNamesAndColors": [{"modelName": "SM-T970", "color": "ZS"}, ...]}

→ {"unregistered": [{"modelName": ..., "color": <codes Samsung does not know>}],
   "products": {"SM-T970": {"ZS": {"modelCode": "SM-T970NZSAEUF", "images": [...]}, ...}}}
```

The colour code is two letters of the device's full product code, right after
the model (`SM-S918BZKWXSP` → `ZK`) or after one more letter on some tablets
(`SM-T970NDBEEUX` → `DB`). One colour can have different codes in different
markets: a Tab S7+ in Mystic Black is `ZK` or `DB`. There is no call that lists
a model's colours, so this project asks for all 676 two-letter codes in batches
of 100, the most one request takes (above that: "You may have exceeded the
maximum number of model codes"). `/pki/v2/products/fetch` with
`{"modelNames": [...]}` gives the default colour in the same format.

Since **4 December 2026** Samsung answers `fetch-by-model-names-and-colors`
with `403 allowedScope: scpm.device` for the device token this project uses, so
that call no longer lists colours. The project then rebuilds the list another
way: `/pki/v2/products/fetch` still returns the model's default full product
code (`SM-S928B` → `SM-S928BZK4EUB`), and `/pki/v1/products/fetch` by product
code is still allowed, so it swaps the two colour letters in that code across
all 676 combinations and asks for those — the same volume as the old scan, one
CSC. The scan is still tried first, so full colours return automatically if
Samsung lifts the restriction.

### Where a device keeps its colour

Samsung writes each device's full product code at the factory into its EFS
partition: `sec_efs` (mounted as `/efs`), file `imei/prodcode.dat`, with a copy
in `param`. One UI exposes it as the `ril.product_code` property, which
Settings reads; its colour code is what Settings asks SCPM for.

### 4. The image

```
GET {odm}/pki/v1/files/<id>
Authorization: Bearer <device accessToken>
```

The file URLs need the token too (401 without it), which is why the images
are served through this project rather than linked.

## Credits

Found while porting mainline Linux to the Galaxy Tab S7+
([gts7xl-mainline](https://github.com/JeyKul/gts7xl-mainline)), for the device
picture in [Galaxy Companion](https://github.com/agcarbajo/galaxy-companion).

## License

MIT with an attribution clause: see [LICENSE](LICENSE). Credit
"Samsung Device Image by JeyKul" wherever you use it.
