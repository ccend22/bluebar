// Fixing the boxes the model proposed on recorded frames, so training learns from what is
// really there. Frames marked correct (Enter) are the only ones scripts/vision-train.py uses.
// Every box keeps its class among all 80 the model knows, so training never narrows it down;
// keys 1–9 are the common ones, the list has the rest.
const CLASSES = ['person', 'dining table', 'chair', 'cup', 'wine glass', 'bottle', 'bowl', 'dog', 'cat'];
const COCO = ['person', 'bicycle', 'car', 'motorcycle', 'airplane', 'bus', 'train', 'truck', 'boat', 'traffic light', 'fire hydrant', 'stop sign', 'parking meter', 'bench', 'bird', 'cat', 'dog', 'horse', 'sheep', 'cow', 'elephant', 'bear', 'zebra', 'giraffe', 'backpack', 'umbrella', 'handbag', 'tie', 'suitcase', 'frisbee', 'skis', 'snowboard', 'sports ball', 'kite', 'baseball bat', 'baseball glove', 'skateboard', 'surfboard', 'tennis racket', 'bottle', 'wine glass', 'cup', 'fork', 'knife', 'spoon', 'bowl', 'banana', 'apple', 'sandwich', 'orange', 'broccoli', 'carrot', 'hot dog', 'pizza', 'donut', 'cake', 'chair', 'couch', 'potted plant', 'bed', 'dining table', 'toilet', 'tv', 'laptop', 'mouse', 'remote', 'keyboard', 'cell phone', 'microwave', 'oven', 'toaster', 'sink', 'refrigerator', 'book', 'clock', 'vase', 'scissors', 'teddy bear', 'hair drier', 'toothbrush'];
const NAME = { person: 'person', 'dining table': 'tavolinë', chair: 'karrige', cup: 'filxhan', 'wine glass': 'gotë', bottle: 'shishe', bowl: 'tas', dog: 'qen', cat: 'mace' };
const PERSON = '#3fd8ff', OBJECT = '#ff6bd6';
const $ = (id) => document.getElementById(id);
const img = $('frame'), canvas = $('overlay'), ctx = canvas.getContext('2d');
let frames = [], at = 0, boxes = [], selected = -1, current = 'person', drag = null, loading = false;

const say = (text) => { $('notice').textContent = text; };
const clamp = (n, a, b) => Math.min(b, Math.max(a, n));

$('classes').innerHTML = CLASSES.map((c, i) => `<button data-class="${c}"><kbd>${i + 1}</kbd>${NAME[c]}</button>`).join('');
$('classes').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) pick(b.dataset.class); });
$('any').append(...COCO.map((c) => new Option(c, c)));
$('any').onchange = () => pick($('any').value);

function pick(label) {
  current = label;
  if (selected >= 0) { boxes[selected].label = label; draw(); }
  for (const b of $('classes').children) b.setAttribute('aria-pressed', b.dataset.class === label);
  $('any').value = label;
}

async function load() {
  const r = await fetch('/frames').catch(() => null);
  if (!r?.ok) return say(r?.status === 403 ? 'Etiketimi hapet vetëm në këtë Mac: kuadrot tregojnë klientë.' : 'Nuk po lexoj kuadrot. A po punon vision-preview?');
  const sessions = await r.json();
  frames = sessions.flatMap((s) => s.files.map((file) => ({ s, file })));
  if (!frames.length) return say('Asnjë kuadër. Regjistro në sallë: .vision-env/bin/python scripts/vision-record.py');
  at = Math.max(0, frames.findIndex(({ s, file }) => !s.labels[file]?.checked));
  pick(current); open(at);
}

// While the next frame loads, `at` already points at it but `boxes` are still the last frame's:
// nothing may save until both match.
async function open(i) {
  loading = true; at = clamp(i, 0, frames.length - 1);
  const { s, file } = frames[at];
  img.src = `/frames/${s.session}/${file}`;
  try { await img.decode(); } catch { loading = false; return say(`${file} nuk u hap.`); }
  canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
  $('stage').style.setProperty('--ratio', `${img.naturalWidth} / ${img.naturalHeight}`);
  boxes = s.labels[file] ? structuredClone(s.labels[file].boxes) : await propose(s, file);
  selected = -1; $('remove').disabled = true; loading = false; draw();
  $('where').textContent = `${s.session} · ${file} · ${at + 1}/${frames.length}${s.labels[file]?.checked ? ' · e kontrolluar' : ''}`;
  $('done').textContent = frames.filter((f) => f.s.labels[f.file]?.checked).length;
}

