// Prototype analytics. Geometry and clothing summaries live in memory. Registered staff names
// arrive from the local face model; this module never receives or stores face images/features.
export const FRESH_MS = 3000;
const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
const area = (b) => b.w * b.h;
const intersect = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
const iou = (a, b) => intersect(a, b) / (area(a) + area(b) - intersect(a, b) || 1);
export const centre = (b) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
export const foot = (b) => ({ x: b.x + b.w / 2, y: b.y + b.h });
export const validBox = (b) => b && ['x', 'y', 'w', 'h', 'score'].every((k) => Number.isFinite(b[k])) && b.w > 0 && b.h > 0 && b.x >= 0 && b.y >= 0 && b.x + b.w <= 1.02 && b.y + b.h <= 1.02;

export function normalise(boxes, threshold = 0.35) {
  const kept = [];
  for (const b of boxes.filter(validBox).filter((b) => b.score >= threshold).sort((a, b) => b.score - a.score)) {
    if (!kept.some((a) => a.label === b.label && iou(a, b) > 0.75)) kept.push(b);
  }
  // A dog or cat the model also calls "person" is an animal: it never counts as a guest.
  const animals = kept.filter((b) => ANIMALS.has(b.label));
  return kept.filter((b) => b.label !== 'person' || !animals.some((a) => iou(a, b) > 0.5 && a.score >= b.score * 0.8));
}
export const ANIMALS = new Set(['dog', 'cat']);

// A mirror or glass the staff marked: a box lying (almost) wholly inside it is a reflection. A real
// person standing in front of the mirror sticks out of it, so they still count.
export const unreflected = (boxes, mirrors = []) => boxes.filter((b) => !mirrors.some((m) => intersect(b, m) >= area(b) * 0.9));

