// Spine outlines on a shelf photo: convex quadrilaterals in fractions of the photo (from
// scripts/spots-from-yolo.js, shared with scripts/recut-spines.js).
// Convex polygons (fractions of the photo; x scaled by the photo's width/height ratio)
const area = (p) => Math.abs(p.reduce((a, [x, y], k) => { const [x2, y2] = p[(k + 1) % p.length]; return a + x * y2 - x2 * y; }, 0)) / 2;
const ccw = (p) => (p.reduce((a, [x, y], k) => { const [x2, y2] = p[(k + 1) % p.length]; return a + x * y2 - x2 * y; }, 0) < 0 ? [...p].reverse() : p);
function clip(subject, clipper) { // Sutherland–Hodgman, both convex and counter-clockwise
  let out = subject;
  for (let k = 0; k < clipper.length && out.length; k++) {
    const [a, b] = [clipper[k], clipper[(k + 1) % clipper.length]];
    const inside = ([x, y]) => (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]) >= 0;
    const cross = (p, r) => {
      const [x1, y1, x2, y2, x3, y3, x4, y4] = [...p, ...r, ...a, ...b];
      const d = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4);
      const t = ((x1 - x3) * (y3 - y4) - (y1 - y3) * (x3 - x4)) / d;
      return [x1 + t * (x2 - x1), y1 + t * (y2 - y1)];
    };
    const input = out; out = [];
    for (let i = 0; i < input.length; i++) {
      const [p, r] = [input[i], input[(i + 1) % input.length]];
      if (inside(r)) { if (!inside(p)) out.push(cross(p, r)); out.push(r); } else if (inside(p)) out.push(cross(p, r));
    }
  }
  return out;
}
export function iou(a, b, aspect = 1) {
  const s = (p) => ccw(p.map(([x, y]) => [x * aspect, y]));
  const [A, B] = [s(a), s(b)];
  const i = clip(A, B); const inter = i.length > 2 ? area(i) : 0;
  return inter / (area(A) + area(B) - inter || 1);
}
// The long side of a quadrilateral, in the photo's proportions.
export const length = (p, aspect) => Math.max(...[0, 1].map((k) => Math.hypot((p[k + 1][0] - p[k][0]) * aspect, p[k + 1][1] - p[k][1])));
