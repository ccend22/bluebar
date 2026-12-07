// Blue Vision background service: watches the camera day and night with no page open.
// The model server (vision-rfdetr.py) reads the camera and finds the boxes; this service tracks
// people, tables and the entrance with the page's own logic (public/vision/next/logic.js), writes
// every event to vision-data.nosync/events/<day>.jsonl and answers the page in "Shërbimi" mode.
// Listens on 127.0.0.1 only; the page server (vision-preview.mjs) forwards /service/* from this Mac.
//
//   node scripts/vision-service.mjs
import http from 'node:http';
import { readFile, writeFile, appendFile, mkdir } from 'node:fs/promises';
import { Tracker, StaffAttendance, normalise, unreflected, initialTable, tableObservation, tableStatus, confirmClean, available, DEFAULT_GATE } from '../public/vision/next/logic.js';
import { assign } from '../public/vision/state.js';

const DATA = new URL('../vision-data.nosync/', import.meta.url), CONFIG = new URL('service.json', DATA), ATTENDANCE = new URL('attendance.json', DATA), EVENTS = new URL('events/', DATA);
const MODEL = 'http://127.0.0.1:5186', PORT = 5188;
const THINGS = new Set(['cup', 'wine glass', 'bottle', 'bowl', 'fork', 'knife', 'spoon']); // what makes a left table "to clean", as on the page
const LABEL = { free: 'e lirë', occupied: 'e zënë', dirty: 'për pastrim' };

// The room: drawn on the page in "Shërbimi" mode and kept here, so it survives restarts.
const box = (b) => b && ['x', 'y', 'w', 'h'].every((k) => Number.isFinite(b[k])) && b.x >= 0 && b.y >= 0 && b.w > 0 && b.h > 0 && b.x + b.w <= 1.001 && b.y + b.h <= 1.001;
function sanitize(c) {
  const zones = (Array.isArray(c?.zones) ? c.zones : []).filter((z) => box(z) && Number.isInteger(z.id) && z.id > 0 && Number.isInteger(z.seats) && z.seats >= 1 && z.seats <= 20).slice(0, 16);
  const g = c?.gate, gateOk = g && ['x', 'y'].includes(g.axis) && [g.position, g.start, g.end].every(Number.isFinite) && g.end > g.start && [-1, 1].includes(g.entrySide);
  return {
    zones: zones.map(({ id, x, y, w, h, seats }) => ({ id, x, y, w, h, seats })),
    mirrors: (Array.isArray(c?.mirrors) ? c.mirrors : []).filter(box).slice(0, 8).map(({ x, y, w, h }) => ({ x, y, w, h })),
    gate: gateOk ? { enabled: Boolean(g.enabled), axis: g.axis, position: g.position, start: g.start, end: g.end, entrySide: g.entrySide } : { ...DEFAULT_GATE },
    threshold: [0.25, 0.35, 0.5].includes(c?.threshold) ? c.threshold : 0.35,
    rate: [200, 500, 1000].includes(c?.rate) ? c.rate : 500, // 2 frames/s is plenty for tables and a door
    wait: [20, 60, 300].includes(c?.wait) ? c.wait : 300,
    camera: Number.isInteger(c?.camera) && c.camera >= 0 && c.camera < 8 ? c.camera : 0,
  };
}
let config = sanitize(await readFile(CONFIG, 'utf8').then(JSON.parse, () => ({})));
let zones = config.zones.map((z) => ({ ...z, state: initialTable() }));