// Greedy one-to-one matching is deliberately bounded and inspectable for this pilot.
// Dense crowds and long occlusions require a stronger tracker and field validation.
// A person gets their number (#1, #2, …) once confirmed in 3 frames, in the order the
// camera confirmed them, and keeps it through up to LOST_MS of being hidden.
// Someone who leaves the view is remembered by their clothing colours for REID_MS (a lunch break);
// if a newly confirmed person matches one of them clearly enough, they get their old number back.
// Staff recognised by face keep their number all day through `identities`, whatever they wear.
// Thresholds from Market-1501 same-camera returns at 32×64: ~35% of returns recognised, ~1% wrong
// merges; when unsure, a new number is safer than a shared one.
// ponytail: clothing memory is a colour histogram; it will not survive a change of clothes or
// lighting. Upgrade path is a re-id embedding model if returns after hours matter.
const LOST_MS = 3000, REID_MS = 2 * 60 * 60_000, SAME = 0.88, MARGIN = 0.06;
const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
const unit = (v) => { const n = Math.sqrt(dot(v, v)) || 1; return v.map((x) => x / n); };
export class Tracker {
  // The service gets re-id embeddings instead of colour histograms and passes their own thresholds.
  constructor({ same = SAME, margin = MARGIN } = {}) { this.same = same; this.margin = margin; this.reset(); }
  reset() { this.tracks = []; this.gone = []; this.identities = new Map(); this.issued = new Set(); this.nextNumber = 0; this.nextId = 1; this.count = 0; this.last = null; }
  update(boxes, now, gate = null) {
    if (this.last !== null && (now - this.last > 1200 || now < this.last)) this.tracks.forEach((t) => { t.seen = -Infinity; });
    this.last = now;
    const appeared = [], returned = [], lost = [], named = [], relinked = [];
    this.tracks = this.tracks.filter((t) => {
      const keep = now - t.seen <= (t.number ? LOST_MS : 1000);
      if (!keep && t.number) { lost.push(t.number); if (t.look || t.name) this.gone.push({ number: t.number, look: t.look, name: t.name, at: now }); }
      return keep;
    });
    this.gone = this.gone.filter((g) => now - g.at <= REID_MS).slice(-60);
    // A look taken while overlapping someone else mixes two people's clothes.
    const clear = (b) => b.look && !boxes.some((o) => o !== b && iou(o, b) > 0.3);
    const pairs = [];
    this.tracks.forEach((t, ti) => boxes.forEach((b, bi) => {
      const a = centre(t.box), c = centre(b), d = Math.hypot(a.x - c.x, a.y - c.y);
      const size = Math.min(area(t.box), area(b)) / Math.max(area(t.box), area(b));
      const reach = 0.13 + 0.04 * (now - t.seen) / 1000; // a hidden person may have moved on
      if (d < reach && size > 0.35) pairs.push({ ti, bi, cost: d + (1 - iou(t.box, b)) * 0.05 + (t.number ? 0 : 0.02) });
    }));
    const usedT = new Set(), usedB = new Set(), visible = [], events = [];
    for (const { ti, bi } of pairs.sort((a, b) => a.cost - b.cost)) {
      if (usedT.has(ti) || usedB.has(bi)) continue;
      const t = this.tracks[ti];
      const b = boxes[bi]; t.box = b; t.seen = now; t.hits++;
      // A single accidental face match must not assign a staff identity. A confirmed identity
      // is never silently replaced by a different face on an overlapping/crossing track.
      if (b.name && (!t.name || t.name === b.name)) {
        t.nameHits = t.pendingName === b.name ? (t.nameHits || 0) + 1 : 1;
        t.pendingName = b.name;
        if (t.nameHits >= 2) t.name = b.name;
      } else if (!b.name) { t.pendingName = null; t.nameHits = 0; }
      if (clear(b)) { t.looks = (t.looks || 0) + 1; t.look = t.look ? unit(t.look.map((x, i) => x + (b.look[i] - x) / Math.min(t.looks, 10))) : b.look; }
      if (t.hits >= 3 && !t.number) {
        const known = t.name && this.identities.get(t.name);
        const free = (n) => !this.tracks.some((other) => other !== t && other.number === n && now - other.seen <= LOST_MS);
        const back = (t.name && this.gone.find((g) => g.name === t.name && free(g.number))) || (!known && t.look && this.recognise(t.look));
        if (known && free(known)) { t.number = known; returned.push(known); }
        else if (back) { t.number = back.number; returned.push(t.number); }
        else { t.number = ++this.nextNumber; this.issued.add(t.number); this.count = this.issued.size; appeared.push(t.number); }
        this.gone = this.gone.filter((g) => g.number !== t.number);
      }
      if (t.number && t.name) {
        const known = this.identities.get(t.name);
        const occupied = known && this.tracks.some((other) => other !== t && other.number === known && now - other.seen <= LOST_MS);
        if (occupied) { t.name = null; t.pendingName = null; t.nameHits = 0; }
        else {
        if (known && known !== t.number && !occupied) {
          relinked.push({ from: t.number, to: known, name: t.name });
          this.issued.delete(t.number); this.count = this.issued.size;
          t.number = known; this.gone = this.gone.filter((g) => g.number !== known);
        }
        if (!known) this.identities.set(t.name, t.number);
        if (!t.named) { t.named = true; named.push({ number: t.number, name: t.name }); }
        }
      }
      usedT.add(ti); usedB.add(bi); visible.push(t);
    }
    boxes.forEach((b, bi) => {
      if (usedB.has(bi)) return;
      const t = { id: this.nextId++, box: b, seen: now, hits: 1, side: 0, anchor: null, crossed: -Infinity, name: null, pendingName: b.name || null, nameHits: b.name ? 1 : 0, look: clear(b) ? b.look : null, looks: clear(b) ? 1 : 0 };
      this.tracks.push(t); visible.push(t);
    });
    for (const t of visible) {
      if (!gate?.enabled) { t.side = 0; t.anchor = null; continue; }
      const p = foot(t.box), axis = gate.axis, along = axis === 'x' ? 'y' : 'x';
      const delta = p[axis] - gate.position;
      const side = Math.abs(delta) < 0.025 ? 0 : Math.sign(delta);
      if (!side) continue; // dead band prevents jitter from becoming a crossing
      if (t.side && side !== t.side && t.hits >= 3 && t.anchor && now - t.crossed > 1000) {
        const fraction = (gate.position - t.anchor[axis]) / (p[axis] - t.anchor[axis]);
        const crossing = t.anchor[along] + fraction * (p[along] - t.anchor[along]);
        if (crossing >= gate.start && crossing <= gate.end) {
          const direction = side === gate.entrySide ? 'entry' : 'exit';
          if (t.number) { events.push({ direction, trackId: t.id, number: t.number, name: t.name, at: now }); t.crossed = now; }
        }
      }
      t.side = side; t.anchor = p;
    }
    return { visible: visible.filter((t) => t.hits >= 3 && t.number), events, appeared, returned, lost, named, relinked };
  }
  recognise(look) {
    // Clothing can help an unknown visitor return. It must never claim a staff member's ID:
    // uniformed colleagues often wear the same colours.
    const ranked = this.gone.filter((g) => g.look && !g.name).map((g) => ({ g, sim: dot(look, g.look) })).sort((a, b) => b.sim - a.sim);
    const [best, next] = ranked;
    return best && best.sim >= this.same && best.sim - (next?.sim ?? 0) >= this.margin ? best.g : null;
  }
}

