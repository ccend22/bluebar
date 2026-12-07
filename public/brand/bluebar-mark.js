// BlueBar mark — single source of geometry. Units: 1 = bar width = gap (BlueSquare's rhythm).
// Defined on bar centrelines, drawn as one filled outline; viewBox is in units, so it scales without rounding drift.

export const COLORS = { light: "#4a86d4", navy: "#0d1b3e", app: "#0867c9", white: "#ffffff" };

const R = 0.75;   // centreline corner radius → outer 1.25u, inner 0.25u: concentric corners
const T = 0.32;   // terminal radius, BlueSquare's soft-cornered bar ends

// Full mark, 9×9 grid. Stem → bowl → turns back inside itself (BlueSquare's nested corner).
// line: centreline; capStart/capEnd: terminal corner radius (0 = square, for an end buried in the stem).
const FULL = { size: 9, line: [[0, 0], [0, 8], [8, 8], [8, 4], [2, 4], [2, 6], [6, 6]], capStart: T, capEnd: T, bars: [[4, 8, 0], [4, 8, 2]] };
// Small-size mark (≤ 32 px), 5×5 grid: closed bowl, one navy bar. Same idea, fewer lines.
const SMALL = { size: 5, line: [[0, 0], [0, 4], [4, 4], [4, 2], [0.25, 2]], capStart: T, capEnd: 0, bars: [[2, 4, 0]] };

const dir = (a, b) => [Math.sign(b[0] - a[0]), Math.sign(b[1] - a[1])];
const left = ([dx, dy]) => [dy, -dx];                    // left-hand normal in y-down space
const add = (p, ...vs) => vs.reduce(([x, y], [k, [vx, vy]]) => [x + k * vx, y + k * vy], p);
const same = (a, b) => a[0] === b[0] && a[1] === b[1];

// Outline of a 1-unit-wide stroke along an orthogonal polyline, as one closed polygon of
// [point, filletRadius]. One filled path, so no seams where a cap meets the line.
function outline({ line: P, capStart, capEnd }) {
  const n = P.length, L = [], Rt = [];
  const d0 = dir(P[0], P[1]), dn = dir(P[n - 2], P[n - 1]);
  for (let i = 1; i < n - 1; i++) {
    const din = dir(P[i - 1], P[i]), dout = dir(P[i], P[i + 1]), nin = left(din), nout = left(dout);
    const turnsLeft = same(dout, nin);
    L.push([add(P[i], [.5, nin], [.5, nout]), turnsLeft ? R - .5 : R + .5]);
    Rt.push([add(P[i], [-.5, nin], [-.5, nout]), turnsLeft ? R + .5 : R - .5]);
  }
  return [
    [add(P[0], [-.5, d0], [.5, left(d0)]), capStart], ...L,
    [add(P[n - 1], [.5, dn], [.5, left(dn)]), capEnd], [add(P[n - 1], [.5, dn], [-.5, left(dn)]), capEnd],
    ...Rt.reverse(), [add(P[0], [-.5, d0], [-.5, left(d0)]), capStart],
  ];
}

const f = v => +v.toFixed(4);
function filleted(poly) {
  let d = "";
  poly.forEach(([v, r], i) => {
    const prev = poly[(i - 1 + poly.length) % poly.length][0], next = poly[(i + 1) % poly.length][0];
    const din = dir(prev, v), dout = dir(v, next), sweep = din[0] * dout[1] - din[1] * dout[0] > 0 ? 1 : 0;
    const a = add(v, [-r, din]), b = add(v, [r, dout]);
    d += `${i ? "L" : "M"}${f(a[0])} ${f(a[1])}` + (r ? `A${r} ${r} 0 0 ${sweep} ${f(b[0])} ${f(b[1])}` : "");
  });
  return d + "Z";
}

// Returns inner SVG markup in unit space plus the viewBox. light/navy: fill colours.
export const SIMPLE = {
  // closed bowl, two navy bars (9×9): the full mark without the inner turn
  two: { size: 9, line: [[0, 0], [0, 8], [8, 8], [8, 4], [0.25, 4]], capStart: T, capEnd: 0, bars: [[3, 8, 0], [3, 8, 2]] },
  // closed bowl, one navy bar (7×7)
  one: { size: 7, line: [[0, 0], [0, 6], [6, 6], [6, 2], [0.25, 2]], capStart: T, capEnd: 0, bars: [[2, 6, 0]] },
};
// Premium refinements of the spiral b: round terminals everywhere (barR = cap = 0.5).
export const PREMIUM = {
  nine: { size: 9, line: [[0, 0], [0, 8], [8, 8], [8, 4], [2, 4], [2, 6], [6, 6]], capStart: .5, capEnd: .5, barR: .5, bars: [[4, 8, 0], [4, 8, 2]] },
  nineOne: { size: 9, line: [[0, 0], [0, 8], [8, 8], [8, 4], [2, 4], [2, 6], [6, 6]], capStart: .5, capEnd: .5, barR: .5, bars: [[4, 8, 1]] },
  seven: { size: 7, line: [[0, 0], [0, 6], [6, 6], [6, 2], [2, 2], [2, 4], [4, 4]], capStart: .5, capEnd: .5, barR: .5, bars: [[3, 6, 0]] },
};
export function mark({ small = false, geo, light = COLORS.light, navy = COLORS.navy } = {}) {
  const g = geo || (small ? SMALL : FULL);
  const body = `<path d="${filleted(outline(g))}" fill="${light}"/>` +
    g.bars.map(([c1, c2, r]) => `<rect x="${c1 - .5}" y="${r - .5}" width="${c2 - c1 + 1}" height="1" rx="${g.barR ?? T}" fill="${navy}"/>`).join("");
  return { body, size: g.size, viewBox: `-0.5 -0.5 ${g.size} ${g.size}` };
}

export function markSVG(opts = {}, attrs = "") {
  const m = mark(opts);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${m.viewBox}" ${attrs}>${m.body}</svg>`;
}

// App icon, 1024 full-bleed (the OS applies its own squircle mask). Mark spans 60% of the canvas.
export function iconSVG({ bg = COLORS.app, light = COLORS.white, navy = COLORS.navy, small = false, geo, mask = false } = {}) {
  const m = mark({ small, geo, light, navy }), s = 1024 * 0.6 / m.size, o = (1024 - m.size * s) / 2;
  const shape = mask ? `<rect width="1024" height="1024" rx="229.4" fill="${bg}"/>` : `<rect width="1024" height="1024" fill="${bg}"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">${shape}<g transform="translate(${o + s / 2} ${o + s / 2}) scale(${s})">${m.body}</g></svg>`;
}
