import test from "node:test";
import assert from "node:assert/strict";
import { applyCommand } from "./commands.js";
import { initialState } from "../src/domain.js";
import { GRID_COLS, GRID_ROWS, arrange, cellsOf, collisions, footprint, nearestFree, objectRect, objectSpaces, openSpot, rectFits, rectOf, sizeFor, spanOf, spread } from "../src/floorGeometry.js";

const table = (id, posX, posY, shape = "Drejtkëndësh", cols = 1, rows = 1, rotation = 0) => ({
  id, posX, posY, rotation, shape, ...sizeFor(shape, cols, rows),
});

test("stored sizes read back as whole cells, including older 9%x9% tables", () => {
  assert.deepEqual(spanOf({ width: 9, height: 9, shape: "Rreth" }), { cols: 1, rows: 1 });
  assert.deepEqual(spanOf({ width: 9, height: 4, shape: "Bar" }), { cols: 1, rows: 1 });
  for (const [cols, rows] of [[1, 1], [2, 1], [3, 2]])
    assert.deepEqual(spanOf({ shape: "Oval", ...sizeFor("Oval", cols, rows) }), { cols, rows });
  // A 2x1 table turned 90° covers 1x2.
  assert.deepEqual(footprint(table(1, 50, 50, "Drejtkëndësh", 2, 1, 90)), { cols: 1, rows: 2 });
});

test("the room fills up without two tables ever sharing space, then says it is full", () => {
  let state = initialState();
  const seeded = state.tables.length;
  let full = null;
  for (let n = 0; n < GRID_COLS * GRID_ROWS && !full; n++) {
    try {
      state = applyCommand(state, "table.save", { area: "Salla", shape: n % 3 ? "Rreth" : "Bar" }).state;
    } catch (e) {
      full = e.message;
    }
  }
  assert.match(full, /Nuk ka më vend/);
  assert.ok(state.tables.length > seeded + 10, "the free space is used");
  // Every room is its own floor: tables only share space with tables of the same room.
  assert.deepEqual(collisions(state.tables.filter((t) => t.area === "Salla")), []);
  // A full Salla still leaves the other room its own floor.
  assert.ok(applyCommand(state, "table.save", { area: "Tarraca", shape: "Rreth" }).state.tables.length > state.tables.length);
});

test("auto-arrange moves only the tables that clash, onto free cells", () => {
  const tables = [
    table(1, 6.25, 10),
    table(2, 8, 12), // same cell as table 1
    table(3, 50, 50, "Oval", 2, 1),
    table(4, 50, 50), // under table 3
  ];
  assert.deepEqual(collisions(tables), [[1, 2], [3, 4]]);
  const moves = arrange(tables);
  assert.deepEqual(Object.keys(moves), ["2", "4"], "1 and 3 stay where they are");
  const after = tables.map((t) => ({ ...t, ...moves[t.id] }));
  assert.deepEqual(collisions(after), []);
  assert.deepEqual(cellsOf(after[0]), cellsOf(tables[0]));
});

test("a table can be renamed, back to its number, and two tables never share a name", () => {
  let state = initialState();
  const [a, b] = state.tables;
  state = applyCommand(state, "table.save", { id: a.id, area: a.area, label: "  VIP " }).state;
  assert.equal(state.tables.find((t) => t.id === a.id).label, "VIP");
  // Saving without a label keeps it (moving a table on the plan must not drop its name).
  state = applyCommand(state, "table.save", { id: a.id, area: a.area }).state;
  assert.equal(state.tables.find((t) => t.id === a.id).label, "VIP");
  assert.throws(() => applyCommand(state, "table.save", { id: b.id, area: b.area, label: "vip" }), /e ka tashmë/);
  assert.throws(() => applyCommand(state, "table.save", { id: b.id, area: b.area, label: "x".repeat(21) }), /20 shkronja/);
  state = applyCommand(state, "table.save", { id: a.id, area: a.area, label: "" }).state;
  assert.equal(state.tables.find((t) => t.id === a.id).label, "");
});

