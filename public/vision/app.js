import { initialState, observe, serve, clean, rectangle, assign, proposeTables } from './state.js';

const $ = (id) => document.getElementById(id);
const video = $('video'), canvas = $('overlay'), ctx = canvas.getContext('2d');
const LABELS = { free: 'E lirë', occupied: 'E zënë', attention: 'Kërkon kamarier', served: 'U kujdesa', dirty: 'Për t’u pastruar' };
const COLORS = { free: '#2fbf7f', occupied: '#f2b84b', attention: '#ef5350', served: '#2fbf7f', dirty: '#8e6cf0' };
// What's left on a table after the guests go: everything but a person.
const THINGS = { cup: 'gotë', 'wine glass': 'gotë vere', bottle: 'shishe', bowl: 'tas', fork: 'pirun', knife: 'thikë', spoon: 'lugë' };
const MODEL = 'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite2/float16/1/efficientdet_lite2.tflite';
const RUNTIME = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';
const MAX_TABLES = 6, EVERY_MS = 200;
const KEY = 'bluebar-vision-zones';
// The stronger engine: RF-DETR on the Mac (scripts/vision-rfdetr.py), reached through the
// server that serves this page, so it works from the Mac and from a phone on the trial link.
const MAC = '';
const grab = document.createElement('canvas');

let zones = load(), people = [], things = [];
let detector = null, scanner = null, scanning = false, delegate = 'GPU', active = false, drawing = false, drag = null, timer, generation = 0;
let audio, wakeLock, fileUrl = null, lastMs = 0, engine = 'lite', source = null;

function load() {
  try {
    return (JSON.parse(localStorage.getItem(KEY)) || []).slice(0, MAX_TABLES).map((z) => ({ ...z, state: initialState() }));
  } catch { return []; }
}
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(zones.map(({ x, y, w, h, name }) => ({ x, y, w, h, name })))); } catch { /* private mode */ }
}
const say = (text) => { $('status').textContent = text; };
const fail = (text) => { $('error').textContent = text; $('error').hidden = !text; };
function log(text) {
  const li = document.createElement('li');
  li.textContent = `${new Date().toLocaleTimeString('sq-AL', { hour: '2-digit', minute: '2-digit', second: '2-digit' })} · ${text}`;
  $('events').prepend(li);
  while ($('events').children.length > 40) $('events').lastElementChild.remove();
  $('empty-events').hidden = true;
}
function controls() {
  $('start').disabled = active;
  $('stop').disabled = !active;
  $('add').disabled = !active || scanning || zones.length >= MAX_TABLES;
  $('scan').disabled = !active || scanning;
  $('scan').textContent = scanning ? 'Po kërkoj…' : 'Gjej tavolinat';
  $('add').textContent = drawing ? 'Anulo vizatimin' : 'Vizato tavolinë';
  $('clear').disabled = !zones.length;
  $('engine').disabled = active;
  $('stage').classList.toggle('drawing', drawing);
}
async function beep() {
  if (!$('sound').checked) return;
  try {
    audio ||= new (window.AudioContext || window.webkitAudioContext)();
    await audio.resume();
    for (const [at, f] of [[0, 880], [0.22, 660]]) {
      const o = audio.createOscillator(), g = audio.createGain();
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, audio.currentTime + at);
      g.gain.exponentialRampToValueAtTime(0.2, audio.currentTime + at + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + at + 0.2);
      o.connect(g).connect(audio.destination);
      o.start(audio.currentTime + at); o.stop(audio.currentTime + at + 0.22);
    }
  } catch { /* the on-screen alert still shows */ }
}

async function makeDetector() {
  const { FilesetResolver, ObjectDetector } = await import(`${RUNTIME}/vision_bundle.mjs`);
  const files = await FilesetResolver.forVisionTasks(`${RUNTIME}/wasm`);
  const options = (d) => ({
    baseOptions: { modelAssetPath: MODEL, delegate: d },
    runningMode: 'VIDEO', scoreThreshold: Number($('sensitivity').value), maxResults: 30,
    categoryAllowlist: ['person', ...Object.keys(THINGS)],
  });
  try {
    detector = await ObjectDetector.createFromOptions(files, options(delegate));
  } catch {
    delegate = 'CPU';
    detector = await ObjectDetector.createFromOptions(files, options(delegate));
  }
  // A second one only for setting up: tables and chairs, on still frames, accepting weaker guesses.
  scanner = await ObjectDetector.createFromOptions(files, {
    baseOptions: { modelAssetPath: MODEL, delegate }, runningMode: 'IMAGE', scoreThreshold: 0.2, maxResults: 40,
    categoryAllowlist: ['dining table', 'chair'],
  });
}

