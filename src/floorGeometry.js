// Floor-plan geometry shared by the browser (FloorPlan.jsx) and the server
// (new tables' first free spot), so both agree on where a table sits.
//
// The room is a lattice of GRID_COLS x GRID_ROWS square cells (on a 16:10 canvas).
// A table occupies a whole block of cells (1-3 each way). Its body fills FILL of that
// block and its chairs the rest, so tables in different cells can never touch —
// collisions are simply two tables claiming the same cell.
export const GRID_COLS = 8;
export const GRID_ROWS = 5;
export const CELL_W = 100 / GRID_COLS;
export const CELL_H = 100 / GRID_ROWS;
export const MAX_SPAN = 3;
const FILL = 0.7;
const BAR_HEIGHT = 0.34;

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
// Stored width/height (percent of the canvas) -> whole cells.
const toCells = (size, cell) => clamp(Math.round(size / cell + (1 - FILL)), 1, MAX_SPAN);

export function spanOf(t) {
  return { cols: toCells(t.width, CELL_W), rows: t.shape === "Bar" ? 1 : toCells(t.height, CELL_H) };
}
export function sizeFor(shape, cols, rows) {
  return {
    width: (cols - (1 - FILL)) * CELL_W,
    height: shape === "Bar" ? BAR_HEIGHT * CELL_H : (rows - (1 - FILL)) * CELL_H,
  };
}
// A table turned sideways covers its block the other way round.
const sideways = (rotation = 0) => {
  const r = ((rotation % 180) + 180) % 180;
  return r > 45 && r < 135;
};
export function footprint(t) {
  const { cols, rows } = spanOf(t);
  return sideways(t.rotation) ? { cols: rows, rows: cols } : { cols, rows };
}
// The block of cells a table occupies, nearest to where it's stored.
export function cellsOf(t, at = t) {
  const { cols, rows } = footprint(t);
  return {
    left: clamp(Math.round(at.posX / CELL_W - cols / 2), 0, GRID_COLS - cols),
    top: clamp(Math.round(at.posY / CELL_H - rows / 2), 0, GRID_ROWS - rows),
    cols,
    rows,
  };
}
export const centerOf = ({ left, top, cols, rows }) => ({
  posX: (left + cols / 2) * CELL_W,
  posY: (top + rows / 2) * CELL_H,
});
const intersects = (a, b) =>
  a.left < b.left + b.cols && b.left < a.left + a.cols && a.top < b.top + b.rows && b.top < a.top + a.rows;
export const fits = (block, taken) =>
  block.left >= 0 &&
  block.top >= 0 &&
  block.left + block.cols <= GRID_COLS &&
  block.top + block.rows <= GRID_ROWS &&
  !taken.some((b) => intersects(block, b));

// A table's space on the floor, in percent of the room: its footprint of cells around its
// centre, wherever that centre is. Tables move freely (no snapping to cells); two tables never
// share any of this space, which keeps a gap between them for a finger.
export function rectOf(t, at = t) {
  const { cols, rows } = footprint(t);
  return { x: at.posX - (cols * CELL_W) / 2, y: at.posY - (rows * CELL_H) / 2, w: cols * CELL_W, h: rows * CELL_H };
}
const EPS = 0.01;
const overlaps = (a, b) => a.x < b.x + b.w - EPS && b.x < a.x + a.w - EPS && a.y < b.y + b.h - EPS && b.y < a.y + a.h - EPS;
export const rectFits = (r, taken) =>
  r.x >= -EPS && r.y >= -EPS && r.x + r.w <= 100 + EPS && r.y + r.h <= 100 + EPS && !taken.some((b) => overlaps(r, b));
