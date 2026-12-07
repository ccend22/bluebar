import { assign, proposeTables, rectangle } from '../state.js';
import { Tracker, StaffAttendance, appearance, normalise, unreflected, initialTable, tableObservation, tableStatus, confirmClean, available, reserve, demoBoxes, DEMO_ZONES, DEFAULT_GATE, FRESH_MS } from './logic.js';

const $ = (id) => document.getElementById(id);
const video = $('video'), still = $('still'), canvas = $('overlay'), ctx = canvas.getContext('2d');
const grab = document.createElement('canvas');
// Clothing colours per person, from the exact frame that was analysed; used only to give a
// returning person their number back, then forgotten when the session ends.
const looker = document.createElement('canvas'); looker.width = 32; looker.height = 64;
const lookCtx = looker.getContext('2d', { willReadFrequently: true });
function look(b) {
  const source = engine === 'mac' ? grab : video, W = source.width || source.videoWidth, H = source.height || source.videoHeight;
  lookCtx.drawImage(source, b.x * W, b.y * H, b.w * W, b.h * H, 0, 0, 32, 64);
  return appearance(lookCtx.getImageData(0, 0, 32, 64).data, 32, 64);
}
const THINGS = new Set(['cup', 'wine glass', 'bottle', 'bowl', 'fork', 'knife', 'spoon']);
const LABEL = { unknown: 'E panjohur', free: 'E lirë', occupied: 'E zënë', dirty: 'Për pastrim' };
const COLOR = { unknown: '#8d9196', free: '#5fd39b', occupied: '#7ab8ff', dirty: '#f2c46b' };
// One colour for people, another for objects, apart from the table colours above.
const PERSON = '#3fd8ff', OBJECT = '#ff6bd6';
const THING_NAME = { cup: 'filxhan', 'wine glass': 'gotë', bottle: 'shishe', bowl: 'tas', fork: 'pirun', knife: 'thikë', spoon: 'lugë',
  chair: 'karrige', 'dining table': 'tavolinë', dog: 'qen', cat: 'mace', 'cell phone': 'telefon', laptop: 'laptop', backpack: 'çantë shpine',
  handbag: 'çantë', tv: 'televizor', book: 'libër', 'potted plant': 'bimë', couch: 'divan', clock: 'orë', keyboard: 'tastierë', mouse: 'maus',
  remote: 'telekomandë', car: 'makinë', bicycle: 'biçikletë', umbrella: 'çadër', bench: 'stol', vase: 'vazo', scissors: 'gërshërë', bed: 'shtrat' };
let names = new Map(); // number → name, only for people who registered their face
let attendance = new StaffAttendance(), staffView = [];
const KEY = 'bluebar-vision-next-v1', MAX_TABLES = 16;
// IP cameras: `cam` is the one analysed; every camera keeps its own tables, mirrors and entrance line.
let cam = 0, cameraStates = [], tileTimer = null;
const key = () => (mode === 'ip' && cam ? `${KEY}-cam${cam + 1}` : KEY);
let config = loadConfig(), mode = 'none', engine = null, active = false, starting = false;
let zones = restoreZones(), mirrors = [...config.mirrors], gate = { ...config.gate }, tracks = [], detections = [], tracker = new Tracker();
let generation = 0, timer, detector = null, request = null, fileUrl = null;
let lastFrame = null, videoTime = -1, lastMs = 0, startedAt = 0, entries = 0, exits = 0;
let events = [], holds = [], drawing = false, drag = null, scanFrames = null, scanStarted = 0;
let queryParty = null, offerKey = '', failed = false;