// The boxes in the current frame, normalised to 0–1. watch: people and what's on the tables;
// scan: tables and chairs, weaker guesses included.
async function frameBoxes(kind) {
  if (engine === 'mac') {
    const scale = Math.min(1, 960 / video.videoWidth);
    grab.width = Math.round(video.videoWidth * scale); grab.height = Math.round(video.videoHeight * scale);
    grab.getContext('2d').drawImage(video, 0, 0, grab.width, grab.height);
    const jpeg = await new Promise((r) => grab.toBlob(r, 'image/jpeg', 0.8));
    const res = await fetch(`${MAC}/detect`, { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: jpeg });
    if (!res.ok) throw new Error(`Mac ${res.status}`);
    const { boxes } = await res.json();
    return kind === 'scan'
      ? boxes.filter((b) => b.label === 'dining table' || b.label === 'chair')
      : boxes.filter((b) => (b.label === 'person' || THINGS[b.label]) && b.score >= Number($('sensitivity').value));
  }
  const W = video.videoWidth, H = video.videoHeight;
  const result = kind === 'scan' ? scanner.detect(video) : detector.detectForVideo(video, performance.now());
  return result.detections.map((d) => ({
    x: d.boundingBox.originX / W, y: d.boundingBox.originY / H, w: d.boundingBox.width / W, h: d.boundingBox.height / H,
    label: d.categories[0].categoryName, score: d.categories[0].score,
  }));
}

// "Gjej tavolinat": six frames over two seconds, then the tables with their chairs as zones.
async function scan() {
  if (!active || scanning) return;
  if (zones.length && !confirm('Tavolinat e vizatuara do zëvendësohen me ato që gjen kamera. Vazhdo?')) return;
  scanning = true; controls(); say('Po kërkoj tavolinat dhe karriget… mbaje kamerën pa lëvizur.');
  const token = generation;
  const frames = [];
  for (let i = 0; i < 6 && active && token === generation; i++) {
    try { frames.push(await frameBoxes('scan')); } catch { /* a frame lost; the others decide */ }
    await new Promise((r) => setTimeout(r, 330));
  }
  if (token !== generation) return;
  scanning = false;
  if (!active) return;
  if (frames.length < 3) { controls(); say('Nuk mora mjaftueshëm pamje për të konfirmuar tavolinat. Provo përsëri.'); return; }
  const found = proposeTables(frames, MAX_TABLES);
  if (!found.length) { controls(); say('Nuk gjeta tavolina. Provo kur salla është bosh, me më shumë dritë, ose vizatoji vetë.'); return; }
  zones = found.map((z, i) => ({ ...z, name: `Tavolina ${i + 1}`, state: initialState() }));
  save(); controls(); renderTables(); draw();
  say(`Gjeta ${found.length} ${found.length === 1 ? 'tavolinë' : 'tavolina'}. Fshi me “Hiq” ato që s’janë tavolina, ose shto me “Vizato tavolinë”.`);
  log(`Kamera gjeti ${found.length} ${found.length === 1 ? 'tavolinë' : 'tavolina'}.`);
}

