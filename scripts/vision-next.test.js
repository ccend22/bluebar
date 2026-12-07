import test from 'node:test';
import assert from 'node:assert/strict';
import { Tracker, StaffAttendance, appearance, normalise, unreflected, initialTable, tableObservation, tableStatus, confirmClean, available, reserve, demoBoxes, DEFAULT_GATE } from '../public/vision/next/logic.js';

const person = (x, y = 0.3) => ({ x, y, w: 0.06, h: 0.2, score: 0.9, label: 'person' });
const gate = { ...DEFAULT_GATE, enabled: true, position: 0.5, entrySide: 1 };
function sequence(xs, g = gate, y = 0.3) {
  const tracker = new Tracker(), events = [];
  xs.forEach((x, i) => events.push(...tracker.update([person(x, y)], i * 200, g).events));
  return events;
}
function observeFor(state, start, end, people = 0, things = 0) {
  for (let t = start; t <= end; t += 200) state = tableObservation(state, people, things, t);
  return state;
}

test('entry and exit are directional, with one event for a full crossing', () => {
  assert.deepEqual(sequence([0.3, 0.33, 0.36, 0.4, 0.44, 0.48, 0.52, 0.56]).map((e) => e.direction), ['entry']);
  assert.deepEqual(sequence([0.64, 0.6, 0.56, 0.52, 0.48, 0.44, 0.4]).map((e) => e.direction), ['exit']);
  assert.deepEqual(sequence([0.3, 0.33, 0.36, 0.4, 0.44, 0.48, 0.52], { ...gate, entrySide: -1 }).map((e) => e.direction), ['exit']);
});
test('jitter and spawning on the other side do not count as crossings', () => {
  assert.equal(sequence([0.3, 0.35, 0.4, 0.46, 0.48, 0.46, 0.48, 0.44]).length, 0);
  assert.equal(sequence([0.6, 0.6, 0.6, 0.6]).length, 0);
});
test('crossings outside the finite gate segment do not count', () => {
  assert.equal(sequence([0.3, 0.35, 0.4, 0.45, 0.5, 0.55], { ...gate, start: 0.6, end: 0.9 }).length, 0);
});
test('horizontal gates use the foot of the person', () => {
  const tracker = new Tracker(), events = [];
  [0.1, 0.14, 0.18, 0.22, 0.26, 0.3, 0.34].forEach((y, i) => events.push(...tracker.update([person(0.3, y)], i * 200, { ...gate, axis: 'y' }).events));
  assert.equal(events.length, 1); assert.equal(events[0].direction, 'entry');
});
test('lost tracks do not create imaginary crossings on recovery', () => {
  const tracker = new Tracker();
  for (let i = 0; i < 4; i++) tracker.update([person(0.4)], i * 200, gate);
  assert.equal(tracker.update([person(0.55)], 5000, gate).events.length, 0);
});
test('one track cannot absorb two people and ids persist for separated people', () => {
  const tracker = new Tracker(); let result;
  for (let i = 0; i < 4; i++) result = tracker.update([person(0.1 + i * 0.01), person(0.6 - i * 0.01)], i * 200, gate);
  assert.deepEqual(result.visible.map((t) => t.id).sort(), [1, 2]);
});
test('disabled counting and reset have no inherited crossing history', () => {
  const tracker = new Tracker();
  [0.3, 0.35, 0.4, 0.45, 0.5, 0.55].forEach((x, i) => assert.equal(tracker.update([person(x)], i * 200, { ...gate, enabled: false }).events.length, 0));
  tracker.reset(); assert.equal(tracker.update([person(0.4)], 2000, gate).events.length, 0);
});
test('invalid detections and near-identical duplicate people are removed', () => {
  assert.equal(normalise([person(0.3), person(0.301), { ...person(0.6), score: 0.1 }, { ...person(0.8), w: NaN }]).length, 1);
});
test('new and stale tables are unknown, never automatically available', () => {
  const s = initialTable(); assert.equal(tableStatus(s, 0, true), 'unknown');
  const free = observeFor(s, 0, 3200);
  assert.equal(tableStatus(free, 3200, true), 'free');
  assert.equal(tableStatus(free, 7000, true), 'unknown');
  assert.equal(tableStatus(free, 3200, false), 'unknown');
  assert.equal(tableObservation(free, 0, 0, 7000).status, 'unknown');
});
test('brief passers-by do not occupy a table; a short absence does not free it', () => {
  let s = observeFor(initialTable(), 0, 3200);
  s = observeFor(s, 3400, 4400, 1); assert.equal(s.status, 'free');
  s = observeFor(s, 4600, 8000, 1); assert.equal(s.status, 'occupied');
  s = observeFor(s, 8200, 12000); assert.equal(s.status, 'occupied');
});
test('departure needs cleaning confirmation even when no objects are detected', () => {
  let s = observeFor(initialTable(), 0, 5000, 2);
  s = observeFor(s, 5200, 16000); assert.equal(s.status, 'dirty');
  s = confirmClean(s, 16000, true); assert.equal(s.status, 'free');
});
test('cleaning cannot be confirmed on stale or occupied observations', () => {
  let s = observeFor(initialTable(), 0, 5000, 2);
  assert.equal(confirmClean(s, 5000, true), s);
  s = observeFor(s, 5200, 16000);
  assert.equal(confirmClean(s, 20000, true), s);
  const arriving = tableObservation(s, 1, 0, 16200);
  assert.equal(confirmClean(arriving, 16200, true), arriving);
});
test('availability respects capacity, freshness, new arrivals, and active holds', () => {
  const s = observeFor(initialTable(), 0, 3200);
  const zones = [{ id: 1, seats: 2, state: s }, { id: 2, seats: 4, state: s }, { id: 3, seats: 6, state: s }];
  assert.deepEqual(available(zones, [], 4, 3200, true).map((z) => z.id), [2, 3]);
  const hold = reserve(zones, [], 2, 4, 3200, true);
  assert.ok(hold); assert.equal(reserve(zones, [hold], 2, 4, 3200, true), null);
  assert.equal(reserve(zones, [], 2, 4, 9000, true), null);
  assert.equal(reserve(zones, [], 2, 4, 3200, false), null);
  zones[1].state = tableObservation(s, 1, 0, 3400);
  assert.equal(reserve(zones, [], 2, 4, 3400, true), null);
  const fresh = zones.map((z) => ({ ...z, state: { ...s, seen: 124000 } }));
  assert.ok(reserve(fresh, [hold], 2, 4, 124000, true), 'expired holds release capacity');
});
test('simulation drives both directions through the real tracker', () => {
  const tracker = new Tracker(), events = [];
  for (let now = 0; now < 16000; now += 200) events.push(...tracker.update(normalise(demoBoxes(now)).filter((b) => b.label === 'person'), now, { ...DEFAULT_GATE, enabled: true }).events);
  assert.deepEqual(events.map((e) => e.direction), ['entry', 'exit']);
});