function loadConfig() {
  try {
    const saved = JSON.parse(localStorage.getItem(key()));
    const valid = (z) => Number.isInteger(z.id) && z.id > 0 && Number.isInteger(z.seats) && z.seats > 0 && z.seats <= 20 && ['x', 'y', 'w', 'h'].every((k) => Number.isFinite(z[k])) && z.x >= 0 && z.y >= 0 && z.w >= 0.05 && z.h >= 0.05 && z.x + z.w <= 1.001 && z.y + z.h <= 1.001;
    const items = (saved?.zones || []).filter(valid).slice(0, MAX_TABLES);
    const unique = items.filter((z, i) => items.findIndex((a) => a.id === z.id) === i);
    const g = saved?.gate;
    const validGate = g && ['x', 'y'].includes(g.axis) && [g.position, g.start, g.end].every(Number.isFinite) && g.position >= 0.05 && g.position <= 0.95 && g.start >= 0 && g.end <= 1 && g.end > g.start && [-1, 1].includes(g.entrySide);
    const mirrors = (saved?.mirrors || []).filter((m) => ['x', 'y', 'w', 'h'].every((k) => Number.isFinite(m[k])) && m.w > 0 && m.h > 0).slice(0, 8);
    return { zones: unique, mirrors, gate: validGate ? { ...g, enabled: Boolean(g.enabled) } : { ...DEFAULT_GATE } };
  } catch { return { zones: [], mirrors: [], gate: { ...DEFAULT_GATE } }; }
}
function restoreZones() { return config.zones.map((z) => ({ ...z, state: initialTable() })); }
function save() {
  if (mode === 'demo') return;
  if (mode === 'service') { // the room's map lives with the service, which keeps watching after this page closes
    fetch('/service/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ zones: zones.map(({ state, ...z }) => z), mirrors, gate }) })
      .then((r) => { if (!r.ok) throw new Error(); }).catch(() => say('Shërbimi nuk e ruajti ndryshimin.', true));
    return;
  }
  config = { zones: zones.map(({ state, ...z }) => z), mirrors, gate: { ...gate } };
  try { localStorage.setItem(key(), JSON.stringify(config)); } catch { say('Konfigurimi vlen për këtë skedë; shfletuesi nuk lejoi ruajtjen.'); }
}
let sayTimer;
function say(message, error = false) {
  $('notice').textContent = message; $('notice').classList.toggle('error', error);
  clearTimeout(sayTimer); if (!error) sayTimer = setTimeout(() => { $('notice').textContent = ''; }, 6000); // tips step aside; errors stay
}
// The live log reads like a stream chat: newest at the bottom, each line signed by who it is
// about (#7, T3 or Sistemi). It follows new lines unless you scrolled up to read.
function log(message, { kind = 'system', who = null, color = null, tone = '', at = new Date() } = {}) {
  const list = $('events');
  events.unshift({ at: at.toISOString(), source: mode, kind, who, message }); events = events.slice(0, 500);
  const follow = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
  const li = document.createElement('li'), time = document.createElement('time'), name = document.createElement('span'), text = document.createElement('span');
  li.dataset.kind = kind; if (tone) li.className = tone;
  time.dateTime = at.toISOString(); time.textContent = at.toLocaleTimeString('sq-AL', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  name.className = `who ${who ? kind : 'system'}`; name.textContent = who ?? 'Sistemi'; if (color) name.style.color = color;
  text.className = 'what'; text.textContent = message;
  li.append(time, name, text);
  list.querySelector('.chat-empty')?.remove(); list.append(li);
  while (list.children.length > 300) list.firstElementChild.remove();
  if (follow) list.scrollTop = list.scrollHeight; else $('jump').hidden = false;
}
const person = (n) => ({ kind: 'person', who: names.get(n) ?? `#${n}`, color: PERSON });
const table = (id, tone = '') => ({ kind: 'table', who: `T${id}`, color: COLOR.occupied, tone });
function fresh() { return active && !failed && lastFrame !== null && Date.now() - lastFrame <= FRESH_MS; }
function controls() {
  for (const id of ['start', 'ip', 'service', 'upload', 'demo', 'demo-empty', 'start-empty']) $(id).disabled = starting;
  $('start').textContent = starting ? 'Po përgatitet…' : 'Hap kamerën';
  $('stop').disabled = !active && !starting;
  $('engine').disabled = active || starting; $('camera').disabled = active || starting;
  $('draw').disabled = !active || starting || !!scanFrames || zones.length >= MAX_TABLES;
  $('draw').textContent = drawing === 'table' ? 'Anulo vizatimin' : 'Vizato tavolinë';
  $('mirror').disabled = !active || starting || !!scanFrames || mirrors.length >= 8;
  $('mirror').textContent = drawing === 'mirror' ? 'Anulo pasqyrën' : 'Vizato pasqyrë';
  $('mirror-count').textContent = mirrors.length === 1 ? '1 pasqyrë e shënuar.' : mirrors.length ? `${mirrors.length} pasqyra të shënuara.` : 'Asnjë pasqyrë e shënuar.';
  $('mirror-clear').disabled = !mirrors.length;
  $('scan').disabled = !active || mode === 'demo' || mode === 'service' || !!scanFrames; // ponytail: with the service, tables are drawn by hand
  $('scan').textContent = scanFrames ? 'Po kërkoj…' : 'Gjej tavolinat';
  $('stage').classList.toggle('drawing', Boolean(drawing));
}
function syncGateForm() {
  $('gate-axis').value = gate.axis; $('gate-position').value = Math.round(gate.position * 100);
  $('gate-start').value = Math.round(gate.start * 100); $('gate-end').value = Math.round(gate.end * 100); $('gate-direction').value = gate.entrySide;
}
// Switching between IP cameras keeps the numbering: people seen on one camera count as gone and
// get their number back on another from their look, instead of every camera starting at #1.
function release(keep = false) {
  generation++; active = false; starting = false; failed = false;
  clearTimeout(timer); request?.abort(); request = null;
  detector?.close(); detector = null;
  video.srcObject?.getTracks().forEach((track) => track.stop());
  video.pause(); video.srcObject = null; video.removeAttribute('src'); video.load();
  if (fileUrl) URL.revokeObjectURL(fileUrl); fileUrl = null;
  if (still.src) URL.revokeObjectURL(still.src); still.removeAttribute('src'); still.hidden = true;
  drawing = false; drag = null; scanFrames = null; tracks = []; detections = [];
  if (keep) tracker.tracks.forEach((t) => { t.seen = -Infinity; });
  else { tracker.reset(); names = new Map(); attendance.reset(); }
  staffView = []; lastFrame = null; holds = []; queryParty = null; offerKey = ''; serviceAfter = 0; serviceFrame = null;
  $('placeholder').hidden = false; $('simulation-label').hidden = true;
  controls(); render(); draw(); tiles();
}
function stop(message = mode === 'service' ? 'Shikimi u ndal; shërbimi vazhdon në sfond.' : 'Analiza u ndal. Gjendja e tavolinave tani është e panjohur.') { release(); say(message); }

async function makeDetector() {
  const runtime = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';
  const { FilesetResolver, ObjectDetector } = await import(`${runtime}/vision_bundle.mjs`);
  const files = await FilesetResolver.forVisionTasks(`${runtime}/wasm`);
  const options = (delegate) => ({ baseOptions: { modelAssetPath: 'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite2/float16/1/efficientdet_lite2.tflite', delegate }, runningMode: 'VIDEO', scoreThreshold: 0.2, maxResults: 60 });
  try { return await ObjectDetector.createFromOptions(files, options('GPU')); }
  catch { return ObjectDetector.createFromOptions(files, options('CPU')); }
}
async function health() {
  try { const r = await fetch('/health', { signal: AbortSignal.timeout(1800) }); return r.ok && (await r.json()).model; }
  catch { return false; }
}
async function start(source, file = null) {
  const keep = source === 'ip' && mode === 'ip';
  release(keep); const token = generation; mode = source; starting = true; controls();
  config = loadConfig(); tiles();
  zones = source === 'demo' ? DEMO_ZONES.map((z) => ({ ...z, state: initialTable() })) : restoreZones();
  mirrors = source === 'demo' ? [] : [...config.mirrors]; // a mirror tried in the simulation never reaches the real room
  $('tables').dataset.key = 'reset';
  gate = source === 'demo' ? { ...DEFAULT_GATE, enabled: true } : { ...config.gate };
  if (!keep) { entries = exits = 0; events = []; $('events').replaceChildren(); }
  $('jump').hidden = true; syncGateForm();
  lastMs = 0; videoTime = -1; startedAt = Date.now(); render();
  try {
    if (source === 'service') {
      say('Po lidhem me shërbimin…'); engine = 'service';
      await fromService();
      if (token !== generation) return;
    } else if (source !== 'demo') {
      say('Po kontrolloj motorin e analizës…');
      const chosen = $('engine').value, mac = chosen !== 'lite' && await health();
      if (token !== generation) return;
      if (chosen === 'mac' && !mac) throw new Error('RF-DETR nuk përgjigjet. Nis serverin në Mac ose zgjidh analizën në shfletues.');
      if (source === 'ip' && !mac) throw new Error('Kamera IP lexohet nga RF-DETR në Mac: nise serverin dhe zgjidh analizën “Automatike” ose “Në Mac”.');
      engine = mac ? 'mac' : 'lite';
      if (engine === 'lite') {
        say('Po ngarkohet modeli në shfletues. Shkarkimi i parë kërkon internet.');
        const loaded = await makeDetector();
        if (token !== generation) { loaded.close(); return; }
        detector = loaded;
      }
      if (source === 'ip') {
        say('Po lidhem me kamerën IP…');
        const jpeg = await ipFrame();
        if (token !== generation) return;
        show(jpeg); canvas.width = grab.width; canvas.height = grab.height;
      } else if (source === 'camera') {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error('Kamera kërkon localhost ose HTTPS. Hape provën në Mac.');
        say('Lejo kamerën në shfletues për të filluar.');
        const deviceId = $('camera').value;
        const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { ...(deviceId ? { deviceId: { exact: deviceId } } : { facingMode: { ideal: 'environment' } }), width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 15 } } });
        if (token !== generation) { stream.getTracks().forEach((t) => t.stop()); return; }
        video.srcObject = stream;
        stream.getVideoTracks()[0].addEventListener('ended', () => { if (token === generation) stop('Kamera u shkëput. Rilidhe dhe shtyp “Hap kamerën”.'); });
        try {
          const devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
          if (token !== generation) return;
          const current = stream.getVideoTracks()[0].getSettings().deviceId;
          $('camera').replaceChildren(...devices.map((d, i) => new Option(d.label || `Kamera ${i + 1}`, d.deviceId, false, current === d.deviceId)));
        } catch { /* permissions may allow streaming but not enumeration */ }
      } else {
        fileUrl = URL.createObjectURL(file); video.src = fileUrl; video.loop = false;
      }
      if (source !== 'ip') {
        await video.play();
        if (token !== generation) return;
        canvas.width = video.videoWidth; canvas.height = video.videoHeight;
      }
    } else { engine = 'demo'; canvas.width = 960; canvas.height = 600; }
    $('stage').style.setProperty('--ratio', `${canvas.width} / ${canvas.height}`);
    active = true; starting = false; startedAt = Date.now();
    $('placeholder').hidden = true; $('simulation-label').hidden = source !== 'demo';
    say(source === 'demo' ? 'Simulim aktiv: personat kalojnë hyrjen; Tavolina 3 lirohet dhe kërkon pastrim. Provo veprimet në të djathtë.' : source === 'service' ? 'Po shikon shërbimin: analiza vazhdon edhe kur e mbyll këtë faqe. Tavolinat, pasqyrat dhe vija ruhen te shërbimi.' : 'Analiza nisi. Konfirmo zonat për këtë kënd kamere dhe vendos vijën te hyrja. Ndalo para se të ndryshosh kamerën.');
    if (source !== 'service') log(source === 'demo' ? 'Nisi simulimi. Të dhënat janë të krijuara për provë.' : `Nisi ${source === 'camera' ? 'kamera' : source === 'ip' ? `Kamera ${cam + 1}` : 'videoja'} me ${engine === 'mac' ? 'RF-DETR në Mac' : 'Lite2 në shfletues'}.`);
    controls(); tiles(); tick(token);
  } catch (error) {
    if (token !== generation) return;
    stop();
    const messages = { NotAllowedError: 'Kamera nuk u lejua. Lejo kamerën te cilësimet e faqes dhe provo përsëri.', NotFoundError: 'Nuk u gjet kamerë. Lidhe ose provo me video.', NotReadableError: 'Kamera mund të jetë në përdorim nga një aplikacion tjetër.', NotSupportedError: 'Ky format videoje nuk luhet. Provo MP4/H.264.' };
    say(messages[error.name] || `Prova nuk nisi. ${error.message}`, true);
  }
}
async function frameBoxes(token) {
  if (engine === 'demo') return demoBoxes(Date.now() - startedAt);
  if (engine === 'lite') {
    const result = detector.detectForVideo(video, performance.now());
    return result.detections.map((d) => ({ x: d.boundingBox.originX / video.videoWidth, y: d.boundingBox.originY / video.videoHeight, w: d.boundingBox.width / video.videoWidth, h: d.boundingBox.height / video.videoHeight, label: d.categories[0].categoryName, score: d.categories[0].score }));
  }
  let jpeg;
  if (mode === 'ip') jpeg = await ipFrame();
  else {
    const scale = Math.min(1, 960 / video.videoWidth), width = Math.round(video.videoWidth * scale), height = Math.round(video.videoHeight * scale);
    if (grab.width !== width || grab.height !== height) { grab.width = width; grab.height = height; }
    grab.getContext('2d').drawImage(video, 0, 0, width, height);
    jpeg = await new Promise((resolve) => grab.toBlob(resolve, 'image/jpeg', 0.8));
  }
  if (token !== generation) throw new Error('Analiza u anulua.');
  if (!jpeg) throw new Error('Nuk u krijua kuadri.');
  const controller = new AbortController(); request = controller;
  const timeout = setTimeout(() => controller.abort(), 4000);
  try {
    const res = await fetch('/detect', { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: jpeg, signal: controller.signal });
    if (!res.ok) throw new Error(`Analiza ktheu ${res.status}.`);
    const data = await res.json(); if (!Array.isArray(data.boxes)) throw new Error('Përgjigje e pavlefshme.');
    if (mode === 'ip' && token === generation) show(jpeg); // the picture changes together with its boxes
    return data.boxes;
  } finally { clearTimeout(timeout); if (request === controller) request = null; }
}
// IP camera: the Mac keeps the newest frame; it is fetched, drawn into `grab` (for clothing
// colours) and shown only once its boxes are back.
async function ipFrame() {
  const r = await fetch(`/ip/frame?cam=${cam}`, { cache: 'no-store', signal: AbortSignal.timeout(4000) });
  if (!r.ok) throw new Error(r.status === 503 ? (await r.json().catch(() => ({}))).error || 'Kamera IP nuk po jep pamje.' : `Kamera IP ktheu ${r.status}.`);
  const jpeg = await r.blob(), bitmap = await createImageBitmap(jpeg);
  grab.width = bitmap.width; grab.height = bitmap.height; grab.getContext('2d').drawImage(bitmap, 0, 0); bitmap.close();
  return jpeg;
}
// "Shërbimi": the background service (scripts/vision-service.mjs) does the analysis; this page shows
// what it sees, with its history, and sends back the room's map and the staff's confirmations.
let serviceAfter = 0, serviceFrame = null;
async function fromService() {
  const r = await fetch(`/service/state?after=${serviceAfter}`, { cache: 'no-store', signal: AbortSignal.timeout(4000) });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Shërbimi nuk po punon. Nise: node scripts/vision-service.mjs');
  const s = await r.json();
  if (s.live && s.frameAt !== serviceFrame) {
    const f = await fetch('/service/frame', { cache: 'no-store' });
    if (f.ok) {
      const jpeg = await f.blob(), bitmap = await createImageBitmap(jpeg);
      if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) { canvas.width = bitmap.width; canvas.height = bitmap.height; $('stage').style.setProperty('--ratio', `${bitmap.width} / ${bitmap.height}`); }
      bitmap.close(); show(jpeg); serviceFrame = s.frameAt;
    }
  }
  zones = s.zones; mirrors = s.mirrors; gate = s.gate; entries = s.entries; exits = s.exits; tracker.count = s.seen; lastMs = s.ms ?? 0;
  staffView = s.staff || []; $('service-camera').value = String(s.camera ?? 0);
  tracks = s.tracks; detections = s.detections; names = new Map(s.tracks.filter((t) => t.name).map((t) => [t.number, t.name]));
  $('wait').value = s.settings.wait;
  for (const e of s.events) log(e.message, { kind: e.kind, who: e.who, tone: e.tone, at: new Date(e.at), color: e.kind === 'person' ? PERSON : e.kind === 'table' ? COLOR.occupied : null });
  serviceAfter = s.events.at(-1)?.id ?? serviceAfter;
  failed = !s.live; lastFrame = s.live ? Date.now() : null;
  return s;
}
function show(jpeg) { const old = still.src; still.src = URL.createObjectURL(jpeg); still.hidden = false; if (old) URL.revokeObjectURL(old); }
async function tick(token) {
  if (!active || token !== generation) return;
  if (mode === 'service') {
    try { await fromService(); } catch { failed = true; lastFrame = null; say('Shërbimi nuk po përgjigjet. Do të provoj përsëri.', true); }
    if (token !== generation) return;
    render(); draw(); timer = setTimeout(() => tick(token), 500); return;
  }
  const began = performance.now(), now = Date.now();
  if (mode !== 'demo' && mode !== 'ip' && (video.readyState < 2 || video.paused || video.currentTime === videoTime)) {
    timer = setTimeout(() => tick(token), 200); return;
  }
  videoTime = video.currentTime;
  try {
    const boxes = await frameBoxes(token);
    if (token !== generation) return;
    if (failed) { log('Analiza u rikthye. Po rikonfirmoj gjendjen.'); say('Analiza u rikthye.'); }
    failed = false; lastMs = performance.now() - began; lastFrame = now;
    const all = unreflected(normalise(boxes, 0.2), mirrors);
    detections = all.filter((b) => b.score >= Number($('sensitivity').value));
    const persons = detections.filter((b) => b.label === 'person');
    if (engine !== 'demo') for (const b of persons) b.look = look(b);
    const result = tracker.update(persons, now, gate);
    tracks = result.visible;
    for (const n of result.appeared) log('u shfaq në pamje', person(n));
    for (const n of result.returned) log(names.has(n) ? 'u rikthye' : 'u rikthye · njohur nga veshja', person(n));
    for (const { from, to, name } of result.relinked) { names.delete(from); attendance.relink(from, to); log(`identiteti u korrigjua: #${from} → #${to}`, { kind: 'person', who: name }); }
    for (const { number, name } of result.named) {
      names.set(number, name); log(`u njoh nga fytyra · #${number}`, person(number));
      for (const e of attendance.name(number, name, now)) log(e.direction === 'entry' ? 'staf · hyri në punë ↘' : 'staf · doli nga puna ↗', { kind: 'person', who: name });
    }
    for (const event of result.events) {
      if (event.direction === 'entry') entries++; else exits++;
      log(event.direction === 'entry' ? 'hyri në lokal ↘' : 'doli nga lokali ↗', person(event.number));
      const e = attendance.cross(event);
      if (e) log(e.direction === 'entry' ? 'staf · hyri në punë ↘' : 'staf · doli nga puna ↗', { kind: 'person', who: e.name });
    }
    for (const n of result.lost) log('doli nga pamja', { ...person(n), tone: 'muted' });
    const people = assign(zones, tracks.map((t) => t.box)), things = assign(zones, detections.filter((b) => THINGS.has(b.label)));
    zones.forEach((z, i) => {
      const before = z.state.status;
      z.state = tableObservation(z.state, people[i], things[i], now);
      if (before !== z.state.status) { z.state.alerted = false; if (z.state.status !== 'unknown') log(LABEL[z.state.status].toLowerCase(), table(z.id, z.state.status === 'dirty' ? 'alert' : '')); }
      if (!z.state.alerted && needsAttention(z, now, true)) { z.state.alerted = true; log(`pa shërbim prej ${Number($('wait').value) >= 60 ? `${Number($('wait').value) / 60} min` : `${$('wait').value} s`}`, table(z.id, 'alert')); }
    });
    if (scanFrames) {
      scanFrames.push(all.filter((b) => ['dining table', 'chair'].includes(b.label)));
      if (scanFrames.length >= 8 && now - scanStarted >= 2000) {
        const found = proposeTables(scanFrames, MAX_TABLES); scanFrames = null;
        if (found.length) {
          zones = found.map((z, i) => ({ ...z, id: i + 1, seats: 4, state: initialTable() })); holds = []; save();
          $('tables').dataset.key = 'reset';
          say(`U propozuan ${zones.length} tavolina. Kontrollo kufijtë dhe numrin e vendeve; kapaciteti fillestar është 4.`); log(`Skanimi propozoi ${zones.length} tavolina.`);
        } else say('Nuk gjeta tavolina të qëndrueshme. Vizatoji mbi pamje ose shtoji me koordinata.');
        controls();
      }
    }
    render(); draw();
  } catch {
    if (token !== generation) return;
    if (!failed) log('Analiza u ndërpre. Tavolinat nuk ofrohen për rezervim.', { tone: 'error' });
    failed = true; lastFrame = null; tracker.tracks = []; // keep the numbering: #N stays #N
    zones.forEach((z) => { z.state.last = null; });
    if (scanFrames) { scanFrames = null; controls(); }
    say('Nuk po marr analizë. Kontrollo motorin ose lidhjen; do të provoj përsëri.', true); render(); draw();
  }
  if (active && token === generation) timer = setTimeout(() => tick(token), failed ? 1000 : Math.max(30, Number($('rate').value) - (performance.now() - began)));
}

