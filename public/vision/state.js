// One table's state, from what the camera saw in its zone. Pure and timestamp-driven.
//
// The detector flickers: a seated person is found in most frames, not all. So presence
// is evidence that builds up while someone is seen and drains while nobody is, rather
// than "seen without a break for 3 seconds" (one missed frame used to restart that).
export const ENTER_MS = 3000; // net seconds of "seen" before a table counts as taken
export const CAP_MS = 9000; // evidence ceiling: nobody seen for ~15 s empties the table
export const DRAIN = 0.6; // evidence lost per ms unseen, against 1 gained per ms seen
export const ITEMS_MS = 1500; // glasses/plates seen this long make a left table "to clean"
export const GAP_MS = 5000; // a longer pause (camera hidden, slow phone) counts for nothing

export function initialState() {
  return { status: 'free', evidence: 0, items: 0, since: null, alerted: false, people: 0, things: 0, last: null };
}

// people / things: how many the detector put in this zone in this frame.
export function observe(prev, { people, things }, now, waitMs) {
  const s = { ...prev, people, things };
  const dt = s.last === null || now - s.last > GAP_MS ? 0 : now - s.last;
  s.last = now;
  s.evidence = people ? Math.min(CAP_MS, s.evidence + dt) : Math.max(0, s.evidence - dt * DRAIN);
  s.items = things ? Math.min(CAP_MS, s.items + dt) : Math.max(0, s.items - dt * DRAIN);
  let alert = false;
  const seated = ['occupied', 'attention', 'served'].includes(s.status);
  if (!seated && s.evidence >= ENTER_MS) {
    // A new visit: the wait counts from when they sat down, not from when it was certain.
    Object.assign(s, { status: 'occupied', since: now - ENTER_MS, alerted: false });
  } else if (seated && s.evidence === 0) {
    Object.assign(s, { status: s.items >= ITEMS_MS ? 'dirty' : 'free', since: s.items >= ITEMS_MS ? now : null, alerted: false });
  } else if (s.status === 'dirty' && s.items === 0) {
    Object.assign(s, { status: 'free', since: null });
  }
  // Only while someone is actually in view: never for a table they may just have left.
  if (s.status === 'occupied' && !s.alerted && people && now - s.since >= waitMs) {
    Object.assign(s, { status: 'attention', alerted: true });
    alert = true;
  }
  return { state: s, alert };
}

// "U kujdesa": the waiter saw to them; no new alarm until this visit ends.
export const serve = (s) => (['occupied', 'attention'].includes(s.status) ? { ...s, status: 'served', alerted: true } : s);
// "U pastrua": the table is ready again, whatever the camera still thinks it sees.
export const clean = (s) => (s.status === 'dirty' ? { ...s, status: 'free', since: null, items: 0 } : s);

export function rectangle(a, b) {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
}
const inside = (x, y, z) => x >= z.x && x <= z.x + z.w && y >= z.y && y <= z.y + z.h;
const overlap = (b, z) =>
  Math.max(0, Math.min(b.x + b.w, z.x + z.w) - Math.max(b.x, z.x)) * Math.max(0, Math.min(b.y + b.h, z.y + z.h) - Math.max(b.y, z.y));

// Each box counts for at most one zone. Prefer a zone holding its centre;
// people also get a substantial-overlap fallback for partially visible seated bodies.
export function assign(zones, boxes) {
  const counts = zones.map(() => 0);
  for (const b of boxes) {
    const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
    let winner = -1, best = -1;
    zones.forEach((z, i) => {
      if (!inside(cx, cy, z)) return;
      const score = overlap(b, z) / Math.max(1e-5, z.w * z.h);
      if (score > best) { best = score; winner = i; }
    });
    // A seated person's head/torso can extend outside the drawn table + chair zone.
    // Only use this fallback for people, and require substantial body overlap.
    if (winner === -1 && b.label === 'person') {
      zones.forEach((z, i) => {
        const score = overlap(b, z) / Math.max(1e-5, b.w * b.h);
        if (score >= 0.35 && score > best) { best = score; winner = i; }
      });
    }
    if (winner !== -1) counts[winner]++;
  }
  return counts;
}