// What an object (FloorObjects.jsx: centre x, y and size w, h in percent, turned r degrees)
// covers on the floor, turned: in percent of the room, which is 1.6 times as wide as it is deep.
export function objectRect(o) {
  const a = ((o.r || 0) * Math.PI) / 180, c = Math.abs(Math.cos(a)), s = Math.abs(Math.sin(a));
  const W = o.w * 1.6, H = o.h;
  const w = (W * c + H * s) / 1.6, h = W * s + H * c;
  return { x: o.x - w / 2, y: o.y - h / 2, w, h };
}
// The objects a table can't stand on or under, as spaces to keep clear like other tables'.
// A table's body (top and chairs) must stay off them, while the strip of floor round it may
// reach over (so a table can stand against a wall): so each object counts as its box less that
// strip, which comes out "negative" for a thin wall; the overlap test still holds for it.
// Rugs lie under tables: they don't count.
export function objectSpaces(objects = []) {
  const mx = ((1 - FILL) / 2) * CELL_W, my = ((1 - FILL) / 2) * CELL_H;
  return objects.filter((o) => o.kind !== "rug").map((o) => {
    const r = objectRect(o);
    return { x: r.x + mx, y: r.y + my, w: r.w - 2 * mx, h: r.h - 2 * my };
  });
}
// The free place nearest to where a table was let go (a quarter of a cell at a time, within
// a cell of it), so a table dropped onto another or onto an object settles right beside it.
export function nearestFree(t, at, taken) {
  const { cols, rows } = footprint(t);
  const hw = (cols * CELL_W) / 2, hh = (rows * CELL_H) / 2;
  const sx = CELL_W / 4, sy = CELL_H / 4;
  let best = null, bestDistance = CELL_H + EPS;
  for (let dy = -4; dy <= 4; dy++)
    for (let dx = -4; dx <= 4; dx++) {
      const p = { posX: clamp(at.posX + dx * sx, hw, 100 - hw), posY: clamp(at.posY + dy * sy, hh, 100 - hh) };
      const distance = Math.hypot((p.posX - at.posX) * 1.6, p.posY - at.posY);
      if (distance < bestDistance && rectFits(rectOf(t, p), taken)) (bestDistance = distance), (best = p);
    }
  return best;
}
// The nearest centre that keeps a table of this footprint inside the room.
export function inRoom(t, at) {
  const { cols, rows } = footprint(t);
  const hw = (cols * CELL_W) / 2, hh = (rows * CELL_H) / 2;
  return { posX: clamp(at.posX, hw, 100 - hw), posY: clamp(at.posY, hh, 100 - hh) };
}
// The first free block of cells (reading order) for this table, among tables placed anywhere:
// its centre, or null if the room is full.
export function openSpot(t, taken) {
  const { cols, rows } = footprint(t);
  for (let top = 0; top + rows <= GRID_ROWS; top++)
    for (let left = 0; left + cols <= GRID_COLS; left++) {
      const at = centerOf({ left, top, cols, rows });
      if (rectFits(rectOf(t, at), taken)) return at;
    }
  return null;
}

// First free block (reading order) for a table of this footprint, or null if the room is full.
export function freeSpot({ cols, rows }, taken) {
  for (let top = 0; top + rows <= GRID_ROWS; top++)
    for (let left = 0; left + cols <= GRID_COLS; left++)
      if (fits({ left, top, cols, rows }, taken)) return { left, top, cols, rows };
  return null;
}
// Pairs of tables whose spaces overlap.
export function collisions(tables) {
  const rects = tables.map((t) => ({ id: t.id, ...rectOf(t) }));
  const pairs = [];
  for (let i = 0; i < rects.length; i++)
    for (let j = i + 1; j < rects.length; j++)
      if (overlaps(rects[i], rects[j])) pairs.push([rects[i].id, rects[j].id]);
  return pairs;
}
// Tidy the room: keep every table's size and turn, keep tables that already sit on a
// free block where they are, and move only the ones that clash into the first free block.
// Returns { id: {posX, posY, width, height} } for tables whose layout changes.
export function arrange(tables) {
  const taken = [];
  const moves = {};
  const clean = (t) => ({ ...sizeFor(t.shape, spanOf(t).cols, spanOf(t).rows) });
  const pending = [];
  for (const t of [...tables].sort((a, b) => a.id - b.id)) {
    const rect = rectOf(t);
    if (rectFits(rect, taken)) taken.push(rect);
    else pending.push(t);
  }
  for (const t of pending) {
    const at = openSpot(t, taken);
    if (!at) continue;
    taken.push(rectOf(t, at));
    moves[t.id] = { ...at, ...clean(t) };
  }
  return moves;
}