// from: 'camera', or a video file the user picked (recorded at the bar, say).
async function start(from) {
  source = from;
  fail('');
  const token = ++generation;
  stop(null);
  generation = token;
  try {
    if (source === 'camera') {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia)
        throw Object.assign(new Error(), { name: 'Insecure' });
      say('Lejo kamerën kur ta kërkojë shfletuesi.');
      const open = (which) => navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { ...(which ? { deviceId: { exact: which } } : { facingMode: { ideal: 'environment' } }), width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 15 } },
      });
      const chosen = $('camera').value;
      let stream = await open(chosen);
      // On a Mac, the iPhone's camera (Continuity Camera) is the one to use, if it's there.
      const cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
      const phone = !chosen && cams.find((c) => /iphone/i.test(c.label));
      if (phone && stream.getVideoTracks()[0].getSettings().deviceId !== phone.deviceId) {
        stream.getTracks().forEach((t) => t.stop());
        stream = await open(phone.deviceId);
      }
      const using = stream.getVideoTracks()[0].getSettings().deviceId;
      $('camera').replaceChildren(...cams.map((c, i) => new Option(c.label || `Kamera ${i + 1}`, c.deviceId, false, c.deviceId === using)));
      $('camera-field').hidden = cams.length < 2;
      video.srcObject = stream;
    } else {
      fileUrl = URL.createObjectURL(source);
      video.srcObject = null; video.src = fileUrl; video.loop = true;
    }
    await video.play();
    if (token !== generation) return;
    if (engine === 'mac') {
      if (!(await fetch(`${MAC}/health`).then((r) => r.ok).catch(() => false))) throw Object.assign(new Error(), { name: 'NoMac' });
    } else if (!detector) {
      say('Po shkarkohet modeli i zbulimit (~12 MB). Vetëm herën e parë.');
      await makeDetector();
      if (token !== generation) return;
    }
    active = true;
    $('placeholder').hidden = true;
    $('mode').textContent = `${source === 'camera' ? 'Kamera live' : 'Video'} · ${engine === 'mac' ? 'RF-DETR në Mac' : 'Lite2 në pajisje'}`;
    if (navigator.wakeLock) navigator.wakeLock.request('screen').then((l) => { wakeLock = l; }).catch(() => {});
    say(zones.length ? 'Po analizohet. Kontrollo që tavolinat përputhen me pamjen.' : 'Gati. Shtyp “Gjej tavolinat”, ose “Vizato tavolinë” dhe tërhiq mbi tavolinë.');
    controls(); renderTables(); tick(token);
  } catch (e) {
    if (token !== generation) return;
    stop('Prova nuk nisi.');
    fail({
      Insecure: 'Kamera kërkon HTTPS. Hape faqen me linkun https:// dhe jo me http://192.168…',
      NotAllowedError: 'Kamera nuk u lejua. Lejoje te cilësimet e faqes në shfletues, pastaj provo përsëri.',
      NotFoundError: 'Nuk u gjet kamerë në këtë pajisje.',
      NotReadableError: 'Kamera po përdoret nga një aplikacion tjetër.',
      NoMac: 'RF-DETR në Mac nuk përgjigjet. Ndize provën në Mac me: sh scripts/vision-start.sh',
    }[e.name] || `Kamera ose modeli nuk u hap. Kontrollo internetin dhe provo përsëri. ${e.message || ''}`);
  }
}
function stop(reason = 'U ndal. Tavolinat e vizatuara mbeten.') {
  generation++;
  active = false; drawing = false; drag = null; scanning = false;
  clearTimeout(timer);
  video.srcObject?.getTracks().forEach((t) => t.stop());
  video.pause(); video.srcObject = null; video.removeAttribute('src'); video.load();
  if (fileUrl) { URL.revokeObjectURL(fileUrl); fileUrl = null; }
  wakeLock?.release().catch(() => {}); wakeLock = null;
  people = []; things = [];
  zones.forEach((z) => { z.state = initialState(); });
  $('placeholder').hidden = false; $('mode').textContent = 'E fikur'; $('stats').textContent = '';
  if (reason) say(reason);
  controls(); renderTables(); draw();
}