// Re-id embeddings from the model server (youtu re-id, measured on Kamera 4: the same person
// ~0.89 a second apart, 0.64 after a pose change, a different person 0.31).
const tracker = new Tracker({ same: 0.62, margin: 0.08 }), names = new Map(), attendance = new StaffAttendance();
let latest = null, failing = false, entries = 0, exits = 0, day = new Date().toDateString(), lastId = 0;
const recent = [];
await mkdir(EVENTS, { recursive: true });
try {
  const saved = JSON.parse(await readFile(ATTENDANCE, 'utf8'));
  if (saved.day === day && Array.isArray(saved.people) && Array.isArray(saved.identities)) {
    attendance.people = new Map(saved.people.map((p) => [p.name, p]));
    tracker.identities = new Map(saved.identities);
    tracker.issued = new Set(Array.isArray(saved.issued) ? saved.issued : saved.identities.map(([, number]) => number));
    tracker.nextNumber = Number.isInteger(saved.nextNumber) ? saved.nextNumber : Math.max(0, ...tracker.issued);
    tracker.count = tracker.issued.size;
    for (const [name, number] of tracker.identities) { names.set(number, name); attendance.byNumber.set(number, name); }
    entries = Number.isInteger(saved.entries) ? saved.entries : 0;
    exits = Number.isInteger(saved.exits) ? saved.exits : 0;
  }
} catch { /* first run */ }
let saveChain = Promise.resolve();
function persistAttendance() {
  const data = JSON.stringify({ day, nextNumber: tracker.nextNumber, issued: [...tracker.issued], entries, exits, identities: [...tracker.identities], people: attendance.snapshot() });
  saveChain = saveChain.then(() => writeFile(ATTENDANCE, data, { mode: 0o600 })).catch(() => {});
}
// Every event goes to today's file: the history is there for whoever opens the page later.
function record(message, { kind = 'system', who = null, tone = '' } = {}) {
  const event = { id: ++lastId, at: new Date().toISOString(), kind, who, message, tone };
  recent.push(event); if (recent.length > 500) recent.shift();
  appendFile(new URL(`${event.at.slice(0, 10)}.jsonl`, EVENTS), JSON.stringify(event) + '\n').catch(() => {});
}
const person = (n) => ({ kind: 'person', who: names.get(n) ?? `#${n}` });
const table = (id, tone = '') => ({ kind: 'table', who: `T${id}`, tone });

async function frame() {
  const r = await fetch(`${MODEL}/ip/frame?cam=${config.camera}`, { signal: AbortSignal.timeout(4000) });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `kamera ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}
async function detect(jpeg) {
  const r = await fetch(`${MODEL}/detect?looks=1`, { method: 'POST', body: jpeg, headers: { 'Content-Type': 'image/jpeg' }, signal: AbortSignal.timeout(6000) });
  if (!r.ok) throw new Error(`analiza ${r.status}`);
  return (await r.json()).boxes;
}

async function tick() {
  const began = Date.now();
  try {
    if (new Date().toDateString() !== day) { // a new day starts the counts and the numbers again
      day = new Date().toDateString(); entries = exits = 0; tracker.reset(); names.clear(); attendance.reset(); persistAttendance();
      record('Dita e re: numërimi rinisi nga zero.');
    }
    const jpeg = await frame(), boxes = await detect(jpeg), now = Date.now();
    if (failing) record('Analiza u rikthye.');
    failing = false;
    const all = unreflected(normalise(boxes, 0.2), config.mirrors);
    const detections = all.filter((b) => b.score >= config.threshold);
    const persons = detections.filter((b) => b.label === 'person');
    const result = tracker.update(persons, now, config.gate);
    for (const n of result.appeared) record('u shfaq në pamje', person(n));
    for (const n of result.returned) record(names.has(n) ? 'u rikthye' : 'u rikthye · njohur nga veshja', person(n));
    for (const { from, to, name } of result.relinked) { names.delete(from); attendance.relink(from, to); record(`identiteti u korrigjua: #${from} → #${to}`, { kind: 'person', who: name }); }
    for (const { number, name } of result.named) {
      names.set(number, name); record(`u njoh nga fytyra · #${number}`, person(number));
      for (const e of attendance.name(number, name, now)) record(e.direction === 'entry' ? 'staf · hyri në punë ↘' : 'staf · doli nga puna ↗', { kind: 'person', who: name });
    }
    for (const e of result.events) {
      if (e.direction === 'entry') entries++; else exits++;
      record(e.direction === 'entry' ? 'hyri në lokal ↘' : 'doli nga lokali ↗', person(e.number));
      const staff = attendance.cross(e);
      if (staff) record(staff.direction === 'entry' ? 'staf · hyri në punë ↘' : 'staf · doli nga puna ↗', { kind: 'person', who: staff.name });
    }
    if (result.appeared.length || result.returned.length || result.named.length || result.relinked.length || result.events.length) persistAttendance();
    for (const n of result.lost) record('doli nga pamja', { ...person(n), tone: 'muted' });
    const people = assign(zones, result.visible.map((t) => t.box)), things = assign(zones, detections.filter((b) => THINGS.has(b.label)));
    zones.forEach((z, i) => {
      const before = z.state.status;
      z.state = tableObservation(z.state, people[i], things[i], now);
      if (before !== z.state.status) { z.state.alerted = false; if (LABEL[z.state.status]) record(LABEL[z.state.status], table(z.id, z.state.status === 'dirty' ? 'alert' : '')); }
      if (!z.state.alerted && attention(z, now)) { z.state.alerted = true; record(`pa shërbim prej ${config.wait >= 60 ? `${config.wait / 60} min` : `${config.wait} s`}`, table(z.id, 'alert')); }
    });
    latest = {
      jpeg, at: now, ms: Date.now() - began,
      tracks: result.visible.map((t) => ({ number: t.number, name: names.get(t.number) ?? null, box: { x: t.box.x, y: t.box.y, w: t.box.w, h: t.box.h } })),
      detections: detections.filter((b) => b.label !== 'person').map(({ x, y, w, h, label, score }) => ({ x, y, w, h, label, score })),
    };
  } catch (error) {
    if (!failing) record(`Analiza u ndërpre: ${error.message.replace(/\.$/, '')}. Po provoj përsëri.`, { tone: 'error' });
    failing = true; tracker.tracks = []; zones.forEach((z) => { z.state.last = null; }); // keep the numbering: #N stays #N
  }
  setTimeout(tick, failing ? 3000 : Math.max(50, config.rate - (Date.now() - began)));
}
const attention = (z, now) => tableStatus(z.state, now, true) === 'occupied' && z.state.service === 'waiting' && now - z.state.since >= config.wait * 1000;
const live = () => !failing && latest && Date.now() - latest.at < 5000;