// The room's inside on screen (inside its wall border), the box every percent is measured in.
export function roomBox(plan) {
  const r = plan.getBoundingClientRect();
  return { left: r.left + plan.clientLeft, top: r.top + plan.clientTop, width: plan.clientWidth, height: plan.clientHeight };
}

// "Ndrysho vendosjen": the tables set over the whole room in a tidy pattern, by their number,
// each keeping its size and turn; every press (variant 0, 1, 2…) gives the next pattern:
// rows, rows offset like a chessboard, along the walls, longer rows. Each table lands on the
// free block nearest its spot in the pattern. Same tables and variant, same layout.
// Returns { id: {posX, posY} }; a table with no block left keeps its place.
export const LAYOUTS = 4;
function targets(n, variant) {
  const base = Math.min(GRID_COLS, Math.ceil(Math.sqrt((n * GRID_COLS) / GRID_ROWS)));
  if (variant === 2 && n > 3) {
    // Along the walls: evenly round a ring inside the room, the middle left free.
    const [x0, x1, y0, y1] = [8, 92, 12, 88];
    const w = (x1 - x0) * 1.6, h = y1 - y0, length = 2 * (w + h);
    return Array.from({ length: n }, (_, i) => {
      let d = ((i + 0.5) * length) / n;
      if (d < w) return { posX: x0 + d / 1.6, posY: y0 };
      if ((d -= w) < h) return { posX: x1, posY: y0 + d };
      if ((d -= h) < w) return { posX: x1 - d / 1.6, posY: y1 };
      return { posX: x0, posY: y1 - (d - w) };
    });
  }
  // Chessboard: a row fewer along, so more rows to offset. Variant 3: longer rows, fewer of them.
  const perRow = variant === 1 ? Math.max(1, base - 1) : variant === 3 ? Math.min(GRID_COLS, base + 1) : base;
  const rowCount = Math.ceil(n / perRow);
  return Array.from({ length: n }, (_, i) => {
    const row = Math.floor(i / perRow);
    const inRow = row === rowCount - 1 ? n - row * perRow : perRow;
    const col = i - row * perRow;
    // Chessboard: every other row sits half a place further along (both kept inside the room).
    if (variant === 1) {
      const slot = 100 / (inRow + 0.5);
      return { posX: (col + (row % 2 ? 1 : 0.5)) * slot, posY: ((row + 0.5) * 100) / rowCount };
    }
    return { posX: ((col + 0.5) * 100) / inRow, posY: ((row + 0.5) * 100) / rowCount };
  });
}
// blocked: spaces no table may take (objectSpaces).
export function spread(tables, variant = 0, blocked = []) {
  const list = [...tables].sort((a, b) => (a.number ?? a.id) - (b.number ?? b.id));
  const spots = targets(list.length, ((variant % LAYOUTS) + LAYOUTS) % LAYOUTS);
  const taken = [...blocked];
  const moves = {};
  list.forEach((t, i) => {
    const target = spots[i];
    const { cols, rows } = footprint(t);
    let best = null;
    let bestDistance = Infinity;
    for (let top = 0; top + rows <= GRID_ROWS; top++)
      for (let left = 0; left + cols <= GRID_COLS; left++) {
        const at = centerOf({ left, top, cols, rows });
        if (!rectFits(rectOf(t, at), taken)) continue;
        // The room is 1.6 times as wide as it is deep: distances in its real proportions.
        const distance = Math.hypot((at.posX - target.posX) * 1.6, at.posY - target.posY);
        if (distance < bestDistance) (bestDistance = distance), (best = at);
      }
    if (!best) return;
    taken.push(rectOf(t, best));
    moves[t.id] = best;
  });
  return moves;
}