test('a dog the model also calls a person is not counted as a guest', () => {
  const dog = { x: 0.4, y: 0.5, w: 0.1, h: 0.1, label: 'dog', score: 0.8 };
  const kept = normalise([dog, { ...dog, label: 'person', score: 0.6 }, { ...person(0.1), score: 0.95 }]);
  assert.deepEqual(kept.map((b) => b.label).sort(), ['dog', 'person']);
  assert.equal(normalise([{ ...dog, score: 0.3 }, { ...dog, label: 'person', score: 0.9 }]).filter((b) => b.label === 'person').length, 1);
});

test('people are numbered #1, #2 in order and keep their number while briefly hidden', () => {
  const tracker = new Tracker(); let result;
  for (let i = 0; i < 3; i++) result = tracker.update([person(0.2)], i * 200);
  for (let i = 3; i < 6; i++) result = tracker.update([person(0.2), person(0.7)], i * 200);
  assert.deepEqual(result.visible.map((t) => t.number), [1, 2]);
  tracker.update([person(0.7)], 1200); tracker.update([person(0.7)], 2400); // #1 hidden for 2 s
  result = tracker.update([person(0.25), person(0.7)], 3000);
  assert.deepEqual(result.visible.map((t) => t.number).sort(), [1, 2]);
  assert.equal(tracker.count, 2);
  tracker.update([person(0.25, 0.8)], 3200); // a one-frame blip never takes a number
  assert.equal(tracker.count, 2);
});

test('the tracker reports when a numbered person appears and when they are gone', () => {
  const tracker = new Tracker(); const seen = [], gone = [];
  for (let i = 0; i < 4; i++) seen.push(...tracker.update([person(0.2)], i * 200).appeared);
  for (let t = 800; t <= 4200; t += 200) gone.push(...tracker.update([], t).lost);
  assert.deepEqual(seen, [1]); assert.deepEqual(gone, [1]);
});

