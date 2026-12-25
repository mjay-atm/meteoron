/** Areas of a grid that reach a level, as SVG paths. */

/**
 * v: nx * ny values, row by row; the outermost rows and columns must lie below the level, so that every outline closes.
 * options:
 *   steps      true when the values are classes: the outline then runs halfway between two points of different classes.
 *              Otherwise it runs where the value between them, interpolated linearly, equals the level.
 *   smooth     rounds of averaging each corner with its neighbours, to round off the stairs of the grid
 *   minArea    outlines around a smaller area are left out, in grid cells
 *   tolerance  how far the simplified outline may be off, in grid cells
 *   scale      path units per grid cell
 * -> path with relative coordinates, to be filled with the even-odd rule; "" when the level is not reached
 */
export function outline(v, nx, ny, level, { steps = false, smooth = 0, minArea = 0, tolerance = 0, scale = 1 } = {}) {
  // Each side between two neighbouring points has a number: 2 * point for the side to the right, 2 * point + 1 for the side downwards.
  // next: from the side where an outline enters a cell to the side where it leaves
  const next = new Int32Array(nx * ny * 2).fill(-1), starts = [];
  const link = (from, to) => { next[from] = to; starts.push(from); };
  for (let y = 0; y < ny - 1; y++) for (let x = 0, p = y * nx; x < nx - 1; x++, p++) {
    const a = v[p] >= level, b = v[p + 1] >= level, c = v[p + nx + 1] >= level, d = v[p + nx] >= level;
    if (a === b && b === c && c === d) continue;
    const top = 2 * p, right = 2 * (p + 1) + 1, bottom = 2 * (p + nx), left = 2 * p + 1;
    if (a === c && b === d) { // two corners across: joined through the middle when the mean reaches the level
      const joined = (v[p] + v[p + 1] + v[p + nx] + v[p + nx + 1]) / 4 >= level;
      if (a) { link(top, joined ? right : left); link(bottom, joined ? left : right); }
      else { link(right, joined ? bottom : top); link(left, joined ? top : bottom); }
      continue;
    }
    // Going round the cell clockwise, the outline starts where the area is left and ends where it is entered
    const from = a && !b ? top : b && !c ? right : c && !d ? bottom : left;
    const to = !a && b ? top : !b && c ? right : !c && d ? bottom : left;
    link(from, to);
  }

  const point = (side) => {
    const p = side >> 1, x = p % nx, y = (p - x) / nx, down = side & 1, v0 = v[p], v1 = v[down ? p + nx : p + 1];
    const t = steps ? 0.5 : (level - v0) / (v1 - v0);
    return down ? [x, y + t] : [x + t, y];
  };
  let path = "";
  for (const first of starts) {
    if (next[first] < 0) continue; // already part of an outline
    let ring = [];
    for (let s = first; next[s] >= 0;) { ring.push(point(s)); const n = next[s]; next[s] = -1; s = n; }
    if (minArea && area(ring) < minArea) continue;
    // Averaging would shrink a very small ring to nothing
    if (ring.length >= 12) for (let i = 0; i < smooth; i++) ring = soften(ring);
    path += ringPath(tolerance ? simplify(ring, tolerance) : ring, scale);
  }
  return path;
}

function area(ring) {
  let s = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) s += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  return Math.abs(s / 2);
}

function soften(ring) {
  const n = ring.length;
  return ring.map((p, i) => { const a = ring[(i || n) - 1], b = ring[(i + 1) % n]; return [(a[0] + 2 * p[0] + b[0]) / 4, (a[1] + 2 * p[1] + b[1]) / 4]; });
}

/** Leaves out points that lie within the tolerance of the line between the points kept (Douglas-Peucker) */
function simplify(ring, tolerance) {
  let far = 0, most = -1;
  ring.forEach((p, i) => { const d = Math.hypot(p[0] - ring[0][0], p[1] - ring[0][1]); if (d > most) { most = d; far = i; } });
  const pts = [...ring, ring[0]], keep = new Set([0, far]), stack = [[0, far], [far, ring.length]];
  while (stack.length) {
    const [i, j] = stack.pop(), [x0, y0] = pts[i], dx = pts[j][0] - x0, dy = pts[j][1] - y0, len = Math.hypot(dx, dy);
    let worst = tolerance, at = -1;
    for (let k = i + 1; k < j; k++) {
      const ex = pts[k][0] - x0, ey = pts[k][1] - y0, off = len ? Math.abs(ex * dy - ey * dx) / len : Math.hypot(ex, ey);
      if (off > worst) { worst = off; at = k; }
    }
    if (at > 0) { keep.add(at); stack.push([i, at], [at, j]); }
  }
  return ring.filter((_, i) => keep.has(i));
}

function ringPath(ring, scale) {
  let x = 0, y = 0, out = "";
  ring.forEach((p, i) => {
    const X = Math.round(p[0] * scale), Y = Math.round(p[1] * scale);
    if (i && X === x && Y === y) return;
    out += i ? `${out.endsWith("l") ? "" : " "}${X - x} ${Y - y}` : `M${X} ${Y}l`;
    x = X; y = Y;
  });
  return out.endsWith("l") ? "" : out + "z";
}