// "Gjej tavolinat": table zones from a few frames of the room, so nobody has to draw them.
// boxes: { x, y, w, h, label: 'dining table' | 'chair', score } per frame. A table takes the
// chairs around it (people sit on the chairs, not on the table). Chairs close together with
// no table seen are a table hidden by the people at it.
const iou = (a, b) => {
  const i = overlap(a, b);
  return i / (a.w * a.h + b.w * b.h - i || 1);
};
const union = (list, pad = 0) => {
  const x1 = Math.max(0, Math.min(...list.map((b) => b.x)) - pad), y1 = Math.max(0, Math.min(...list.map((b) => b.y)) - pad);
  const x2 = Math.min(1, Math.max(...list.map((b) => b.x + b.w)) + pad), y2 = Math.min(1, Math.max(...list.map((b) => b.y + b.h)) + pad);
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
};
// Average one observation per distinct frame; same-frame duplicates cannot add hits.
function cluster(boxes) {
  const groups = [];
  for (const b of [...boxes].sort((p, q) => q.score - p.score)) {
    const g = groups.find((g) => iou(g.box, b) > 0.4);
    if (!g) { groups.push({ box: { ...b }, all: [b] }); continue; }
    // Multiple boxes in one frame are not independent confirmation.
    if (g.all.some((sample) => sample.frame === b.frame)) continue;
    g.all.push(b);
    for (const k of ['x', 'y', 'w', 'h']) g.box[k] = g.all.reduce((s, x) => s + x[k], 0) / g.all.length;
  }
  return groups.map((g) => ({ ...g.box, hits: g.all.length }));
}
const centre = (b) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
const near = (b, t, grow) =>
  inside(centre(b).x, centre(b).y, { x: t.x - t.w * grow, y: t.y - t.h * grow, w: t.w * (1 + 2 * grow), h: t.h * (1 + 2 * grow) });

export function proposeTables(frames, max = 6) {
  const enough = Math.max(1, Math.ceil(frames.length / 2)); // seen in at least half the frames
  const of = (label) => cluster(frames.flatMap((f, frame) => f.filter((b) => b.label === label).map((b) => ({ ...b, frame })))).filter((b) => b.hits >= enough);
  // A "table" covering most of the picture is the floor or the bar, not a table.
  const candidates = of('dining table').filter((t) => t.w * t.h < 0.35);
  // Remove row-sized detections before they can steal chairs from real tables.
  const tables = candidates.filter((t) => candidates.filter((o) => o !== t && overlap(o, t) / (o.w * o.h) > 0.7).length < 2);
  let chairs = of('chair');
  const members = tables.map((t) => [t]);
  chairs = chairs.filter((c) => {
    let winner = -1, best = Infinity;
    tables.forEach((t, i) => {
      if (!near(c, t, 0.6)) return;
      const distance = Math.hypot(centre(c).x - centre(t).x, centre(c).y - centre(t).y);
      if (distance < best) { best = distance; winner = i; }
    });
    if (winner === -1) return true;
    members[winner].push(c);
    return false;
  });
  const zones = members.map((group) => union(group, 0.02));
  // Leftover chairs in a huddle: a table hidden behind the people sitting at it.
  while (chairs.length) {
    const group = [chairs.shift()];
    for (let grew = true; grew;) {
      grew = false;
      for (const c of [...chairs]) {
        if (group.every((g) => Math.hypot(centre(g).x - centre(c).x, centre(g).y - centre(c).y) < 0.18)) {
          group.push(c); chairs = chairs.filter((x) => x !== c); grew = true;
        }
      }
    }
    if (group.length >= 2) zones.push(union(group, 0.02));
  }
  // A box holding two or more other proposals is a row of tables seen as one: the tables
  // inside it are the better answer. Then two proposals for the same spot become one.
  const within = (a, b) => overlap(a, b) / (a.w * a.h) > 0.7; // a mostly inside b
  const specific = zones.filter((z) => zones.filter((o) => o !== z && within(o, z)).length < 2);
  const merged = [];
  for (const z of specific.sort((a, b) => a.w * a.h - b.w * b.h)) {
    const same = merged.findIndex((m) => iou(m, z) > 0.4 || within(m, z));
    if (same === -1) merged.push(z); else merged[same] = iou(merged[same], z) > 0.4 ? union([merged[same], z]) : merged[same];
  }
  return merged
    .sort((a, b) => b.w * b.h - a.w * a.h).slice(0, max) // the biggest, if there are more than fit
    .sort((a, b) => centre(a).x - centre(b).x); // then numbered left to right
}
