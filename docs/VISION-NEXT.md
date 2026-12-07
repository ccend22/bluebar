# BlueBar Vision 02

Separate local prototype at `public/vision/next/`. The first prototype remains at
`public/vision/index.html`. Neither connects to BlueBar orders, accounts, or the database.

## Start

```sh
npm run vision:next
```

Open http://127.0.0.1:5187/next/index.html on this Mac. The existing preview server also
serves the first prototype at http://127.0.0.1:5187/index.html.

For RF-DETR, start the already installed local model in another terminal:

```sh
.vision-env/bin/python scripts/vision-rfdetr.py
```

The automatic setting uses RF-DETR when `/health` responds, otherwise downloads and
loads EfficientDet Lite2 in the browser. Camera capture needs localhost or trusted
HTTPS. The page does not connect directly to IP cameras or RTSP. Model downloads need
internet; the simulation needs neither a model nor camera permission.

## Try it

1. **Provo simulimin** starts synthetic detections on a diagram with four tables. It
   runs through the same tracking, counting, and table-state code as live frames.
2. Watch entry/exit counts. The person at table 3 leaves after 14 seconds; after
   10 seconds without a person it requires cleaning. Confirm **U pastrua** manually.
3. **U shërbye** acknowledges service; it does not infer delivery or write an order.
4. In **Disponueshmëria për Assistant**, enter a party size, check availability, and
   create/cancel a two-minute trial hold. These are local rules, not an LLM or real
   booking integration. Capacity and freshness are rechecked on every hold attempt.
5. **Hap kamerën** or **Hap video** starts a new session and discards trial holds and
   session counters. Camera selection is under configuration; stop before changing it.
6. Draw table zones including chairs, or enter their coordinates using the accessible
   form. Set each table's actual seat capacity. Auto-detection proposes zones with a
   default capacity of four: the model cannot verify capacity.
7. Configure a finite entry line and direction, then activate it. The arrow points
   inward. Changing the line restarts counts. Counts include staff and repeated visits.
8. Export the last 200 session events to JSON. The on-screen list shows the latest 40.

Only zone geometry, capacity, and entry-line configuration are stored in localStorage,
under a separate key from prototype 01. Simulation edits do not overwrite real-mode
configuration. Camera and video currently share real-mode configuration: check every
zone whenever the source or angle changes. Runtime table states and holds are never
restored as known/available after a refresh.

## Decisions and performance

- One inference request at a time, adjustable ceiling of 2/5/10 analyzed frames per
  second. Actual throughput depends on the device and model. No multi-camera claim.
- Skip duplicate video timestamps; one detector handles both watching and scanning.
- JPEG buffer reused, longest width capped at 960 pixels, four-second request timeout.
- Stop capture/inference when the page is hidden. Uploaded videos do not loop, avoiding
  repeated counts at the loop boundary. Stopping invalidates in-flight results.
- Geometry-based, one-to-one temporary tracks, three-observation confirmation, short
  track expiry, finite crossing line, dead band, and crossing cooldown. This is a small
  prototype tracker, **not ByteTrack** and not validated for crowds or long occlusions.
- Empty tables require three seconds of evidence; occupied tables need two seconds
  of presence and ten seconds of absence before departure. Every confirmed visit
  requires manual cleaning confirmation before becoming free again.
- Observations older than three seconds, stopped sources, and inference errors make
  availability unknown. A new detected arrival blocks a hold before occupancy settles.
- Table actions and hold controls keep stable DOM nodes to preserve keyboard focus.
- No image/audio recording by this prototype. RF-DETR receives JPEGs over the local
  preview proxy; browser mode runs locally after downloading the model.

## Limits

People in table zones are a count estimate, not proof of sitting or unique customers.
Tracking can swap IDs in crowds; fast crossings can be missed. Table zones may overlap
and automatic proposals need manual correction. A confidence score is not a calibrated
probability. Glasses/cups are imperfect proxies for items left on a table. The system
cannot verify complete orders, finished meals, hygiene, or future reservation slots.

Trial holds exist only in this tab and expire after two minutes. There is no backend
transaction, cross-tab/cross-device conflict protection, calendar, guest identity,
payment, messaging, or actual AI Assistant connection. Do not use them for real bookings.
Real reservations require the server-authoritative booking workflow discussed separately.

## Validation

```sh
npm run test:vision
node --check public/vision/next/app.js
npm run build
```

The regression suite covers crossing direction, finite-line bounds, jitter, stale
tracks, matching, invalid detections, unknown table states, brief absences, cleaning
confirmation, capacity, duplicate holds, expiration, and synthetic end-to-end counts.
Browser checks exercised simulation, service/cleaning confirmation and availability.
A live Mac RF-DETR session also returned detections. Detection accuracy and latency
under real restaurant conditions have not been benchmarked. Mobile visual validation
remains to be completed; desktop browser testing was stopped to preserve the user's
active live-camera session.