function render() {
  const now = Date.now(), live = fresh();
  const connection = $('connection');
  connection.textContent = starting ? 'Po ngarkohet' : !active ? 'Pa burim' : !live ? 'Pa të dhëna të freskëta' : mode === 'demo' ? 'Simulim' : mode === 'file' ? 'Video lokale' : mode === 'ip' ? 'Kamera IP' : mode === 'service' ? 'Shërbimi' : 'Kamera aktive';
  connection.className = `pill ${live ? mode === 'demo' ? 'demo' : 'live' : 'unknown'}`; document.body.classList.toggle('is-live', live);
  $('latency').textContent = live ? `${Math.round(lastMs)} ms / kuadër · ${engine === 'demo' ? 'Të dhëna të simuluara' : engine === 'service' ? 'Shërbimi në sfond' : engine === 'mac' ? 'RF-DETR në Mac' : 'Lite2 në pajisje'}` : active ? 'Disponueshmëria është bllokuar' : 'Analiza nuk ka nisur';
  $('visible-count').textContent = live ? tracks.length : '—';
  $('seen-count').textContent = live || tracker.count ? tracker.count : '—';
  $('seated-count').textContent = live ? zones.reduce((n, z) => n + z.state.people, 0) : '—';
  $('in-count').textContent = gate.enabled ? entries : '—'; $('out-count').textContent = gate.enabled ? exits : '—';
  const staff = mode === 'service' ? staffView : attendance.snapshot();
  $('staff-count').textContent = gate.enabled ? staff.filter((p) => p.present).length : '—';
  renderStaff(staff);
  const free = available(zones, holds, 1, now, live).length;
  $('free-count').textContent = live ? free : '—'; $('total-count').textContent = zones.length ? `/${zones.length}` : '';
  const attention = zones.filter((z) => tableStatus(z.state, now, live) === 'dirty' || needsAttention(z, now, live)).length;
  $('attention-count').hidden = !live || !attention; $('attention-count').textContent = attention;
  $('table-caption').textContent = `${zones.length} ${zones.length === 1 ? 'tavolinë' : 'tavolina'}`;
  renderTables(now, live); renderReservations(now, live);
}
function renderStaff(staff) {
  const holder = $('staff-list'), key = JSON.stringify(staff);
  if (holder.dataset.key === key) return;
  holder.dataset.key = key; holder.replaceChildren();
  if (!staff.length) { holder.textContent = 'Ende pa hyrje ose dalje të stafit të njohur.'; return; }
  for (const p of staff) {
    const row = document.createElement('article'), title = document.createElement('strong'), state = document.createElement('span'), detail = document.createElement('small');
    row.className = 'staff-row'; title.textContent = `${p.name} · #${p.number}`;
    state.textContent = p.present ? 'Brenda' : 'Jashtë'; state.className = p.present ? 'inside' : 'outside';
    const last = p.present ? p.lastIn : p.lastOut;
    detail.textContent = `${p.entries} hyrje · ${p.exits} dalje${last ? ` · e fundit ${new Date(last).toLocaleTimeString('sq-AL', { hour: '2-digit', minute: '2-digit' })}` : ''}`;
    row.append(title, state, detail); holder.append(row);
  }
}
function needsAttention(z, now, live) { return tableStatus(z.state, now, live) === 'occupied' && z.state.service === 'waiting' && now - z.state.since >= Number($('wait').value) * 1000; }
function renderTables(now, live) {
  const container = $('tables');
  const key = zones.map((z) => z.id).join(',');
  if (container.dataset.key !== key) {
    container.dataset.key = key; container.replaceChildren();
    if (!zones.length) container.innerHTML = '<div class="empty"><h3>Vendos hartën e sallës.</h3><p>Vizato tavolinat mbi pamje, ose shtoji me koordinata te konfigurimi.</p></div>';
    for (const z of zones) {
      const row = document.createElement('article'); row.className = 'table-item'; row.dataset.id = z.id;
      row.innerHTML = `<div class="table-top"><span class="table-name">Tavolina ${z.id}</span><span class="badge"></span></div><div class="table-data"><span class="people"></span><label class="seat-input">Vende <input type="number" min="1" max="20" value="${z.seats}" aria-label="Vendet e Tavolinës ${z.id}"></label></div><p class="table-message"></p><div class="table-actions"><button data-action="serve">U shërbye</button><button data-action="clean">U pastrua</button><button data-action="remove" class="remove" aria-label="Hiq Tavolinën ${z.id}">Hiq</button></div>`;
      row.querySelector('input').onchange = (e) => {
        const seats = Number(e.target.value);
        if (!Number.isInteger(seats) || seats < 1 || seats > 20) { e.target.value = z.seats; return; }
        zones.find((a) => a.id === z.id).seats = seats; holds = holds.filter((h) => h.tableId !== z.id); save(); render(); // `z` may be an older copy
      };
      row.onclick = (e) => {
        const action = e.target.closest('button')?.dataset.action;
        if (!action) return;
        if (mode === 'service' && action !== 'remove') { // confirmations go to the service; the next look shows them
          fetch(`/service/tables/${z.id}/${action}`, { method: 'POST' }).then((r) => { if (!r.ok) throw new Error(); }).catch(() => say('Shërbimi nuk e mori konfirmimin.', true));
          return;
        }
        if (action === 'serve' && tableStatus(z.state, Date.now(), fresh()) === 'occupied') { z.state.service = 'served'; log('shërbimi u konfirmua nga stafi', table(z.id)); }
        if (action === 'clean') {
          const state = confirmClean(z.state, Date.now(), fresh());
          if (state !== z.state) { z.state = state; log('pastrimi u konfirmua nga stafi', table(z.id)); }
        }
        if (action === 'remove') { zones = zones.filter((a) => a.id !== z.id); holds = holds.filter((h) => h.tableId !== z.id); save(); controls(); }
        render(); draw();
      };
      container.append(row);
    }
  }
  zones.forEach((z, i) => {
    const row = container.children[i], status = tableStatus(z.state, now, live), hold = holds.find((h) => h.tableId === z.id && h.until > now);
    const badge = row.querySelector('.badge'); badge.textContent = hold ? 'Bllokim prove' : LABEL[status]; badge.className = `badge ${hold ? 'demo' : status}`;
    row.querySelector('.people').textContent = live ? `${z.state.people} persona · ${z.state.things} sende` : 'Persona: —';
    const message = row.querySelector('.table-message'), attention = needsAttention(z, now, live);
    message.className = `table-message${attention ? ' attention' : ''}`;
    message.textContent = status === 'unknown' ? 'Duhet pamje e freskët dhe konfirmim i pranisë.' : status === 'dirty' ? 'Kontrollo dhe konfirmo pastrimin.' : status === 'occupied' ? z.state.service === 'served' ? 'Shërbimi u konfirmua nga ti.' : attention ? 'Kontrollo tavolinën: shërbimi nuk është konfirmuar.' : `Në tavolinë prej ${Math.floor((now - z.state.since) / 1000)} s · pa konfirmim shërbimi` : z.state.people ? 'Prani e re · po verifikohet.' : 'Pa persona; mund të provohet bllokimi.';
    row.querySelector('[data-action=serve]').disabled = status !== 'occupied' || z.state.service === 'served';
    row.querySelector('[data-action=clean]').disabled = status !== 'dirty' || z.state.people > 0;
  });
}
function renderReservations(now, live) {
  holds = holds.filter((h) => h.until > now);
  const options = queryParty === null ? [] : available(zones, holds, queryParty, now, live);
  const key = `${queryParty}:${live}:${options.map((z) => `${z.id}-${z.seats}`).join(',')}`;
  if (key !== offerKey) {
    offerKey = key; const result = $('availability-result'); result.replaceChildren();
    result.textContent = queryParty === null ? 'Tavolinat e panjohura, të zëna ose për pastrim nuk ofrohen.' : !live ? 'Nuk mund të ofroj tavolinë pa të dhëna të freskëta. Nis ose rikthe analizën.' : !options.length ? `Nuk ka tavolinë të përshtatshme për ${queryParty} persona tani.` : `${options.length} tavolina të përshtatshme për ${queryParty} persona tani:`;
    for (const z of options) {
      const offer = document.createElement('div'); offer.className = 'offer';
      const text = document.createElement('span'); text.textContent = `Tavolina ${z.id} · ${z.seats} vende`;
      const button = document.createElement('button'); button.textContent = 'Blloko për provë';
      button.onclick = () => {
        const hold = reserve(zones, holds, z.id, queryParty, Date.now(), fresh());
        if (!hold) { say('Gjendja ndryshoi. Kontrollo përsëri disponueshmërinë.', true); render(); return; }
        holds.push(hold); log(`bllokim prove për ${queryParty} persona, 2 min (jo rezervim real)`, table(z.id)); render();
      };
      offer.append(text, button); result.append(offer);
    }
  }
  const holder = $('holds'), ids = holds.map((h) => h.tableId).join(',');
  if (holder.dataset.ids !== ids) {
    holder.dataset.ids = ids; holder.replaceChildren();
    for (const hold of holds) {
      const row = document.createElement('div'); row.className = 'hold'; const text = document.createElement('span'), cancel = document.createElement('button');
      cancel.textContent = 'Anulo'; cancel.setAttribute('aria-label', `Anulo bllokimin e Tavolinës ${hold.tableId}`);
      cancel.onclick = () => { holds = holds.filter((h) => h !== hold); log('bllokimi i provës u anulua', table(hold.tableId)); render(); };
      row.append(text, cancel); holder.append(row);
    }
  }
  holds.forEach((h, i) => { holder.children[i].querySelector('span').textContent = `Tavolina ${h.tableId} · ${h.party} persona · ${Math.ceil((h.until - now) / 1000)} s të mbetura`; });
}