// The live model's guess is the starting point: fixing a few boxes is faster than drawing all.
async function propose(s, file) {
  try {
    const jpeg = await (await fetch(`/frames/${s.session}/${file}`)).blob();
    const r = await fetch('/detect', { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: jpeg });
    if (!r.ok) throw new Error();
    say('');
    return (await r.json()).boxes.filter((b) => COCO.includes(b.label) && b.score >= 0.4).map(({ x, y, w, h, label }) => ({ x, y, w, h, label }));
  } catch {
    say('RF-DETR nuk po punon: kutitë duhen vizatuar vetë.');
    return [];
  }
}

async function save(checked) {
  const { s, file } = frames[at];
  s.labels[file] = { checked, boxes };
  const r = await fetch(`/frames/${s.session}/labels.json`, { method: 'PUT', body: JSON.stringify(s.labels) }).catch(() => null);
  if (!r?.ok) say('Nuk u ruajt. A po punon vision-preview?');
}

function draw() {
  const W = canvas.width, H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  ctx.font = `600 ${Math.round(H / 40)}px -apple-system, system-ui, sans-serif`;
  const all = drag ? [...boxes, { ...drag, label: current }] : boxes;
  all.forEach((b, i) => {
    const color = b.label === 'person' ? PERSON : OBJECT;
    ctx.strokeStyle = color; ctx.lineWidth = i === selected ? 5 : 2.5;
    if (i === selected) { ctx.fillStyle = color + '33'; ctx.fillRect(b.x * W, b.y * H, b.w * W, b.h * H); }
    ctx.strokeRect(b.x * W, b.y * H, b.w * W, b.h * H);
    ctx.fillStyle = color; ctx.fillText(NAME[b.label] ?? b.label, b.x * W + 4, Math.max(H / 40, b.y * H - 6));
  });
}

const point = (e) => { const r = canvas.getBoundingClientRect(); return { x: clamp((e.clientX - r.left) / r.width, 0, 1), y: clamp((e.clientY - r.top) / r.height, 0, 1) }; };
canvas.addEventListener('pointerdown', (e) => {
  const p = point(e);
  // the smallest box under the pointer, so a glass on a table can be picked
  const hit = boxes.map((b, i) => ({ b, i })).filter(({ b }) => p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h).sort((a, c) => a.b.w * a.b.h - c.b.w * c.b.h)[0];
  if (hit) { selected = hit.i; $('remove').disabled = false; pick(boxes[selected].label); return draw(); }
  selected = -1; $('remove').disabled = true;
  drag = { from: p, x: p.x, y: p.y, w: 0, h: 0 };
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const p = point(e);
  Object.assign(drag, { x: Math.min(p.x, drag.from.x), y: Math.min(p.y, drag.from.y), w: Math.abs(p.x - drag.from.x), h: Math.abs(p.y - drag.from.y) });
  draw();
});
canvas.addEventListener('pointerup', () => {
  if (drag && drag.w > 0.008 && drag.h > 0.008) { const { x, y, w, h } = drag; boxes.push({ x, y, w, h, label: current }); selected = boxes.length - 1; $('remove').disabled = false; }
  drag = null; draw();
});

const remove = () => { if (selected < 0) return; boxes.splice(selected, 1); selected = -1; $('remove').disabled = true; draw(); };
const move = async (step, checked) => {
  if (loading || !frames.length) return;
  loading = true; await save(checked ?? frames[at].s.labels[frames[at].file]?.checked ?? false); open(at + step);
};
$('remove').onclick = remove;
$('prev').onclick = () => move(-1);
$('next').onclick = () => move(1);
$('ok').onclick = () => move(1, true);
document.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey || e.target.closest('select, input')) return; // keys belong to the class list while it has focus
  if (e.key >= '1' && e.key <= '9') pick(CLASSES[e.key - 1]);
  else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); remove(); }
  else if (e.key === 'Enter') { e.preventDefault(); move(1, true); }
  else if (e.key === 'ArrowRight') move(1);
  else if (e.key === 'ArrowLeft') move(-1);
  else if (e.key === 'Escape') { selected = -1; $('remove').disabled = true; draw(); }
});

load();