function state(after) {
  const now = Date.now(), on = live();
  return {
    live: on, ms: latest?.ms ?? null, frameAt: latest?.at ?? null, day,
    seen: tracker.count, entries, exits, staff: attendance.snapshot(), staffPresent: attendance.present, camera: config.camera,
    tracks: on ? latest.tracks : [], detections: on ? latest.detections : [],
    zones, mirrors: config.mirrors, gate: config.gate, settings: { threshold: config.threshold, rate: config.rate, wait: config.wait },
    free: available(zones, [], 1, now, on).length,
    events: recent.filter((e) => e.id > after).slice(-200),
  };
}
const body = (req) => new Promise((done) => { let s = ''; req.on('data', (c) => { s += c; if (s.length > 100_000) req.destroy(); }); req.on('end', () => done(s)); req.on('error', () => done('')); });

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost'), json = (code, data) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); };
  const [, what, id, action] = url.pathname.split('/');
  if (req.method === 'GET' && what === 'state') return json(200, state(Number(url.searchParams.get('after')) || 0));
  if (req.method === 'GET' && what === 'frame') {
    if (!latest) return json(404, { error: 'Ende pa pamje.' });
    res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' }); return res.end(latest.jpeg);
  }
  if (req.method === 'POST' && what === 'config') {
    let incoming; try { incoming = JSON.parse(await body(req)); } catch { return json(400, { error: 'Konfigurim i pavlefshëm.' }); }
    const next = sanitize({ ...config, ...incoming });
    const moved = JSON.stringify(next.zones) !== JSON.stringify(config.zones);
    if (JSON.stringify(next.gate) !== JSON.stringify(config.gate)) { tracker.reset(); entries = exits = 0; names.clear(); attendance.reset(); persistAttendance(); record('Vija e hyrjes u ndryshua; numërimi rinisi nga zero.'); }
    else if (next.camera !== config.camera) { tracker.tracks.forEach((t) => { t.seen = -Infinity; }); record('Kamera u ndryshua; numrat e personave vazhdojnë.'); } // the people seen so far are remembered by their look
    config = next; await writeFile(CONFIG, JSON.stringify(config, null, 2));
    if (moved) { const old = new Map(zones.map((z) => [z.id, z.state])); zones = config.zones.map((z) => ({ ...z, state: old.get(z.id) ?? initialTable() })); record(`Harta e sallës u ruajt: ${zones.length} ${zones.length === 1 ? 'tavolinë' : 'tavolina'}.`); }
    return json(200, state(lastId));
  }
  if (req.method === 'POST' && what === 'reset') { entries = exits = 0; tracker.reset(); names.clear(); attendance.reset(); persistAttendance(); record('Numërimi u rinis manualisht.'); return json(200, state(lastId)); }
  if (req.method === 'POST' && what === 'tables') {
    const z = zones.find((t) => t.id === Number(id)), now = Date.now();
    if (!z || !['serve', 'clean'].includes(action)) return json(404, { error: 'Nuk u gjet.' });
    if (action === 'serve' && tableStatus(z.state, now, live()) === 'occupied') { z.state.service = 'served'; record('shërbimi u konfirmua nga stafi', table(z.id)); }
    if (action === 'clean') { const s = confirmClean(z.state, now, live()); if (s !== z.state) { z.state = s; record('pastrimi u konfirmua nga stafi', table(z.id)); } }
    return json(200, state(lastId));
  }
  json(404, { error: 'not found' });
}).listen(PORT, '127.0.0.1', () => {
  console.log(`Blue Vision · shërbimi: http://127.0.0.1:${PORT} (vetëm ky kompjuter)`);
  record('Shërbimi nisi.'); tick();
});