function draw() {
  const W = canvas.width, H = canvas.height, live = fresh(); ctx.clearRect(0, 0, W, H);
  if (mode === 'demo' && active) {
    ctx.fillStyle = '#101113'; ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = '#2f3237'; ctx.lineWidth = 2; ctx.strokeRect(W * 0.06, H * 0.08, W * 0.76, H * 0.86);
    ctx.fillStyle = '#1f2226';
    for (const z of DEMO_ZONES) {
      ctx.fillRect((z.x + 0.045) * W, (z.y + 0.08) * H, (z.w - 0.09) * W, (z.h - 0.16) * H);
      for (const dx of [0.055, 0.16]) for (const dy of [0.025, 0.24]) ctx.fillRect((z.x + dx) * W, (z.y + dy) * H, W * 0.035, H * 0.035);
    }
    ctx.fillStyle = '#a9a49b'; ctx.font = `${Math.max(12, W / 70)}px -apple-system,sans-serif`; ctx.fillText('HYRJA', W * 0.85, H * 0.93);
  }
  const font = Math.max(13, Math.round(W / 65)); ctx.font = `600 ${font}px -apple-system,sans-serif`;
  const tag = (text, x, y, color) => {
    const width = ctx.measureText(text).width + 14, left = Math.max(0, Math.min(x, W - width)), top = Math.max(0, y);
    ctx.fillStyle = '#0b0c0de6'; ctx.fillRect(left, top, width, font * 1.7);
    ctx.fillStyle = color; ctx.fillText(text, left + 7, top + font * 1.2);
  };
  for (const m of mirrors) {
    ctx.strokeStyle = '#a9a49b'; ctx.lineWidth = 2; ctx.setLineDash([4, 6]); ctx.strokeRect(m.x * W, m.y * H, m.w * W, m.h * H); ctx.setLineDash([]);
    tag('Pasqyrë · nuk numërohet', m.x * W, m.y * H, '#a9a49b');
  }
  for (const z of zones) {
    const color = COLOR[tableStatus(z.state, Date.now(), live)]; ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.setLineDash([]);
    ctx.fillStyle = `${color}12`; ctx.fillRect(z.x * W, z.y * H, z.w * W, z.h * H); ctx.strokeRect(z.x * W, z.y * H, z.w * W, z.h * H);
    tag(`T${z.id} · ${live ? z.state.people : '—'} persona`, z.x * W, z.y * H, color);
  }
  if ($('boxes').checked && live) {
    for (const t of tracks) {
      const b = t.box; ctx.strokeStyle = PERSON; ctx.lineWidth = 2; ctx.strokeRect(b.x * W, b.y * H, b.w * W, b.h * H);
      tag(names.has(t.number) ? `${names.get(t.number)} · #${t.number}` : `#${t.number}`, b.x * W, (b.y + b.h) * H, PERSON);
    }
    ctx.font = `600 ${Math.round(font * 0.8)}px -apple-system,sans-serif`;
    for (const b of detections.filter((b) => b.label !== 'person')) {
      ctx.strokeStyle = OBJECT; ctx.lineWidth = 2; ctx.strokeRect(b.x * W, b.y * H, b.w * W, b.h * H);
      ctx.fillStyle = OBJECT; ctx.fillText(THING_NAME[b.label] ?? b.label, b.x * W + 3, b.y * H - 4);
    }
  }
  if (gate.enabled) {
    const vertical = gate.axis === 'x'; ctx.strokeStyle = '#ff7a45'; ctx.lineWidth = 3; ctx.setLineDash([8, 6]); ctx.beginPath();
    ctx.moveTo((vertical ? gate.position : gate.start) * W, (vertical ? gate.start : gate.position) * H);
    ctx.lineTo((vertical ? gate.position : gate.end) * W, (vertical ? gate.end : gate.position) * H); ctx.stroke(); ctx.setLineDash([]);
    const x = (vertical ? gate.position : (gate.start + gate.end) / 2) * W, y = (vertical ? (gate.start + gate.end) / 2 : gate.position) * H;
    const dx = vertical ? gate.entrySide * W * 0.045 : 0, dy = vertical ? 0 : gate.entrySide * H * 0.06;
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + dx, y + dy); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(x + dx, y + dy); ctx.lineTo(x + dx * 0.6 + dy * 0.2, y + dy * 0.6 - dx * 0.2); ctx.moveTo(x + dx, y + dy); ctx.lineTo(x + dx * 0.6 - dy * 0.2, y + dy * 0.6 + dx * 0.2); ctx.stroke();
  }
  if (drag?.to) {
    const r = rectangle(drag.from, drag.to); ctx.strokeStyle = '#ffffff'; ctx.setLineDash([7, 5]); ctx.strokeRect(r.x * W, r.y * H, r.w * W, r.h * H); ctx.setLineDash([]);
  }
}
function addZone(rect, seats = 4) {
  if (zones.length >= MAX_TABLES) { say('Maksimumi i kësaj prove është 16 tavolina.', true); return; }
  const id = Math.max(0, ...zones.map((z) => z.id)) + 1;
  zones.push({ ...rect, id, seats, state: initialTable() }); save(); controls(); render(); draw(); say(`Tavolina ${id} u shtua. Kontrollo kufijtë dhe kapacitetin.`);
}
const point = (e) => { const r = canvas.getBoundingClientRect(); return { x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), y: Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)) }; };
canvas.onpointerdown = (e) => { if (!drawing) return; canvas.setPointerCapture(e.pointerId); drag = { from: point(e), to: point(e) }; };
canvas.onpointermove = (e) => { if (drag) { drag.to = point(e); draw(); } };
canvas.onpointerup = (e) => {
  if (!drag) return; const rect = rectangle(drag.from, point(e)); drag = null;
  if (rect.w < 0.05 || rect.h < 0.05) { say(drawing === 'mirror' ? 'Zona është shumë e vogël.' : 'Zona është shumë e vogël. Përfshi edhe karriget.', true); draw(); return; }
  const kind = drawing; drawing = false;
  if (kind === 'table') return addZone(rect);
  mirrors.push(rect); save(); controls(); draw(); log('U shënua një pasqyrë: reflektimet brenda saj nuk numërohen.');
  say('Pasqyra u shtua. Kush shihet tërësisht brenda saj nuk numërohet.');
};
canvas.onpointercancel = () => { drag = null; draw(); };
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && drawing) { drag = null; drawing = false; controls(); draw(); } });
$('mirror').onclick = () => { drawing = drawing === 'mirror' ? false : 'mirror'; drag = null; controls(); say(drawing ? 'Tërhiq mbi pasqyrën ose xhamin, nga një cep te tjetri. Escape anulon.' : 'Vizatimi u anulua.'); };
$('mirror-clear').onclick = () => { mirrors = []; save(); controls(); draw(); say('Pasqyrat u hoqën.'); };
$('draw').onclick = () => { drawing = drawing === 'table' ? false : 'table'; drag = null; controls(); say(drawing ? 'Tërhiq mbi pamje nga një cep te tjetri. Përfshi karriget. Escape anulon; mund të përdorësh edhe koordinatat.' : 'Vizatimi u anulua.'); };
$('zone-form').onsubmit = (e) => {
  e.preventDefault(); const data = new FormData(e.target), rect = Object.fromEntries(['x', 'y', 'w', 'h'].map((k) => [k, Number(data.get(k)) / 100]));
  if (rect.x + rect.w > 1 || rect.y + rect.h > 1) { say('Zona del jashtë pamjes. Zvogëlo gjerësinë ose lartësinë.', true); return; }
  addZone(rect, Number(data.get('seats')));
};
$('gate-form').onsubmit = (e) => {
  e.preventDefault(); const start = Number($('gate-start').value) / 100, end = Number($('gate-end').value) / 100;
  if (start >= end) { say('Fundi i vijës duhet të jetë pas fillimit.', true); return; }
  gate = { enabled: true, axis: $('gate-axis').value, position: Number($('gate-position').value) / 100, start, end, entrySide: Number($('gate-direction').value) };
  tracker.reset(); names.clear(); attendance.reset(); entries = exits = 0; save(); render(); draw(); if (mode !== 'service') log('Vija e hyrjes u ndryshua; numërimi rinisi nga zero.'); say('Vija u aktivizua. Shigjeta tregon drejtimin e hyrjes.');
};
$('gate-disable').onclick = () => { gate.enabled = false; tracker.reset(); names.clear(); attendance.reset(); save(); render(); draw(); };
$('reset-counts').onclick = () => {
  if (mode === 'service') { fetch('/service/reset', { method: 'POST' }).catch(() => say('Shërbimi nuk po përgjigjet.', true)); return; } entries = exits = 0; tracker.reset(); names.clear(); attendance.reset(); log('Numërimi i hyrje-daljeve u rinis manualisht.'); render(); };