const outfit = (top, bottom) => { // 16×32 crop: one colour above the waist, another below
  const px = new Uint8ClampedArray(16 * 32 * 4);
  for (let i = 0; i < 16 * 32; i++) px.set([...(i < 16 * 16 ? top : bottom), 255], i * 4);
  return appearance(px, 16, 32);
};
const RED = [200, 30, 30], BLUE = [30, 40, 190], GREY = [120, 120, 120], GREEN = [30, 160, 60];

test('clothing colours: the same outfit matches, a different one does not', () => {
  const dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);
  const a = outfit(RED, BLUE);
  assert.ok(Math.abs(dot(a, a) - 1) < 1e-9);
  assert.ok(dot(a, outfit(RED, BLUE)) > 0.99);
  assert.ok(dot(a, outfit(BLUE, RED)) < 0.88); // same colours, swapped: below the match threshold
  assert.ok(dot(a, outfit(GREY, GREEN)) < 0.2);
});

test('someone who leaves and comes back gets their number back; a stranger gets a new one', () => {
  const tracker = new Tracker(), seen = (x, look, now) => tracker.update([{ ...person(x), look }], now);
  for (let i = 0; i < 3; i++) seen(0.2, outfit(RED, BLUE), i * 200);       // #1 red/blue
  for (let t = 600; t <= 4000; t += 200) tracker.update([], t);              // leaves the view
  for (let i = 0; i < 3; i++) seen(0.8, outfit(GREY, GREEN), 4200 + i * 200); // a stranger: #2
  let r; for (let i = 0; i < 3; i++) r = tracker.update([{ ...person(0.8), look: outfit(GREY, GREEN) }, { ...person(0.5), look: outfit(RED, BLUE) }], 4800 + i * 200); // #1 again, elsewhere
  assert.deepEqual(r.returned, [1]);
  assert.deepEqual(r.visible.map((t) => t.number).sort(), [1, 2]);
  assert.equal(tracker.count, 2);
});

test('when two people who left look alike, a returner gets a new number rather than a guess', () => {
  const tracker = new Tracker();
  for (let i = 0; i < 3; i++) tracker.update([{ ...person(0.2), look: outfit(RED, BLUE) }, { ...person(0.7), look: outfit(RED, BLUE) }], i * 200);
  for (let t = 600; t <= 4000; t += 200) tracker.update([], t);
  let r; for (let i = 0; i < 3; i++) r = tracker.update([{ ...person(0.5), look: outfit(RED, BLUE) }], 4200 + i * 200);
  assert.deepEqual(r.returned, []); assert.deepEqual(r.appeared, [3]);
});

test('a registered face names the person once, and the name brings their number back', () => {
  const tracker = new Tracker(); let r, named = [];
  for (let i = 0; i < 4; i++) { r = tracker.update([{ ...person(0.2), name: i === 1 || i === 2 ? 'Endi' : undefined }], i * 200); named.push(...r.named); }
  assert.deepEqual(named, [{ number: 1, name: 'Endi' }]);
  for (let t = 800; t <= 4200; t += 200) tracker.update([], t);
  for (let i = 0; i < 3; i++) r = tracker.update([{ ...person(0.7), name: 'Endi' }], 4400 + i * 200);
  assert.deepEqual(r.returned, [1]); assert.equal(tracker.count, 1);
});

test('one wrong face frame cannot name staff; confirmed face keeps #1 after a long absence', () => {
  const tracker = new Tracker(); let r;
  for (let i = 0; i < 3; i++) r = tracker.update([{ ...person(0.2), name: i === 1 ? 'Endi' : undefined }], i * 200);
  assert.deepEqual(r.named, []);
  for (let i = 3; i < 6; i++) r = tracker.update([{ ...person(0.2), name: 'Endi' }], i * 200);
  assert.equal(tracker.identities.get('Endi'), 1);
  tracker.update([], 5000);
  for (let i = 0; i < 3; i++) r = tracker.update([{ ...person(0.7), name: 'Endi' }], 30 * 60_000 + i * 200);
  assert.deepEqual(r.returned, [1]);
});

test('a uniformed stranger cannot claim a staff number from clothing alone', () => {
  const tracker = new Tracker(); let r;
  for (let i = 0; i < 3; i++) tracker.update([{ ...person(0.2), look: outfit(RED, BLUE), name: 'Endi' }], i * 200);
  tracker.update([], 4000);
  for (let i = 0; i < 3; i++) r = tracker.update([{ ...person(0.7), look: outfit(RED, BLUE) }], 4200 + i * 200);
  assert.deepEqual(r.appeared, [2]); assert.deepEqual(r.returned, []);
});

