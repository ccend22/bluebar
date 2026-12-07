# BlueBar camera trial

Standalone browser prototype in `public/vision/`. It does not connect to BlueBar accounts, APIs, orders, or the database. No camera image is uploaded or stored. It downloads MediaPipe Tasks Vision 0.10.14 from jsDelivr and Google's EfficientDet Lite0 float32 v1 model (~14 MB), then runs person detection on the device. Internet is needed for these downloads.

## Local computer preview

```sh
node scripts/vision-preview.mjs
```

Open http://127.0.0.1:5185/. This server exposes only the prototype's four files. It defaults to loopback, without the rest of the repository or any API. Vite/build also serve the files at `/vision/index.html`.

## iPhone

Safari must load the page over **trusted HTTPS**. Plain HTTP on a LAN IP cannot access the camera; localhost on an iPhone refers to the phone, not the Mac. The prototype has not been publicly deployed.

Two deployment options:

- Put only the four files in `public/vision/` on an HTTPS static host, after approval to publish. Do not upload the rest of BlueBar or environment files.
- Serve locally using a certificate whose issuer the iPhone already trusts and whose SAN matches the Mac's LAN IP or hostname. Both devices must share the same reachable network:

```sh
node scripts/vision-preview.mjs --host 0.0.0.0 --port 5185 --cert /path/to/trusted-cert.pem --key /path/to/key.pem
```

Open `https://<Mac-LAN-IP-or-hostname>:5185/` in Safari. A certificate warning means HTTPS trust is not ready; do not treat clicking through it as a camera setup solution. The repository's old `.demo-cert` is self-signed and is not assumed trusted by the iPhone.

## Stronger engine on the Mac (RF-DETR)

The iPhone is the camera and the screen, in Safari; the Mac does the analysis with RF-DETR
(Apache 2.0), the role a small computer at the bar would play.

```sh
python3.12 -m venv .vision-env && .vision-env/bin/pip install rfdetr   # once, ~1 GB
sh scripts/vision-start.sh                                             # RF-DETR + page + iPhone link
```

The script prints a `https://….trycloudflare.com` link: open it in Safari on the iPhone. "Kush e analizon pamjen" switches to **Mac-u · RF-DETR** on its own; each frame goes to the Mac through that link (Cloudflare carries it, it isn't stored) and the boxes come back. On the Mac itself the page is http://127.0.0.1:5185, where an iPhone set up as Continuity Camera can be picked from the **Kamera** list instead. Ctrl+C stops everything; the link changes on every start.

Measured on an M4 with three photos: RF-DETR found 6–11 tables per room and the glasses on them, about 60 ms a frame; EfficientDet-Lite2 found 0–2 tables and no glasses.

## Trial procedure

1. Fix the phone (or use **Provo me video** with a clip recorded at the bar). Tap **Hap kamerën** and allow the camera; the first start downloads the EfficientDet-Lite2 model (~12 MB).
2. Tap **Vizato tavolinë** and drag from one corner of the table to the opposite one, chairs included. Up to six tables; they are remembered on this device.
3. Blue boxes are people, purple ones glasses, bottles, plates and cutlery, each with how sure the model is. A box counts for the table holding its centre. If a person's centre is outside all zones, at least 35% body-box overlap can assign them to one table; objects still require their centre inside. This is a geometric heuristic, not a sitting/standing classifier.
4. Presence builds up while someone is seen and drains while nobody is, so a seated person the detector misses now and then still holds the table: taken after ~3 s of net presence, free after ~15 s with nobody.
5. Seated past the chosen wait (20 s, 1 or 5 minutes) without **U kujdesa**: one alert (sound, vibration where supported). Guests gone with glasses or plates still seen: **Për t'u pastruar**, until they're no longer seen or **U pastrua**.
6. **Ndjeshmëria** trades misses against false boxes. Leaving Safari stops the camera; the tables stay drawn.

## Validation

```sh
node --test scripts/vision-state.test.js
node --check public/vision/app.js
npm run build
```

Tests cover transient presence, vacancy confirmation, one alert per visit, acknowledgement, gaps, and overlap assignment. A real iPhone trial is still required for camera permissions, model inference speed, heating/battery use, detection quality and sound.

Table scanning requires at least three successful frames. Confirmation counts distinct frames, so duplicate boxes in one frame cannot confirm a table. Chairs are assigned to the nearest eligible table, and leftover chair groups must remain compact rather than chaining across the room. Regression tests also cover these cases. These changes improve post-processing; detection accuracy has not yet been measured against labelled footage from the bar. After changing camera position, scan again and check the proposed zones manually.

References: https://developers.google.com/edge/mediapipe/solutions/vision/object_detector/web_js and https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia
