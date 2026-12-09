# Samsung Device Image

Get the official product image of a Galaxy device, the one Samsung's Settings
app shows under *About phone/tablet*, from Samsung's own servers.

Enter a model number (`SM-T970`, `SM-S918B`, `SM-R930`, ...), pick a colour, get
the full-resolution image from Samsung's shop (1920×1280, transparent PNG)
where there is one, and the three sizes Samsung's product store keeps
(330×330, 180×180, 120×120 PNG), right-click →
*Save image as…*.

Galaxy Books, SmartTags, TVs and home appliances (the pictures Samsung's own
apps and SmartThings show) work too, by their **full product code** from the
label or box: `NP960XFG-KA1US`, `EI-T5600BBEGEU`, `QE55Q80CATXXU`,
`RF23A9771SR/AA`. Samsung lists these only per product code, so there is no
colour picker for them: each code is one colour. A Galaxy Book also works by
its bare model number (`NP750XQA`): the support search finds its full codes.

**Live:** https://samsungdeviceimage.vercel.app/?model=SM-T970

The images belong to Samsung. This project only asks Samsung's servers for
them, the way Samsung's own software does, and as little as it can: mostly
Samsung's public support search and the public product store Samsung Account
uses for device pictures (see [How it works](#how-it-works)).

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
(`server: cloudflare`). Lookups no longer need that server, except for models
the public store lacks, but the Worker has not been tried again since.

`api/handler.js` and `worker.js` are thin entries around `app.js`, which does the work.
A plain static page (GitHub Pages) cannot do this on its own: Samsung's
servers send no CORS headers, so a browser may not call them. Every version
runs the requests server-side and hands the browser the result.

Endpoints, in every version:

| Path | Returns |
|---|---|
| `/` | the page |
| `/api/product?model=SM-T970&color=ZS` | `{modelCode, model, marketingName, color, colors: [{code, thumb}], images: [{type, name, size, url}]}`; without `color`, black (`ZK`) or the first one |
| `/img/SM-T970/ZS/1.png` | the image (`0` = 1920×1280 where Samsung's shop has it, `1` = 330×330, `2` = 180×180, `3` = 120×120) |

For a product without colour variants the colour is `00`, and a `/` in a
product code is `_` in image paths (`/img/RF23A9771SR_AA/00/1.png`).

## How it works

A lookup asks Samsung as little as it can, in this order (the method of
`device_images.py`, by a friend of the project, and of the device picture in
[Galaxy Companion](https://github.com/agcarbajo/galaxy-companion)):

1. **Which colours exist: Samsung's public support search.** One request
   for the model lists its real retail codes: `SM-S928BZKGEUB`, the model,
   two colour letters, a variant letter and the three-letter market (CSC).
   Which storefront depends on the model: the UK, German and Indian ones,
   the US one for `U`/`U1`/`W` models, Korea for `N`, China and Hong Kong
   for `SM-?####`.

   ```
   GET https://esapi.samsung.com/support/search/suggestdetail/v6?siteCd=uk&suggestionValue=SM-S928B&stage=front&start=
   → {"response": {"resultData": {"resultList": [{"contentList": [{"modelCode": "SM-S928BZKGEUB"}, ...]}]}}}
   ```

   The US uses `https://www.samsung.com/us/api/support/v2/accounts/me/search/query`
   (`c_affiliatedModelSKUs`), Korea a form POST to
   `https://sribsrch.ecom.samsung.com/estoresearch-api/v1/scom/sec/suggestedSupportSearch`,
   which answers five codes at most, so Korean models also read
   `https://www.samsung.com/sec/support/sitemap.xml` (kept a day).

2. **The images: Samsung Account's public product store.** Static JSON on
   CloudFront, no account, registration or token:

   ```
   GET https://resources.samsungosp.com/v1/products/SM-S928BZKGEUB.json
   → {"modelName": "SM-S928", "modelCode": "SM-S928BZKGEUB", "marketingName": "Galaxy S24 Ultra",
      "images": [{"url": "https://resources.samsungosp.com/v1/products/images/SM-S928BZKGEUB_330x330.png",
                  "resolution": "330x330"}, ...180x180, 120x120]}
   ```

   The store keeps a colour under some markets' codes only, so a colour's
   codes are tried in the markets it most often has (`EUB`, `XAR`, `XSA`,
   `KOO`, `INS`, ...), at most four, usually one. Products outside `SM-`
   (`NP960XFG-KA1US`, `EI-T5600BBEGEU`, `RF23A9771SR%2FAA`) are there under
   their full code; a bare model (`SM-T970`) gives its default colour.

3. **Full resolution: Samsung's shop gallery.** Each colour's support page
   (`https://www.samsung.com/uk/support/model/SM-S928BZKGEUB/`) shows the
   shop's gallery image of that code, and Samsung's image server hands it out
   at its original size, 1920×1280 with a transparent background:

   ```
   https://images.samsung.com/is/image/samsung/p6pim/uk/2401/gallery/uk-galaxy-s24-ultra-491396-sm-s928bzkgeub-539463970?fmt=png-alpha
   ```

   Only codes a country's shop sells have one, so a colour's codes are tried
   in the shops of their markets (`EUB` → uk, de; `INS` → in; `XEF` → fr; ...),
   six pages at most, and the answer is kept a day. Without one, the 330×330
   store image is the largest.

4. **Only what the store lacks: the product API.** An unreleased model with
   Samsung's placeholder image has no retail code anywhere yet, and a colour
   may be in no market tried; those go to the API Samsung's Settings app
   uses (below), as one batched request for real codes.

So a Galaxy model costs one search and one small file per colour, all from
Samsung's public, cached servers. The old way asked the product API about
all 676 two-letter colour codes for every model.

The product API, found by reading **SCPMAgent** (`com.samsung.android.scpm`, Samsung Cloud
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

The colour code is two letters of the device's full product code, right after
the model (`SM-S918BZKWXSP` → `ZK`) or after one more letter on some tablets
(`SM-T970NDBEEUX` → `DB`). One colour can have different codes in different
markets: a Tab S7+ in Mystic Black is `ZK` or `DB`. The product API has no call
that lists a model's colours (`fetch-by-model-names-and-colors` takes a list of
guesses, and since 4 December 2026 refuses device tokens with `403
allowedScope: scpm.device`), which is why the colours now come from the
support search's real retail codes.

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
