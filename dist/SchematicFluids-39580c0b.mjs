import { f as k, a as B, c as N, s as V } from "./index-cb108172.mjs";
import { hasFluid as v, buildFluidMeshes as C } from "./WaterMesher-01fdf214.mjs";
import "three";
import "nucleation";
function D(r, m, c, l, o, M = {}, u = [0, 0, 0]) {
  return L(m, [c, l, o], M, u, (h) => {
    var b;
    const s = r.create_lazy_chunk_iterator(
      16,
      16,
      16,
      "bottom_up",
      0,
      0,
      0,
      M.bounds
    );
    try {
      for (; s.has_next(); ) {
        const y = (b = s.next()) == null ? void 0 : b.blocks;
        y && k(y, h);
      }
    } finally {
      s.free();
    }
  });
}
function E(r, m, c, l, o) {
  const { bounds: M, hiddenCells: u } = l;
  return L(m, c, { bounds: M }, o, (h) => {
    u != null && u.size ? k(r, (s, b, y, _) => {
      u.has(`${s},${b},${y}`) || h(s, b, y, _);
    }) : k(r, h);
  });
}
function L(r, [m, c, l], { bounds: o, hiddenCells: M }, [u, h, s], b) {
  const y = r.length < 256 ? Uint8Array : r.length < 65536 ? Uint16Array : Uint32Array, _ = new y(m * c * l), g = (t, n, e) => t >= 0 && n >= 0 && e >= 0 && t < m && n < c && e < l;
  b((t, n, e, f) => {
    if (f < 0 || f >= r.length || o != null && o.enabled && (t < o.min.x || n < o.min.y || e < o.min.z || t >= o.max.x || n >= o.max.y || e >= o.max.z))
      return;
    const a = t - u, i = n - h, p = e - s;
    g(a, i, p) && (_[(i * l + p) * m + a] = f + 1);
  });
  for (const t of M ?? []) {
    const [n, e, f] = t.split(",").map(Number);
    g(n - u, e - h, f - s) && (_[((e - h) * l + (f - s)) * m + (n - u)] = 0);
  }
  return (t, n, e) => g(t, n, e) && r[_[(n * l + e) * m + t] - 1] || "";
}
function j(r, m, c, l, o, M) {
  var F;
  const u = performance.now(), h = B(r.palette), s = h.map(v), b = [], y = [];
  let _ = 0;
  const g = (t, [n, e, f]) => {
    _ += t.cells;
    for (const a of t.meshes)
      a.position.set(n, e, f), b.push(a);
    for (const a of t.bubbleCells)
      a.x += n, a.y += e, a.z += f, y.push(a);
  };
  if (M !== 0 && c.every((t) => t > 0) && s.some(Boolean)) {
    const t = o();
    if (N(c, M ?? c[0] * c[1] * c[2])) {
      const n = D(r, h, ...c, l, m);
      g(C(n, ...c, t), m);
    } else {
      const n = /* @__PURE__ */ new Map(), e = 32, f = r.create_lazy_chunk_iterator(
        e,
        e,
        e,
        "bottom_up",
        0,
        0,
        0,
        l.bounds
      );
      try {
        for (; f.has_next(); ) {
          const a = (F = f.next()) == null ? void 0 : F.blocks;
          if (!(a != null && a.length))
            continue;
          const i = [1 / 0, 1 / 0, 1 / 0], p = [-1 / 0, -1 / 0, -1 / 0];
          if (k(a, (S, d, A, x) => {
            !s[x] || !V(S, d, A, l) || (i[0] = Math.min(i[0], S), i[1] = Math.min(i[1], d), i[2] = Math.min(i[2], A), p[0] = Math.max(p[0], S), p[1] = Math.max(p[1], d), p[2] = Math.max(p[2], A));
          }), !Number.isFinite(i[0]))
            continue;
          const I = [i[0] - 1, i[1] - 1, i[2] - 1], w = [
            p[0] - i[0] + 3,
            p[1] - i[1] + 3,
            p[2] - i[2] + 3
          ], U = r.readChunk(I, w), $ = E(U, h, w, l, I);
          g(C($, ...w, t, 1, n), I);
        }
      } finally {
        f.free();
      }
    }
  }
  return { meshes: b, cells: _, bubbleCells: y, ms: performance.now() - u };
}
export {
  j as buildSchematicFluidMeshes
};
