import test from 'node:test';
import assert from 'node:assert/strict';
import { initialState, observe, serve, clean, assign } from '../public/vision/state.js';

// Feeds one sample every 250 ms; seen(t) says whether a person (and things) are in the zone.
function run(state, from, until, seen, wait = 30000) {
  let alerts = 0;
  for (let now = from; now <= until; now += 250) {
    const r = observe(state, seen(now), now, wait);
    state = r.state; alerts += Number(r.alert);
  }
  return { state, alerts };
}
const person = () => ({ people: 1, things: 0 });
const nobody = () => ({ people: 0, things: 0 });
const leftovers = () => ({ people: 0, things: 3 });

test('a passer-by for two seconds does not take the table', () => {
  let { state } = run(initialState(), 0, 2000, person);
  ({ state } = run(state, 2250, 8000, nobody));
  assert.equal(state.status, 'free');
});

test('a seated person the detector misses every third frame still takes the table', () => {
  const flicker = (t) => (Math.round(t / 250) % 3 === 0 ? nobody() : person());
  const { state } = run(initialState(), 0, 8000, flicker);
  assert.equal(state.status, 'occupied');
});

test('one alarm per visit; "U kujdesa" silences it until they leave', () => {
  let { state, alerts } = run(initialState(), 0, 40000, person);
  assert.equal(alerts, 1); assert.equal(state.status, 'attention');
  state = serve(state);
  ({ state, alerts } = run(state, 40250, 90000, person));
  assert.equal(alerts, 0); assert.equal(state.status, 'served');
  ({ state } = run(state, 90250, 110000, nobody));
  assert.equal(state.status, 'free');
  ({ alerts } = run(state, 110250, 150000, person));
  assert.equal(alerts, 1, 'the next visit gets its own alarm');
});

test('a short look away (leaning, someone walking in front) keeps the visit', () => {
  let { state } = run(initialState(), 0, 20000, person);
  ({ state } = run(state, 20250, 26000, nobody));
  assert.equal(state.status, 'occupied');
});

test('glasses left behind: "to clean" until they go or someone confirms it', () => {
  let { state } = run(initialState(), 0, 20000, () => ({ people: 2, things: 3 }));
  ({ state } = run(state, 20250, 40000, leftovers));
  assert.equal(state.status, 'dirty');
  assert.equal(clean(state).status, 'free');
  ({ state } = run(state, 40250, 60000, nobody));
  assert.equal(state.status, 'free', 'cleared once the camera no longer sees them');
});

test('a pause in the video neither empties a table nor fires an alarm', () => {
  let { state } = run(initialState(), 0, 10000, person);
  const r = observe(state, nobody(), 200000, 30000);
  assert.equal(r.state.status, 'occupied'); assert.equal(r.alert, false);
});

test('one person counts for one zone only; outside every zone counts for none', () => {
  const zones = [{ x: 0, y: 0, w: 0.8, h: 1 }, { x: 0.2, y: 0, w: 0.4, h: 1 }];
  assert.deepEqual(assign(zones, [{ x: 0.3, y: 0.1, w: 0.1, h: 0.5 }]), [0, 1]);
  assert.deepEqual(assign(zones, [{ x: 0.9, y: 0.1, w: 0.05, h: 0.5 }]), [0, 0]);
});

import { proposeTables } from '../public/vision/state.js';
const box = (label, x, y, w, h, score = 0.5) => ({ label, x, y, w, h, score });
test('tables are found with their chairs; a lone false box in one frame is dropped', () => {
  const frame = [
    box('dining table', 0.1, 0.5, 0.2, 0.15), box('chair', 0.05, 0.5, 0.06, 0.15), box('chair', 0.3, 0.52, 0.06, 0.15),
    box('dining table', 0.6, 0.6, 0.2, 0.15), box('chair', 0.82, 0.6, 0.06, 0.15),
  ];
  const zones = proposeTables([frame, frame, [...frame, box('dining table', 0.4, 0.1, 0.1, 0.1, 0.9)]]);
  assert.equal(zones.length, 2);
  assert.ok(zones[0].x < 0.06 && zones[0].x + zones[0].w > 0.35, 'the first table takes both its chairs');
  assert.ok(zones[1].x + zones[1].w > 0.87, 'the second table takes its chair');
});
test('chairs huddled with no table seen become a table; a single stray chair does not', () => {
  const frame = [box('chair', 0.4, 0.4, 0.06, 0.15), box('chair', 0.5, 0.42, 0.06, 0.15), box('chair', 0.9, 0.1, 0.05, 0.1)];
  const zones = proposeTables([frame, frame]);
  assert.equal(zones.length, 1);
  assert.ok(zones[0].x < 0.4 && zones[0].x + zones[0].w > 0.56);
});
test('a "table" as big as the room is ignored; two boxes for one table make one zone', () => {
  const frame = [box('dining table', 0, 0.3, 1, 0.7), box('dining table', 0.3, 0.5, 0.2, 0.2), box('dining table', 0.32, 0.52, 0.2, 0.2)];
  assert.equal(proposeTables([frame]).length, 1);
});
test('a box around a whole row of tables gives way to the tables inside it', () => {
  const frame = [
    box('dining table', 0.1, 0.5, 0.15, 0.12), box('dining table', 0.35, 0.5, 0.15, 0.12),
    box('dining table', 0.05, 0.45, 0.5, 0.25), // the row, seen as one
  ];
  const zones = proposeTables([frame]);
  assert.equal(zones.length, 2);
  assert.ok(zones.every((z) => z.w < 0.25));
});

test('duplicate detections in one frame cannot confirm a table across a scan', () => {
  const t = box('dining table', 0.2, 0.4, 0.2, 0.15);
  assert.deepEqual(proposeTables([[t, t, t, t], [], [], [], [], []]), []);
  assert.equal(proposeTables([[t, t], [t], [t], [], [], []]).length, 1);
});

test('a chair between tables belongs to the nearest table regardless of confidence order', () => {
  const left = box('dining table', 0.1, 0.4, 0.2, 0.15, 0.9);
  const right = box('dining table', 0.4, 0.4, 0.2, 0.15, 0.8);
  const chair = box('chair', 0.37, 0.43, 0.04, 0.1);
  const zones = proposeTables([[left, right, chair], [left, right, chair]]);
  assert.equal(zones.length, 2);
  assert.ok(zones[0].x + zones[0].w < 0.35, 'left table must not steal the chair');
  assert.ok(zones[1].x < chair.x, 'right table includes the chair');
  const swapped = [{ ...left, score: 0.8 }, { ...right, score: 0.9 }, chair];
  assert.deepEqual(proposeTables([swapped, swapped]), zones);
});

test('a long row of chairs does not become one giant table by chaining neighbours', () => {
  const frame = [0.1, 0.22, 0.34, 0.46, 0.58, 0.7].map((x) => box('chair', x, 0.4, 0.05, 0.1));
  const zones = proposeTables([frame, frame]);
  assert.equal(zones.length, 3);
  assert.ok(zones.every((z) => z.w < 0.25));
});

test('a partially overlapping person counts once, while nearby people and objects do not', () => {
  const zones = [{ x: 0.2, y: 0.5, w: 0.3, h: 0.3 }, { x: 0.4, y: 0.5, w: 0.3, h: 0.3 }];
  const seated = box('person', 0.3, 0.2, 0.15, 0.5);
  assert.deepEqual(assign(zones, [seated]), [1, 0]);
  assert.deepEqual(assign(zones, [{ ...seated, label: 'bottle' }]), [0, 0]);
  assert.deepEqual(assign(zones, [{ ...seated, y: 0.05 }]), [0, 0]);
});