async function tick(token) {
  if (!active || token !== generation) return;
  if (video.readyState >= 2 && video.videoWidth) {
    if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
      canvas.width = video.videoWidth; canvas.height = video.videoHeight;
      $('stage').style.aspectRatio = `${video.videoWidth} / ${video.videoHeight}`;
    }
    const t0 = performance.now();
    let boxes;
    try {
      boxes = await frameBoxes('watch');
    } catch {
      if (token !== generation) return;
      if (engine === 'mac') {
        // The Mac may be busy or restarting: say so and keep trying; the tables stay as they are.
        say('Mac-u nuk po përgjigjet. A është ndezur serveri RF-DETR?');
        timer = setTimeout(() => tick(token), 1000); return;
      }
      // The GPU path fails on some phones: carry on with the CPU one.
      if (delegate === 'GPU') { delegate = 'CPU'; detector = null; makeDetector().then(() => tick(token)).catch(() => stop('Analiza nuk punon në këtë pajisje.')); return; }
      stop('Analiza u ndërpre. Provo përsëri.'); return;
    }
    if (token !== generation) return;
    lastMs = performance.now() - t0;
    people = boxes.filter((b) => b.label === 'person');
    things = boxes.filter((b) => b.label !== 'person');
    const p = assign(zones, people), s = assign(zones, things), now = Date.now();
    zones.forEach((z, i) => {
      const before = z.state.status;
      const r = observe(z.state, { people: p[i], things: s[i] }, now, Number($('delay').value) * 1000);
      z.state = r.state;
      if (r.alert) { log(`${z.name}: janë ulur prej ${Math.round((now - z.state.since) / 1000)} s dhe s'ka ardhur kamarieri.`); beep(); navigator.vibrate?.(300); }
      else if (before !== z.state.status) log(`${z.name}: ${LABELS[z.state.status].toLowerCase()}`);
    });
    $('stats').textContent = `Analiza: ${Math.round(lastMs)} ms për kuadër · ${engine === 'mac' ? 'RF-DETR në Mac' : `Lite2 · ${delegate}`} · ${people.length} persona, ${things.length} sende në pamje`;
    renderTables(); draw();
  }
  timer = setTimeout(() => tick(token), Math.max(EVERY_MS - lastMs, 30));
}

