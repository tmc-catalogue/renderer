import { f as k, a as B, c as N, s as V } from "./index-0679d484.mjs";
import { hasFluid as v, buildFluidMeshes as C } from "./WaterMesher-7bae8255.mjs";
import "three";
import "nucleation";
function D(a, f, p, c, o, b = {}, m = [0, 0, 0]) {
  return L(f, [p, c, o], b, m, (u) => {
    var M;
    const l = a.create_lazy_chunk_iterator(16, 16, 16, "bottom_up", 0, 0, 0);
    try {
      for (; l.has_next(); ) {
        const _ = (M = l.next()) == null ? void 0 : M.blocks;
        _ && k(_, u);
      }
    } finally {
      l.free();
    }
  });
}
function E(a, f, p, c, o) {
  const { bounds: b, hiddenCells: m } = c;
  return L(f, p, { bounds: b }, o, (u) => {
    m != null && m.size ? k(a, (l, M, _, g) => {
      m.has(`${l},${M},${_}`) || u(l, M, _, g);
    }) : k(a, u);
  });
}
function L(a, [f, p, c], { bounds: o, hiddenCells: b }, [m, u, l], M) {
  const _ = a.length < 256 ? Uint8Array : a.length < 65536 ? Uint16Array : Uint32Array, g = new _(f * p * c), y = (n, t, e) => n >= 0 && t >= 0 && e >= 0 && n < f && t < p && e < c;
  M((n, t, e, s) => {
    if (s < 0 || s >= a.length || o != null && o.enabled && (n < o.min.x || t < o.min.y || e < o.min.z || n >= o.max.x || t >= o.max.y || e >= o.max.z))
      return;
    const r = n - m, i = t - u, h = e - l;
    y(r, i, h) && (g[(i * c + h) * f + r] = s + 1);
  });
  for (const n of b ?? []) {
    const [t, e, s] = n.split(",").map(Number);
    y(t - m, e - u, s - l) && (g[((e - u) * c + (s - l)) * f + (t - m)] = 0);
  }
  return (n, t, e) => y(n, t, e) && a[g[(t * c + e) * f + n] - 1] || "";
}
function j(a, f, p, c, o, b) {
  var F;
  const m = performance.now(), u = B(a.palette), l = u.map(v), M = [], _ = [];
  let g = 0;
  const y = (n, [t, e, s]) => {
    g += n.cells;
    for (const r of n.meshes)
      r.position.set(t, e, s), M.push(r);
    for (const r of n.bubbleCells)
      r.x += t, r.y += e, r.z += s, _.push(r);
  };
  if (l.some(Boolean)) {
    const n = o();
    if (b === void 0 || N(p, b)) {
      const t = D(a, u, ...p, c, f);
      y(C(t, ...p, n), f);
    } else {
      const t = /* @__PURE__ */ new Map(), e = 32, s = a.create_lazy_chunk_iterator(
        e,
        e,
        e,
        "bottom_up",
        0,
        0,
        0
      );
      try {
        for (; s.has_next(); ) {
          const r = (F = s.next()) == null ? void 0 : F.blocks;
          if (!(r != null && r.length))
            continue;
          const i = [1 / 0, 1 / 0, 1 / 0], h = [-1 / 0, -1 / 0, -1 / 0];
          if (k(r, (S, d, A, x) => {
            !l[x] || !V(S, d, A, c) || (i[0] = Math.min(i[0], S), i[1] = Math.min(i[1], d), i[2] = Math.min(i[2], A), h[0] = Math.max(h[0], S), h[1] = Math.max(h[1], d), h[2] = Math.max(h[2], A));
          }), !Number.isFinite(i[0]))
            continue;
          const I = [i[0] - 1, i[1] - 1, i[2] - 1], w = [
            h[0] - i[0] + 3,
            h[1] - i[1] + 3,
            h[2] - i[2] + 3
          ], U = a.readChunk(I, w), $ = E(U, u, w, c, I);
          y(C($, ...w, n, 1, t), I);
        }
      } finally {
        s.free();
      }
    }
  }
  return { meshes: M, cells: g, bubbleCells: _, ms: performance.now() - m };
}
export {
  j as buildSchematicFluidMeshes
};