$('service-camera').onchange = async () => {
  const camera = Number($('service-camera').value);
  const res = await fetch('/service/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ camera }) }).catch(() => null);
  if (!res?.ok) { say('Shërbimi në sfond nuk po punon. Nise para se të zgjedhësh kamerën.', true); return; }
  say(`Shërbimi tani analizon Kamerën ${camera + 1}. Numërimi nisi nga zero; vendos vijën mbi hyrjen e saj.`);
};
$('scan').onclick = () => {
  if (!active || mode === 'demo' || scanFrames) return;
  if (zones.length && !confirm('Të zëvendësohen zonat dhe të hiqen bllokimet e provës?')) return;
  drawing = false; drag = null; scanFrames = []; scanStarted = Date.now(); controls(); say('Mbaje kamerën pa lëvizur. Po mbledh disa pamje për tavolinat.');
};
$('start').onclick = $('start-empty').onclick = () => start('camera'); $('ip').onclick = () => start('ip'); $('service').onclick = () => start('service');
async function ipState() {
  const h = await fetch('/health').then((r) => r.json(), () => null);
  cameraStates = h?.cameras ?? [];
  const text = { live: 'po jep pamje', connecting: 'po lidhet…', none: 'bosh' };
  $('ip-state').textContent = !h ? 'RF-DETR në Mac nuk po punon.' : !cameraStates.length ? 'Asnjë kamerë IP e ruajtur.' : cameraStates.map((c, i) => `Kamera ${i + 1}: ${text[c]}`).join(' · ');
  $('ip-forget').disabled = (cameraStates[Number($('ip-slot').value)] ?? 'none') === 'none';
  tiles();
  return cameraStates[Number($('ip-slot').value)] ?? 'none';
}
async function saveCamera(url) {
  const slot = Number($('ip-slot').value);
  const res = await fetch(`/ip/camera?cam=${slot}`, { method: 'POST', body: url }).catch(() => null);
  if (!res?.ok) { say((await res?.json().catch(() => null))?.error || 'Kamera nuk u ruajt.', true); return; }
  $('ip-url').value = ''; // the password is not kept on the page
  for (let i = 0; i < 15 && await ipState() === 'connecting'; i++) await new Promise((done) => setTimeout(done, 2000));
}
// Every IP camera live in a strip above the picture; the one clicked gets the full analysis.
function tiles() {
  const live = mode === 'ip' && cameraStates.length > 1; // stays after a failed camera, so another can be picked
  $('cams').hidden = !live; clearInterval(tileTimer); tileTimer = null;
  if (!live) { $('cams').replaceChildren(); return; }
  $('cams').replaceChildren(...cameraStates.map((_, i) => {
    const b = document.createElement('button'); b.type = 'button'; b.dataset.cam = i; b.setAttribute('aria-pressed', i === cam);
    b.append(Object.assign(document.createElement('img'), { alt: '' }), Object.assign(document.createElement('span'), { textContent: `Kamera ${i + 1}` }));
    b.onclick = () => { if (i !== cam) { cam = i; start('ip'); } };
    return b;
  }));
  const refresh = () => $('cams').querySelectorAll('button').forEach(async (b) => {
    const r = await fetch(`/ip/frame?cam=${b.dataset.cam}`, { cache: 'no-store' }).catch(() => null);
    b.querySelector('span').textContent = `Kamera ${Number(b.dataset.cam) + 1}${r?.ok ? '' : ' · pa pamje'}`;
    if (!r?.ok) return;
    const img = b.querySelector('img'), old = img.src; img.src = URL.createObjectURL(await r.blob()); if (old) URL.revokeObjectURL(old);
  });
  refresh(); tileTimer = setInterval(refresh, 1000);
}
$('ip-slot').onchange = ipState;
$('ip-form').onsubmit = (e) => { e.preventDefault(); if ($('ip-url').value.trim()) saveCamera($('ip-url').value.trim()); };
$('ip-forget').onclick = () => saveCamera(''); $('demo').onclick = $('demo-empty').onclick = () => start('demo');
$('upload').onclick = () => $('file').click(); $('file').onchange = (e) => { const file = e.target.files[0]; e.target.value = ''; if (file) start('file', file); };
$('stop').onclick = () => stop(); $('boxes').onchange = draw;
$('availability-form').onsubmit = (e) => { e.preventDefault(); queryParty = Number($('party').value); offerKey = ''; render(); };
$('export').onclick = () => {
  const blob = new Blob([JSON.stringify({ prototype: 'BlueBar Vision 02', source: mode, realReservations: false, exportedAt: new Date().toISOString(), entries, exits, staff: mode === 'service' ? staffView : attendance.snapshot(), gate, events }, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob), a = document.createElement('a'); a.href = url; a.download = `bluebar-vision-${mode}-${Date.now()}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
};
video.addEventListener('ended', () => { if (mode === 'file' && active) stop('Videoja mbaroi. Numërimi mbeti në këtë sesion; hap videon përsëri për një provë të re.'); });
document.addEventListener('visibilitychange', () => { if (document.hidden && (active || starting)) stop(mode === 'service' ? 'Shikimi u ndal kur u largove nga skeda; shërbimi vazhdon në sfond.' : 'Analiza u ndal kur u largove nga skeda. Nise përsëri për matje të freskëta.'); });
window.addEventListener('pagehide', release);
setInterval(() => { render(); if (active && !fresh()) draw(); if (scanFrames && Date.now() - scanStarted > 15000) { scanFrames = null; controls(); say('Skanimi nuk mori mjaftueshëm pamje. Provo përsëri.', true); } }, 500);

const tabs = [...document.querySelectorAll('[role=tab]')];
function pick(tab) {
  for (const t of tabs) { const on = t === tab; t.setAttribute('aria-selected', on); t.tabIndex = on ? 0 : -1; $(t.getAttribute('aria-controls')).hidden = !on; }
  if (tab.id === 'tab-live') { $('events').scrollTop = $('events').scrollHeight; $('jump').hidden = true; }
}
tabs.forEach((t, i) => {
  t.onclick = () => pick(t);
  t.onkeydown = (e) => { const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (step) { const next = tabs[(i + step + tabs.length) % tabs.length]; pick(next); next.focus(); } };
});
for (const b of document.querySelectorAll('[data-filter]')) b.onclick = () => {
  $('events').dataset.filter = b.dataset.filter;
  for (const o of document.querySelectorAll('[data-filter]')) o.setAttribute('aria-pressed', o === b);
  $('events').scrollTop = $('events').scrollHeight;
};
$('events').onscroll = () => { const list = $('events'); if (list.scrollHeight - list.scrollTop - list.clientHeight < 40) $('jump').hidden = true; };
$('jump').onclick = () => { $('events').scrollTop = $('events').scrollHeight; $('jump').hidden = true; };
$('chat-toggle').onclick = () => { const shown = $('console').classList.toggle('no-side') === false; $('chat-toggle').setAttribute('aria-pressed', shown); };
// Full screen keeps the live log beside the picture; without the Fullscreen API (iPhone) the page still fills the window.
function full(on) {
  document.body.classList.toggle('full', on); $('fullscreen').setAttribute('aria-pressed', on);
  $('fullscreen').lastChild.textContent = on ? 'Dil' : 'Ekran i plotë';
}
$('fullscreen').onclick = async () => {
  const on = !document.body.classList.contains('full'); full(on);
  try { if (on) await document.documentElement.requestFullscreen?.(); else if (document.fullscreenElement) await document.exitFullscreen(); } catch { /* the class alone still fills the window */ }
};
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) full(false); });
// Registered faces: only people who stand in front of the camera themselves and agree.
function showFaces(list) {
  const holder = $('faces'); holder.replaceChildren();
  if (!list) { holder.textContent = 'Kërkon RF-DETR në Mac.'; return; }
  if (!Object.keys(list).length) holder.textContent = 'Asnjë fytyrë e regjistruar.';
  for (const [name, shots] of Object.entries(list)) {
    const row = document.createElement('div'), text = document.createElement('span'), del = document.createElement('button');
    row.className = 'hold'; text.textContent = `${name} · ${shots} pamje`; del.textContent = 'Fshi'; del.setAttribute('aria-label', `Fshi fytyrën e ${name}`);
    del.onclick = async () => {
      const res = await fetch(`/faces?name=${encodeURIComponent(name)}`, { method: 'DELETE' }).catch(() => null);
      if (res?.ok) { showFaces((await res.json()).names); log(`Fytyra e ${name} u fshi nga ky Mac.`); } else say('Fshirja nuk u krye.', true);
    };
    row.append(text, del); holder.append(row);
  }
}
async function loadFaces() { try { const r = await fetch('/faces'); showFaces(r.ok ? (await r.json()).names : null); } catch { showFaces(null); } }
$('face-form').onsubmit = async (e) => {
  e.preventDefault(); const name = $('face-name').value.trim();
  if (!active || mode !== 'camera' || engine !== 'mac') { say('Hap kamerën me RF-DETR në Mac, pastaj qëndro vetëm para kamerës.', true); return; }
  const shot = document.createElement('canvas'); shot.width = video.videoWidth; shot.height = video.videoHeight;
  let saved = 0, problem = ''; $('face-submit').disabled = true;
  for (let i = 1; i <= 6; i++) {
    say(`Po regjistroj ${name}… ${i}/6 · kthe pak kokën majtas e djathtas`);
    shot.getContext('2d').drawImage(video, 0, 0);
    const jpeg = await new Promise((done) => shot.toBlob(done, 'image/jpeg', 0.9));
    const res = await fetch(`/faces?name=${encodeURIComponent(name)}`, { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: jpeg }).catch(() => null);
    const data = await res?.json().catch(() => ({})) ?? {};
    if (res?.ok) { saved++; showFaces(data.names); } else problem = data.error || 'RF-DETR nuk përgjigjet.';
    await new Promise((done) => setTimeout(done, 500));
  }
  $('face-submit').disabled = false;
  if (saved) { say(`${name} u regjistrua me ${saved} pamje. Tani do të shfaqet me emër.`); log(`Fytyra e ${name} u regjistrua në këtë Mac (${saved} pamje).`); }
  else say(`Regjistrimi dështoi: ${problem}`, true);
};
loadFaces(); ipState();
syncGateForm(); controls(); render(); draw();