function renderTables() {
  const box = $('tables');
  if (!zones.length) {
    box.innerHTML = `<p class="empty">${active ? 'Shtyp “Gjej tavolinat” ose vizato tavolinën e parë mbi pamje.' : 'Hap kamerën ose një video, pastaj gjej ose vizato tavolinat.'}</p>`;
    return;
  }
  // Rebuilt only when the set of tables changes; otherwise just updated in place.
  if (box.children.length !== zones.length || ![...box.children].every((el, i) => el.dataset.name === zones[i].name)) {
    box.replaceChildren(...zones.map((z) => {
      const row = document.createElement('article');
      row.className = 'table-row'; row.dataset.name = z.name;
      row.innerHTML = `<div class="table-top"><span class="table-name"></span><span class="state"></span></div><p class="table-meta"></p>
        <div class="row-actions"><button data-act="serve">U kujdesa</button><button data-act="clean">U pastrua</button><button data-act="remove" class="text-button">Hiq</button></div>`;
      row.querySelector('.table-name').textContent = z.name;
      row.onclick = (e) => {
        const act = e.target.dataset?.act;
        if (act === 'serve') { z.state = serve(z.state); log(`${z.name}: u kujdese ti.`); }
        if (act === 'clean') { z.state = clean(z.state); log(`${z.name}: u pastrua.`); }
        if (act === 'remove') { zones = zones.filter((x) => x !== z); renumber(); save(); controls(); }
        renderTables(); draw();
      };
      return row;
    }));
  }
  const now = Date.now();
  zones.forEach((z, i) => {
    const row = box.children[i], s = z.state;
    const st = row.querySelector('.state');
    st.textContent = LABELS[s.status]; st.className = `state ${s.status}`;
    const secs = s.since === null ? null : Math.max(0, Math.round((now - s.since) / 1000));
    const time = secs === null ? '' : ` · ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
    row.querySelector('.table-meta').textContent = active
      ? `Sheh: ${s.people} ${s.people === 1 ? 'person' : 'persona'}, ${s.things} ${s.things === 1 ? 'send' : 'sende'}${time}`
      : 'Pa pamje.';
    row.querySelector('[data-act=serve]').disabled = !active || !['occupied', 'attention'].includes(s.status);
    row.querySelector('[data-act=clean]').disabled = !active || s.status !== 'dirty';
  });
}
const renumber = () => zones.forEach((z, i) => { z.name = `Tavolina ${i + 1}`; });

function draw() {
  const W = canvas.width, H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  const font = Math.max(14, Math.round(W / 55));
  ctx.font = `600 ${font}px -apple-system, sans-serif`;
  const tag = (text, x, y, bg) => {
    const tw = ctx.measureText(text).width + font;
    const tx = Math.max(0, Math.min(x, W - tw)), ty = Math.max(0, y - font * 1.6);
    ctx.fillStyle = bg; ctx.fillRect(tx, ty, tw, font * 1.6);
    ctx.fillStyle = '#fff'; ctx.fillText(text, tx + font / 2, ty + font * 1.15);
  };
  zones.forEach((z) => {
    const c = COLORS[z.state.status];
    ctx.fillStyle = `${c}2e`; ctx.fillRect(z.x * W, z.y * H, z.w * W, z.h * H);
    ctx.strokeStyle = c; ctx.lineWidth = Math.max(3, W / 300); ctx.setLineDash([]);
    ctx.strokeRect(z.x * W, z.y * H, z.w * W, z.h * H);
  });
  for (const [list, color] of [[people, '#1e6bff'], [things, '#b04cd9']]) {
    for (const b of list) {
      ctx.strokeStyle = color; ctx.lineWidth = Math.max(2, W / 450); ctx.setLineDash([]);
      ctx.strokeRect(b.x * W, b.y * H, b.w * W, b.h * H);
      tag(`${THINGS[b.label] || 'person'} ${Math.round(b.score * 100)}%`, b.x * W, b.y * H + font * 1.6, color);
    }
  }
  // Tables' names go on top of the detection labels, so they're always readable.
  zones.forEach((z) => tag(`${z.name} · ${LABELS[z.state.status]}`, z.x * W, z.y * H, COLORS[z.state.status]));
  if (drag?.to) {
    const r = rectangle(drag.from, drag.to);
    ctx.setLineDash([10, 8]); ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 3;
    ctx.strokeRect(r.x * W, r.y * H, r.w * W, r.h * H);
  }
}

// Drawing a table: press on one corner, drag to the opposite one.
const point = (e) => {
  const b = canvas.getBoundingClientRect();
  return { x: Math.min(1, Math.max(0, (e.clientX - b.left) / b.width)), y: Math.min(1, Math.max(0, (e.clientY - b.top) / b.height)) };
};
canvas.addEventListener('pointerdown', (e) => { if (!drawing) return; canvas.setPointerCapture(e.pointerId); drag = { from: point(e), to: null }; });
canvas.addEventListener('pointermove', (e) => { if (drag) { drag.to = point(e); draw(); } });
canvas.addEventListener('pointerup', () => {
  if (!drag) return;
  const r = drag.to && rectangle(drag.from, drag.to);
  drag = null;
  if (!r || r.w < 0.05 || r.h < 0.05) { say('Shumë e vogël. Tërhiq nga një cep i tavolinës te cepi i kundërt.'); draw(); return; }
  zones.push({ ...r, name: `Tavolina ${zones.length + 1}`, state: initialState() });
  drawing = false; save(); controls(); renderTables(); draw();
  say(`${zones.at(-1).name} u shtua. Ulu aty për ta provuar.`);
});

$('start').onclick = () => start('camera');
$('file').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) start(f); };
$('stop').onclick = () => stop();
$('scan').onclick = scan;
$('add').onclick = () => { drawing = !drawing; controls(); say(drawing ? 'Tërhiq mbi pamje, nga një cep i tavolinës te cepi i kundërt.' : 'Vizatimi u anulua.'); };
$('clear').onclick = () => { zones = []; save(); controls(); renderTables(); draw(); };
$('sensitivity').onchange = () => { detector?.setOptions({ scoreThreshold: Number($('sensitivity').value) }); };
$('engine').onchange = () => { engine = $('engine').value; };
$('camera').onchange = () => { if (active && source === 'camera') start('camera'); };
// A phone leaving Safari stops its camera; the tables stay drawn for when it's back.
document.addEventListener('visibilitychange', () => { if (document.hidden && active && video.srcObject && navigator.maxTouchPoints > 0) stop('U ndal kur dole nga Safari. Shtyp “Hap kamerën” për të vazhduar.'); });
// With RF-DETR running on the Mac: offer it, and use it by default.
fetch(`${MAC}/health`).then((r) => (r.ok ? r.json() : null)).then((h) => {
  if (!h) return;
  const option = $('engine').querySelector('[value=mac]');
  option.disabled = false; option.textContent = `Mac-u · ${h.model} (më i fortë)`;
  $('engine').value = engine = 'mac';
}).catch(() => {});
setInterval(() => { if (active) renderTables(); }, 1000);
controls(); renderTables();