// Only a calibrated entrance crossing changes attendance. Losing a person from view does not
// mean they left. An identity confirmed just after the line can resolve that crossing for 10 s.
export class StaffAttendance {
  constructor() { this.reset(); }
  reset() { this.byNumber = new Map(); this.people = new Map(); this.pending = []; }
  relink(from, to) {
    if (this.byNumber.has(from)) { this.byNumber.set(to, this.byNumber.get(from)); this.byNumber.delete(from); }
    for (const e of this.pending) if (e.number === from) e.number = to;
  }
  name(number, name, at) {
    this.byNumber.set(number, name);
    const resolved = [];
    this.pending = this.pending.filter((e) => {
      if (e.number !== number || at - e.at > 10_000) return at - e.at <= 10_000;
      const event = this.apply(name, e); if (event) resolved.push(event);
      return false;
    });
    return resolved;
  }
  cross(e) {
    const name = e.name || this.byNumber.get(e.number);
    if (name) return this.apply(name, e);
    this.pending = this.pending.filter((old) => e.at - old.at <= 10_000);
    this.pending.push({ number: e.number, direction: e.direction, at: e.at });
    return null;
  }
  apply(name, e) {
    const old = this.people.get(name) || { name, number: e.number, present: null, entries: 0, exits: 0, lastIn: null, lastOut: null };
    if (old.present !== null && old.present === (e.direction === 'entry')) return null; // repeated jitter is not a shift
    const person = { ...old, number: e.number, present: e.direction === 'entry' };
    if (person.present) { person.entries++; person.lastIn = e.at; }
    else { person.exits++; person.lastOut = e.at; }
    this.people.set(name, person);
    return { name, number: e.number, direction: e.direction, at: e.at };
  }
  snapshot() { return [...this.people.values()].sort((a, b) => a.name.localeCompare(b.name)); }
  get present() { return this.snapshot().filter((p) => p.present).length; }
}

// Clothing colours of one person crop (RGBA pixels, w×h): hue × saturation × brightness
// histograms for four bands from shoulders to feet (the head is left out), as one unit vector.
export function appearance(rgba, w, h) {
  const bands = 4, bins = 8 * 3 * 3, v = new Array(bands * bins).fill(0), top = Math.floor(h * 0.15);
  for (let y = top; y < h; y++) {
    const band = Math.min(bands - 1, Math.floor((y - top) / (h - top) * bands));
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4, r = rgba[i] / 255, g = rgba[i + 1] / 255, b = rgba[i + 2] / 255;
      const max = Math.max(r, g, b), d = max - Math.min(r, g, b), s = max ? d / max : 0;
      let hue = !d ? 0 : max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
      hue = (hue * 60 + 360) % 360;
      v[band * bins + Math.min(7, Math.floor(hue / 45)) * 9 + Math.min(2, Math.floor(s * 3)) * 3 + Math.min(2, Math.floor(max * 3))]++;
    }
  }
  return unit(v.map(Math.sqrt));
}