test('a face confirmed after provisional numbering relinks to the original number', () => {
  const tracker = new Tracker(); let r;
  for (let i = 0; i < 3; i++) tracker.update([{ ...person(0.2), name: 'Endi' }], i * 200);
  tracker.update([], 4000);
  for (let i = 0; i < 3; i++) r = tracker.update([person(0.7)], 4200 + i * 200);
  assert.deepEqual(r.appeared, [2]);
  tracker.update([{ ...person(0.7), name: 'Endi' }], 4800);
  r = tracker.update([{ ...person(0.7), name: 'Endi' }], 5000);
  assert.deepEqual(r.relinked, [{ from: 2, to: 1, name: 'Endi' }]);
  assert.equal(r.visible[0].number, 1);
  assert.equal(tracker.count, 1);
});

test('staff attendance uses entrance crossings, resolves a late face, and ignores repeated directions', () => {
  const staff = new StaffAttendance();
  assert.equal(staff.cross({ number: 1, direction: 'entry', at: 1000 }), null);
  assert.deepEqual(staff.name(1, 'Endi', 3000).map((e) => e.direction), ['entry']);
  assert.equal(staff.present, 1);
  assert.equal(staff.cross({ number: 1, direction: 'entry', at: 4000 }), null);
  assert.equal(staff.cross({ number: 1, direction: 'exit', at: 5000 }).direction, 'exit');
  assert.equal(staff.present, 0);
  assert.equal(staff.cross({ number: 1, direction: 'entry', at: 6000 }).direction, 'entry');
  assert.deepEqual(staff.snapshot()[0].entries, 2);
  assert.deepEqual(staff.snapshot()[0].exits, 1);
  staff.reset(); assert.equal(staff.present, 0);
});

test('a marked mirror never creates a second visible person or entrance event', () => {
  const mirror = { x: 0.65, y: 0.15, w: 0.3, h: 0.6 }, tracker = new Tracker();
  let r;
  for (let i = 0; i < 7; i++) {
    const real = person(0.3 + i * 0.04), reflected = { ...person(0.75), name: 'Endi' };
    r = tracker.update(unreflected([real, reflected], [mirror]), i * 200, gate);
  }
  assert.equal(tracker.count, 1);
  assert.equal(r.visible.length, 1);
});

test('a reflection inside a marked mirror is dropped, the person in front of it is kept', () => {
  const mirror = { x: 0.6, y: 0.1, w: 0.3, h: 0.4 };
  const reflection = { ...person(0.7, 0.2), h: 0.25 }, real = { ...person(0.65, 0.3), h: 0.5 }, elsewhere = person(0.1);
  assert.deepEqual(unreflected([reflection, real, elsewhere], [mirror]), [real, elsewhere]);
  assert.equal(unreflected([reflection], []).length, 1);
});

test('a glass seen for one frame does not flip a free table to "to clean"; one left there does, until confirmed', () => {
  let s = observeFor(initialTable(), 0, 4000);
  assert.equal(s.status, 'free');
  s = tableObservation(s, 0, 1, 4200); s = observeFor(s, 4400, 6000);
  assert.equal(s.status, 'free');
  s = observeFor(s, 6200, 8200, 0, 1); assert.equal(s.status, 'dirty');
  s = observeFor(s, 8400, 10000); assert.equal(s.status, 'dirty');
  s = confirmClean(s, 10000, true); assert.equal(s.status, 'free');
});

test('the service passes re-id thresholds: an embedding match below the histogram bar still returns', () => {
  const a = [1, 0, 0], b = [0.8, 0.6, 0]; // cosine 0.80: under the histogram bar (0.88), over the service bar (0.62)
  const tracker = new Tracker({ same: 0.62, margin: 0.08 });
  for (let i = 0; i < 3; i++) tracker.update([{ ...person(0.2), look: a }], i * 200);
  for (let t = 600; t <= 4000; t += 200) tracker.update([], t);
  let r; for (let i = 0; i < 3; i++) r = tracker.update([{ ...person(0.7), look: b }], 4200 + i * 200);
  assert.deepEqual(r.returned, [1]);
  const strict = new Tracker();
  for (let i = 0; i < 3; i++) strict.update([{ ...person(0.2), look: a }], i * 200);
  for (let t = 600; t <= 4000; t += 200) strict.update([], t);
  for (let i = 0; i < 3; i++) r = strict.update([{ ...person(0.7), look: b }], 4200 + i * 200);
  assert.deepEqual(r.appeared, [2]);
});