test("spread sets the tables over the whole room, evenly, never two in one place", () => {
  const tables = Array.from({ length: 8 }, (_, i) => table(i + 1, 6.25, 10, i > 5 ? "Drejtkëndësh" : "Katror", i > 5 ? 2 : 1, 1));
  const moves = spread(tables);
  const placed = tables.map((t) => ({ ...t, ...moves[t.id] }));
  assert.equal(Object.keys(moves).length, 8);
  assert.deepEqual(collisions(placed), []);
  // From edge to edge, top to bottom, not bunched in a corner.
  const xs = placed.map((t) => t.posX), ys = placed.map((t) => t.posY);
  assert.ok(Math.min(...xs) < 20 && Math.max(...xs) > 80, "left to right");
  assert.ok(Math.min(...ys) <= 30 && Math.max(...ys) >= 70, "top to bottom");
  assert.deepEqual(spread(tables), moves, "same tables, same layout");
  // Every press another pattern, each without two tables in one place; then round again.
  const layouts = [0, 1, 2, 3].map((v) => spread(tables, v));
  assert.equal(new Set(layouts.map((m) => JSON.stringify(m))).size, 4, "four different layouts");
  for (const m of layouts) assert.deepEqual(collisions(tables.map((t) => ({ ...t, ...m[t.id] }))), []);
  assert.deepEqual(spread(tables, 4), layouts[0]);
  // A full room still finds every table a place.
  const many = Array.from({ length: 30 }, (_, i) => table(i + 1, 50, 50));
  for (const v of [0, 1, 2, 3]) {
    const packed = spread(many, v);
    assert.equal(Object.keys(packed).length, 30);
    assert.deepEqual(collisions(many.map((t) => ({ ...t, ...packed[t.id] }))), []);
  }
});

test("deleting a room's tables frees the waiters and tills that were given it", () => {
  let state = initialState();
  const terrace = state.tables.filter((t) => t.area === "Tarraca");
  const waiter = state.waiters.find((w) => !w.deleted);
  state = { ...state, waiters: state.waiters.map((w) => (w.id === waiter.id ? { ...w, area: "Tarraca" } : w)), pointsOfSale: [{ ...state.pointsOfSale[0], areas: ["Tarraca"] }] };
  const next = applyCommand(state, "room.save", { remove: terrace.map((t) => t.id) }).state;
  assert.equal(next.tables.filter((t) => t.area === "Tarraca").length, 0);
  assert.equal(next.waiters.find((w) => w.id === waiter.id).area, null);
  assert.deepEqual(next.pointsOfSale[0].areas, []);
});

test("tables keep off the room's objects: added, tidied, dropped or saved by the server", () => {
  // A counter across the top left, a plant in the middle, a rug (tables may stand on it).
  const objects = [
    { id: "c", kind: "counter", x: 20, y: 10, w: 30, h: 12, r: 0 },
    { id: "p", kind: "plant", x: 50, y: 50, w: 5.5, h: 8.8, r: 0 },
    { id: "r", kind: "rug", x: 80, y: 70, w: 30, h: 40, r: 0 },
  ];
  const blocked = objectSpaces(objects);
  assert.equal(blocked.length, 2);
  const solid = objects.filter((o) => o.kind !== "rug").map(objectRect);
  // The table's body (its space less the strip of floor round it) never covers an object.
  const clear = (t, at = t) => {
    const r = rectOf(t, at), mx = (r.w / footprint(t).cols) * 0.15, my = (r.h / footprint(t).rows) * 0.15;
    return rectFits({ x: r.x + mx, y: r.y + my, w: r.w - 2 * mx, h: r.h - 2 * my }, solid);
  };
  const one = table(1, 50, 50, "Katror");
  const first = openSpot(one, blocked);
  assert.ok(first && clear(one, first));
  const tables = Array.from({ length: 10 }, (_, i) => table(i + 1, 50, 50, "Katror"));
  for (let v = 0; v < 4; v++) {
    const moves = spread(tables, v, blocked);
    assert.equal(Object.keys(moves).length, 10);
    for (const t of tables) assert.ok(clear(t, moves[t.id]), `layout ${v}, table ${t.id}`);
  }
  // Dropped onto the plant: it settles right beside it, within a cell.
  const beside = nearestFree(one, { posX: 50, posY: 50 }, blocked);
  assert.ok(beside && clear(one, beside) && Math.hypot((beside.posX - 50) * 1.6, beside.posY - 50) <= 20);
  // A table against the room's top wall is fine; across a wall through the room, not.
  const wall = (y) => objectSpaces([{ kind: "wall", x: 75, y, w: 25, h: 1.6, r: 0 }]);
  assert.ok(!rectFits(rectOf(one, { posX: 75, posY: 10 }), wall(10)));
  assert.ok(rectFits(rectOf(one, { posX: 75, posY: 10 }), wall(0.8)));
  // The server's new table (no place given) keeps off them too.
  let state = { ...initialState(), tables: [], floorObjects: objects };
  for (let n = 0; n < 6; n++) state = applyCommand(state, "table.save", { area: "Salla", shape: "Katror" }).state;
  for (const t of state.tables) assert.ok(clear(t), `table ${t.id}`);
});