export const initialTable = () => ({ status: 'unknown', people: 0, things: 0, items: 0, seen: null, last: null, presence: 0, absence: 0, since: null, needsCleaning: false, service: 'waiting', cleaned: false });

export function tableObservation(prev, people, things, now) {
  const s = { ...prev, people, things, seen: now, last: now };
  const gap = prev.last === null || now - prev.last > FRESH_MS || now < prev.last;
  const dt = gap ? 0 : clamp(now - prev.last, 0, 1000);
  if (gap) { s.presence = 0; s.absence = 0; s.status = 'unknown'; }
  s.items = things > 0 ? (prev.items ?? 0) + dt : 0; // a glass must stay in view, not flash for one frame
  if (people > 0) {
    s.absence = 0; s.presence = Math.min(6000, s.presence + dt);
    if (s.presence >= 2000) {
      if (s.since === null) { s.since = now; s.service = 'waiting'; }
      s.status = 'occupied'; s.cleaned = false; s.needsCleaning = true;
    }
  } else {
    s.presence = Math.max(0, s.presence - dt * 0.5);
    s.absence += dt;
    const settle = s.since !== null ? 10000 : 3000;
    if (s.absence >= settle) {
      s.since = null;
      // A departed visit always requires cleaning confirmation, even if no objects were detected;
      // so do things left 1.5 s on the table, and "to clean" holds until the staff confirm it.
      s.status = s.needsCleaning || (!s.cleaned && (s.items >= 1500 || prev.status === 'dirty')) ? 'dirty' : 'free';
    }
  }
  return s;
}

export function tableStatus(state, now, active) {
  return !active || state.seen === null || now - state.seen > FRESH_MS ? 'unknown' : state.status;
}
export function confirmClean(state, now, active) {
  if (tableStatus(state, now, active) !== 'dirty' || state.people > 0) return state;
  return { ...state, status: 'free', needsCleaning: false, cleaned: true, service: 'waiting' };
}
export function available(zones, holds, party, now, active) {
  if (!Number.isInteger(party) || party < 1 || party > 20) return [];
  return zones.filter((z) => z.seats >= party && z.state.people === 0 && tableStatus(z.state, now, active) === 'free' && !holds.some((h) => h.tableId === z.id && h.until > now)).sort((a, b) => a.seats - b.seats || a.id - b.id);
}
export function reserve(zones, holds, tableId, party, now, active) {
  if (!available(zones, holds, party, now, active).some((z) => z.id === tableId)) return null;
  return { tableId, party, until: now + 120000 };
}

export const DEMO_ZONES = [
  { id: 1, x: 0.12, y: 0.15, w: 0.25, h: 0.3, seats: 4 },
  { id: 2, x: 0.52, y: 0.15, w: 0.25, h: 0.3, seats: 4 },
  { id: 3, x: 0.12, y: 0.57, w: 0.25, h: 0.3, seats: 2 },
  { id: 4, x: 0.52, y: 0.57, w: 0.25, h: 0.3, seats: 6 },
];
export const DEFAULT_GATE = { enabled: false, axis: 'x', position: 0.86, start: 0.1, end: 0.9, entrySide: -1 };

// Deterministic fake detections, fed through the same tracking/table pipeline as live frames.
export function demoBoxes(elapsed) {
  const person = (x, y) => ({ x, y, w: 0.045, h: 0.105, label: 'person', score: 0.94 });
  const list = [person(0.18, 0.24), person(0.28, 0.26), person(0.58, 0.27), person(0.64, 0.29), person(0.7, 0.25)];
  if (elapsed < 14000) list.push(person(0.2, 0.67));
  list.push({ x: 0.24, y: 0.72, w: 0.025, h: 0.035, label: 'cup', score: 0.88 });
  const cycle = elapsed % 16000;
  if (cycle < 5000) list.push(person(0.97 - cycle / 5000 * 0.25, 0.46));
  if (cycle >= 8000 && cycle < 13000) list.push(person(0.72 + (cycle - 8000) / 5000 * 0.25, 0.46));
  return list;
}
