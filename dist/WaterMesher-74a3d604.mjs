var Ie = Object.defineProperty;
var We = (s, e, n) => e in s ? Ie(s, e, { enumerable: !0, configurable: !0, writable: !0, value: n }) : s[e] = n;
var P = (s, e, n) => (We(s, typeof e != "symbol" ? e + "" : e, n), n);
import * as T from "three";
import { i as Ne, W as He, h as Re, b as pe } from "./index-0ec05cf0.mjs";
import "nucleation";
const qe = (
  /* glsl */
  `
in float aFace;
in float aTexture;
out vec2 vUv;
flat out int vFace;
flat out int vTexture;
void main() {
  vUv = uv;
  vFace = int(aFace + 0.5);
  vTexture = int(aTexture + 0.5);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`
), Ge = (
  /* glsl */
  `
precision highp float;
precision highp int;
precision highp sampler2DArray;
uniform sampler2DArray uTex;
uniform sampler2DArray uFlowTex;
uniform sampler2DArray uOverlayTex;
uniform vec3 uStillFrame;
uniform vec3 uFlowFrame;
uniform vec3 uOverlayFrame;
uniform float uHasTex;
uniform vec3 uTint;
uniform float uAlpha;
uniform bool uOpaque;
in vec2 vUv;
flat in int vFace;
flat in int vTexture;
layout(location = 0) out vec4 fragColor;

vec4 sampleFrame(sampler2DArray tex, vec3 frame, vec2 dx, vec2 dy) {
  vec4 color = textureGrad(tex, vec3(vUv, frame.x), dx, dy);
  if (frame.z > 0.0) {
    // Sprite interpolation retains the current frame's alpha, as in the game.
    color.rgb = mix(color.rgb, textureGrad(tex, vec3(vUv, frame.y), dx, dy).rgb, frame.z);
  }
  return color;
}
void main() {
  vec2 dx = dFdx(vUv), dy = dFdy(vUv);
  vec4 color = vec4(uTint * 0.6, 0.706);
  if (uHasTex > 0.5) {
    if (vTexture == 2) color = sampleFrame(uOverlayTex, uOverlayFrame, dx, dy);
    else if (vTexture == 1) color = sampleFrame(uFlowTex, uFlowFrame, dx, dy);
    else color = sampleFrame(uTex, uStillFrame, dx, dy);
  }
  // Overlay faces against transparent blocks have no reverse face in vanilla.
  if (vTexture == 2 && !gl_FrontFacing) discard;
  float shade = vFace == 0 ? 1.0 : (vFace == 1 ? 0.5 : (vFace <= 3 ? 0.8 : 0.6));
  fragColor = vec4(color.rgb * shade, (uOpaque ? 1.0 : color.a) * uAlpha);
}
`
), te = 0, $ = 1, Me = 2, Ae = ["water", "water", "lava"], Ve = /^(air|cave_air|void_air)$|glass|pane|bars|leaves|slab|stairs|fence|wall|torch|sign|button|pressure_plate|rail|carpet|trapdoor|door|chain|lantern|flower|grass|fern|sapling|kelp|seagrass|lily_pad|vine|ladder|scaffolding|cobweb|banner|candle|coral|pickle|bamboo|cactus|sugar_cane|bubble_column|campfire|hopper|cauldron|anvil|head|skull|pot|bed$|bell|lever|tripwire|redstone_wire|repeater|comparator|mushroom$|tulip|rose|dandelion|orchid|poppy|lilac|peony|azalea|dripleaf|moss_carpet|sculk_vein|amethyst_cluster|bud$|frogspawn|hanging_roots|spore_blossom|pointed_dripstone|end_rod|brewing_stand|enchanting_table|conduit|chest|shulker_box|cocoa|wheat|carrots|potatoes|beetroots|nether_wart|stem|ice$|slime_block|honey_block|daylight_detector|lectern|stonecutter|grindstone|composter|barrel|snow$|shelf$|dried_ghast|sulfur_spike|resin_clump|pale_hanging_moss|bush$|leaf_litter|copper_golem_statue$/;
function Oe(s) {
  const e = s.indexOf("level=");
  if (e < 0)
    return 0;
  let n = 0, i = e + 6;
  for (; i < s.length; ) {
    const y = s.charCodeAt(i);
    if (y < 48 || y > 57)
      break;
    n = n * 10 + (y - 48), i++;
  }
  return n > 15 ? 15 : n;
}
const Ke = /* @__PURE__ */ new Set([
  "bubble_column",
  "kelp",
  "kelp_plant",
  "seagrass",
  "tall_seagrass"
]);
function De(s) {
  if (!s)
    return 0;
  let e = s, n = "";
  const i = s.indexOf("[");
  if (i >= 0 && (e = s.slice(0, i), n = s.slice(i + 1, s.length - 1)), e.startsWith("minecraft:") && (e = e.slice(10)), e === "water" || e === "flowing_water")
    return $ | Oe(n) << 2;
  if (e === "lava" || e === "flowing_lava")
    return Me | Oe(n) << 2;
  if (e === "bubble_column")
    return $ | 512 | (n.includes("drag=true") ? 1024 : 0);
  if (n.indexOf("waterlogged=true") >= 0 || Ke.has(e))
    return $;
  const y = /^(?:glass|tinted_glass|.*_stained_glass|ice|frosted_ice|.*_leaves)$/.test(e);
  return (!(e === "packed_ice" || e === "blue_ice" || e === "grass_block") && Ve.test(e) ? 0 : 256) | (y ? 2048 : 0);
}
function Je(s) {
  return (De(s) & 3) !== te;
}
function j(s) {
  return s >= 8 || s === 0 ? 8 / 9 : (8 - s) / 9;
}
class ee {
  constructor(e) {
    P(this, "a");
    P(this, "n", 0);
    this.a = new Float32Array(Math.max(e, 64));
  }
  ensure(e) {
    if (this.n + e <= this.a.length)
      return;
    let n = this.a.length * 2;
    for (; n < this.n + e; )
      n *= 2;
    const i = new Float32Array(n);
    i.set(this.a.subarray(0, this.n)), this.a = i;
  }
  view() {
    return this.a.subarray(0, this.n);
  }
}
class Pe {
  constructor(e) {
    P(this, "a");
    P(this, "n", 0);
    this.a = new Uint32Array(Math.max(e, 64));
  }
  ensure(e) {
    if (this.n + e <= this.a.length)
      return;
    let n = this.a.length * 2;
    for (; n < this.n + e; )
      n *= 2;
    const i = new Uint32Array(n);
    i.set(this.a.subarray(0, this.n)), this.a = i;
  }
  view() {
    return this.a.subarray(0, this.n);
  }
}
const O = 1 / 1024;
function Qe(s, e, n, i, y, c = 0, x) {
  const Le = performance.now(), ne = e * n * i, b = new Uint8Array(ne), I = new Uint8Array(ne), W = new Uint8Array(ne), me = /* @__PURE__ */ new Map(), he = [];
  let re = 0, we = !1, xe = !1, ge = !1;
  for (let u = 0; u < n; u++)
    for (let d = 0; d < i; d++) {
      const h = (u * i + d) * e;
      for (let g = 0; g < e; g++) {
        const o = s(g, u, d) || "";
        let A = me.get(o);
        A === void 0 && (A = De(o), me.set(o, A));
        const V = A & 3;
        b[h + g] = V, I[h + g] = A >> 2 & 15, W[h + g] = A >> 8 & 9, A & 2048 && (ge = !0), !(V === te || g < c || g >= e - c || u < c || u >= n - c || d < c || d >= i - c) && (A & 512 && he.push({ x: g, y: u, z: d, downward: !!(A & 1024) }), re++, V === $ ? we = !0 : xe = !0);
      }
    }
  const D = (u, d, h) => (d * i + h) * e + u, ae = (u, d, h) => u >= 0 && d >= 0 && h >= 0 && u < e && d < n && h < i, oe = (u, d, h, g) => {
    if (!ae(d, h, g))
      return 0;
    const o = D(d, h, g);
    return (b[o] & 3) === u ? h + 1 < n && (b[D(d, h + 1, g)] & 3) === u ? 1 : j(I[o]) : W[o] & 1 ? -1 : 0;
  }, be = (u) => {
    const d = u === $ && ge && (e > 16 || n > 16 || i > 16), h = d ? 8 : Math.min(Math.max(re, 1), 4096), g = () => ({
      pos: new ee(h * 3 * 4 * 3),
      face: new ee(h * 3 * 4),
      uv: new ee(h * 3 * 4 * 2),
      texture: new ee(h * 3 * 4),
      idx: new Pe(h * 3 * 6),
      vcount: 0
    });
    let o = g();
    const A = /* @__PURE__ */ new Map(), V = Math.ceil(e / 16), $e = Math.ceil(i / 16);
    let Fe = -1, U = 0, N = 0, H = 0, R = 0, _e = 0, se = 0, Te = 0;
    const X = (t, r, a) => {
      o.pos.ensure(3), o.face.ensure(1), o.uv.ensure(2), o.texture.ensure(1), o.pos.a[o.pos.n++] = t, o.pos.a[o.pos.n++] = r, o.pos.a[o.pos.n++] = a, o.face.a[o.face.n++] = U;
      const f = t - _e + 0.5, v = a - Te + 0.5;
      let p, m;
      return U <= 1 ? R === 1 ? (p = 0.5 + 0.5 * (H * (f - 0.5) - N * (v - 0.5)), m = 0.5 + 0.5 * (N * (f - 0.5) + H * (v - 0.5))) : (p = f, m = v) : (p = (U === 2 ? f : U === 3 ? 1 - f : U === 4 ? 1 - v : v) * 0.5, m = r <= se - 0.5 + O ? 0.5 : (se + 0.5 - r) * 0.5), o.uv.a[o.uv.n++] = p, o.uv.a[o.uv.n++] = m, o.texture.a[o.texture.n++] = R, o.vcount++;
    }, q = (t, r, a, f, v, p, m, F, _, G, C, B) => {
      const S = X(t, r, a), E = X(f, v, p), M = X(m, F, _), w = X(G, C, B);
      o.idx.ensure(6), o.idx.a[o.idx.n++] = S, o.idx.a[o.idx.n++] = E, o.idx.a[o.idx.n++] = M, o.idx.a[o.idx.n++] = S, o.idx.a[o.idx.n++] = M, o.idx.a[o.idx.n++] = w;
    };
    let Y = 0, K = 0;
    const Z = (t) => {
      t >= 0.8 ? (Y += t * 10, K += 10) : t >= 0 && (Y += t, K += 1);
    }, k = (t, r, a, f, v, p) => {
      const m = oe(u, t + f, r, a), F = oe(u, t, r, a + v);
      if (m >= 1 || F >= 1)
        return 1;
      if (Y = 0, K = 0, m > 0 || F > 0) {
        const _ = oe(u, t + f, r, a + v);
        if (_ >= 1)
          return 1;
        Z(_);
      }
      return Z(p), Z(m), Z(F), K > 0 ? Math.min(1, Y / K) : p;
    }, J = (t, r, a, f) => {
      if (!ae(t, r, a))
        return 0;
      const v = D(t, r, a);
      return b[v] === u ? f - j(I[v]) : b[v] !== te || W[v] & 1 ? 0 : r > 0 && b[D(t, r - 1, a)] === u ? f - j(I[D(t, r - 1, a)]) + 8 / 9 : 0;
    };
    for (let t = c; t < n - c; t++)
      for (let r = c; r < i - c; r++)
        for (let a = c; a < e - c; a++) {
          const f = D(a, t, r);
          if ((b[f] & 3) !== u)
            continue;
          const v = t + 1 < n && (b[D(a, t + 1, r)] & 3) === u;
          if (v && t > 0 && a > 0 && a + 1 < e && r > 0 && r + 1 < i && b[D(a, t - 1, r)] === u && b[f - 1] === u && b[f + 1] === u && b[f - e] === u && b[f + e] === u)
            continue;
          if (d) {
            const l = ((t >> 4) * $e + (r >> 4)) * V + (a >> 4);
            if (l !== Fe) {
              Fe = l;
              let L = A.get(l);
              L || A.set(l, L = g()), o = L;
            }
          }
          const p = v ? 1 : j(I[f]);
          let m, F, _, G;
          p >= 1 ? m = F = _ = G = 1 : (m = k(a, t, r, -1, -1, p), F = k(a, t, r, 1, -1, p), _ = k(a, t, r, 1, 1, p), G = k(a, t, r, -1, 1, p)), N = H = 0;
          let C = 0;
          if (!v) {
            const l = j(I[f]);
            N = J(a + 1, t, r, l) - J(a - 1, t, r, l), H = J(a, t, r + 1, l) - J(a, t, r - 1, l), C = Math.hypot(N, H), C > 0 && (N /= C, H /= C);
          }
          _e = a, se = t, Te = r, v || (m -= O, F -= O, _ -= O, G -= O);
          const B = a - 0.5, S = a + 0.5, E = r - 0.5, M = r + 0.5, w = t - 0.5, le = w + m, ce = w + F, fe = w + _, ve = w + G;
          v || (U = 0, R = C > 0 ? 1 : 0, q(B, le, E, B, ve, M, S, fe, M, S, ce, E));
          {
            const l = t > 0 ? b[D(a, t - 1, r)] & 3 : te, L = t > 0 ? W[D(a, t - 1, r)] : 0;
            l !== u && !(L & 1) && (U = 1, R = 0, q(B, w + O, E, S, w + O, E, S, w + O, M, B, w + O, M));
          }
          const z = (l, L) => {
            if (R = 1, !ae(l, t, L))
              return !0;
            const de = D(l, t, L);
            return u === $ && W[de] & 8 && (R = 2), (b[de] & 3) !== u && !(W[de] & 1);
          };
          if (z(a, r - 1)) {
            U = 2;
            const l = E + O;
            q(S, w, l, B, w, l, B, le, l, S, ce, l);
          }
          if (z(a, r + 1)) {
            U = 3;
            const l = M - O;
            q(B, w, l, S, w, l, S, fe, l, B, ve, l);
          }
          if (z(a - 1, r)) {
            U = 4;
            const l = B + O;
            q(l, w, E, l, w, M, l, ve, M, l, le, E);
          }
          if (z(a + 1, r)) {
            U = 5;
            const l = S - O;
            q(l, w, M, l, w, E, l, ce, E, l, fe, M);
          }
        }
    const ue = Ae[u];
    let Q = x == null ? void 0 : x.get(ue);
    const Ce = (t) => {
      if (t.idx.n === 0)
        return null;
      Q || (Q = Xe(ue, !1, y), x == null || x.set(ue, Q));
      const r = Q, a = new T.BufferGeometry();
      a.setAttribute("position", new T.BufferAttribute(t.pos.view().slice(), 3)), a.setAttribute("aFace", new T.Uint8BufferAttribute(t.face.view(), 1)), a.setAttribute("uv", new T.BufferAttribute(t.uv.view().slice(), 2)), a.setAttribute("aTexture", new T.Uint8BufferAttribute(t.texture.view(), 1)), a.setIndex(new T.BufferAttribute(t.idx.view().slice(), 1)), a.computeBoundingSphere(), a.computeBoundingBox();
      const f = new T.Mesh(a, r);
      if (f.name = `fluid:${Ae[u]}`, f.userData.animatedSurface = r.userData.animated(), f.frustumCulled = !0, f.onBeforeRender = () => Ee(r, performance.now() / 1e3), u === $) {
        const v = new Float32Array(t.vcount / 4 * 3), p = t.pos.a;
        for (let m = 0; m < t.vcount / 4; m++)
          for (let F = 0; F < 3; F++) {
            const _ = m * 12 + F;
            v[m * 3 + F] = (p[_] + p[_ + 3] + p[_ + 6] + p[_ + 9]) * 0.25;
          }
        Ne(f, v);
      }
      return f;
    }, ye = [];
    for (const t of d ? A.values() : [o]) {
      const r = Ce(t);
      r && ye.push(r);
    }
    return ye;
  }, ie = [];
  return we && ie.push(...be($)), xe && ie.push(...be(Me)), { meshes: ie, cells: re, bubbleCells: he, ms: performance.now() - Le };
}
const Se = /* @__PURE__ */ new Set(), Ue = /* @__PURE__ */ new WeakMap();
let je = null;
function Xe(s, e = !1, n) {
  const i = s === "water", y = new T.Color(i ? 4159204 : 16737792).convertLinearToSRGB(), c = new T.ShaderMaterial({
    glslVersion: T.GLSL3,
    vertexShader: qe,
    fragmentShader: Ge,
    uniforms: {
      uTex: { value: null },
      uFlowTex: { value: null },
      uOverlayTex: { value: null },
      uOverlayFrame: { value: new T.Vector3() },
      uOpaque: { value: !i },
      uStillFrame: { value: new T.Vector3() },
      uFlowFrame: { value: new T.Vector3() },
      uHasTex: { value: 0 },
      uTint: { value: y },
      uAlpha: { value: i ? He : 1 }
    },
    side: T.DoubleSide,
    forceSinglePass: !0,
    transparent: i,
    depthWrite: !i,
    depthTest: !0,
    // The host block wins coplanar ties on waterlogged faces.
    polygonOffset: i,
    polygonOffsetFactor: i ? 1 : 0,
    polygonOffsetUnits: i ? 1 : 0
  });
  return c.userData.kind = s, c.userData.fluidAlpha = c.uniforms.uAlpha.value, c.userData.updateFrames = () => Ee(c, performance.now() / 1e3), c.userData.animated = () => ["uTex", "uFlowTex", "uOverlayTex"].some((x) => Re(c.uniforms[x].value)), n && Ue.set(c, n), Se.add(c), c.addEventListener("dispose", () => Se.delete(c)), Be(c), c;
}
function Be(s) {
  const e = Ue.get(s) ?? je, n = s.userData.kind === "water", i = (e == null ? void 0 : e[s.userData.kind]) ?? null, y = (n ? e == null ? void 0 : e.waterFlow : e == null ? void 0 : e.lavaFlow) ?? i, c = (n ? e == null ? void 0 : e.waterOverlay : null) ?? y, x = s.uniforms;
  x.uTex.value === i && x.uFlowTex.value === y && x.uOverlayTex.value === c || (x.uTex.value = i, x.uFlowTex.value = y, x.uOverlayTex.value = c, x.uHasTex.value = i ? 1 : 0);
}
function Ee(s, e) {
  Be(s);
  const n = s.uniforms;
  n.uTex.value && n.uStillFrame.value.copy(pe(n.uTex.value, e)), n.uFlowTex.value && n.uFlowFrame.value.copy(pe(n.uFlowTex.value, e)), n.uOverlayTex.value && n.uOverlayFrame.value.copy(pe(n.uOverlayTex.value, e));
}
export {
  Qe as buildFluidMeshes,
  Xe as createFluidMaterial,
  Je as hasFluid
};
