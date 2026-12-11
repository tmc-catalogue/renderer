var Ne = Object.defineProperty;
var Ce = (s, e, r) => e in s ? Ne(s, e, { enumerable: !0, configurable: !0, writable: !0, value: r }) : s[e] = r;
var K = (s, e, r) => (Ce(s, typeof e != "symbol" ? e + "" : e, r), r);
import * as F from "three";
import { i as We, W as He, h as Re, b as ve } from "./index-edb648cb.mjs";
import "nucleation";
const Ve = (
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
), ke = (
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
  // Vanilla only reverses the top face; back faces elsewhere z-fight the neighbors they touch.
  if (vFace != 0 && !gl_FrontFacing) discard;
  float shade = vFace == 0 ? 1.0 : (vFace == 1 ? 0.5 : (vFace <= 3 ? 0.8 : 0.6));
  fragColor = vec4(color.rgb * shade, (uOpaque ? 1.0 : color.a) * uAlpha);
}
`
), te = 0, L = 1, De = 2, Ae = ["water", "water", "lava"], qe = /^(air|cave_air|void_air)$|glass|pane|bars|leaves|slab|stairs|fence|wall|torch|sign|button|pressure_plate|rail|carpet|trapdoor|door|chain|lantern|flower|grass|fern|sapling|kelp|seagrass|lily_pad|vine|ladder|scaffolding|cobweb|banner|candle|coral|pickle|bamboo|cactus|sugar_cane|bubble_column|campfire|hopper|cauldron|anvil|head|skull|pot|bed$|bell|lever|tripwire|redstone_wire|repeater|comparator|mushroom$|tulip|rose|dandelion|orchid|poppy|lilac|peony|azalea|dripleaf|moss_carpet|sculk_vein|amethyst_cluster|bud$|frogspawn|hanging_roots|spore_blossom|pointed_dripstone|end_rod|brewing_stand|enchanting_table|conduit|chest|shulker_box|cocoa|wheat|carrots|potatoes|beetroots|nether_wart|stem|ice$|slime_block|honey_block|daylight_detector|lectern|stonecutter|grindstone|composter|barrel|snow$|shelf$|dried_ghast|sulfur_spike|resin_clump|pale_hanging_moss|bush$|leaf_litter|copper_golem_statue$/, Ge = new RegExp("^(air|cave_air|void_air|structure_void|light|fire|soul_fire|nether_portal|end_portal|end_gateway|powder_snow|scaffolding|cobweb|snow|tripwire|tripwire_hook|redstone_wire|lever|repeater|comparator|lily_pad|frogspawn|sea_pickle|turtle_egg|conduit|lantern|soul_lantern|flower_pot|small_dripleaf|big_dripleaf_stem|spore_blossom|hanging_roots|glow_lichen|sculk_vein|resin_clump|pale_hanging_moss|leaf_litter|pink_petals|wildflowers|firefly_bush|cactus_flower|sweet_berry_bush|bush|dead_bush|short_grass|grass|tall_grass|fern|large_fern|short_dry_grass|tall_dry_grass|sugar_cane|bamboo_sapling|vine|cave_vines|cave_vines_plant|twisting_vines|twisting_vines_plant|weeping_vines|weeping_vines_plant|wheat|carrots|potatoes|beetroots|nether_wart|melon_stem|pumpkin_stem|attached_melon_stem|attached_pumpkin_stem|torchflower_crop|pitcher_crop|pointed_dripstone|amethyst_cluster|dandelion|poppy|blue_orchid|allium|azure_bluet|oxeye_daisy|cornflower|lily_of_the_valley|wither_rose|torchflower|sunflower|lilac|rose_bush|peony|pitcher_plant|open_eyeblossom|closed_eyeblossom|crimson_fungus|warped_fungus|crimson_roots|warped_roots|nether_sprouts|torch|candle|mangrove_propagule)$|^potted_|_(sapling|torch|sign|button|pressure_plate|carpet|banner|candle|coral|coral_fan|coral_wall_fan|skull|mushroom|tulip|bud)$|(?<!piston)_head$|rail$");
function Oe(s) {
  const e = s.indexOf("level=");
  if (e < 0)
    return 0;
  let r = 0, i = e + 6;
  for (; i < s.length; ) {
    const T = s.charCodeAt(i);
    if (T < 48 || T > 57)
      break;
    r = r * 10 + (T - 48), i++;
  }
  return r > 15 ? 15 : r;
}
const Ke = /* @__PURE__ */ new Set([
  "bubble_column",
  "kelp",
  "kelp_plant",
  "seagrass",
  "tall_seagrass"
]);
function Me(s) {
  if (!s)
    return 0;
  let e = s, r = "";
  const i = s.indexOf("[");
  if (i >= 0 && (e = s.slice(0, i), r = s.slice(i + 1, s.length - 1)), e.startsWith("minecraft:") && (e = e.slice(10)), e === "water" || e === "flowing_water")
    return L | Oe(r) << 2;
  if (e === "lava" || e === "flowing_lava")
    return De | Oe(r) << 2;
  if (e === "bubble_column")
    return L | 512 | (r.includes("drag=true") ? 1024 : 0);
  if (r.indexOf("waterlogged=true") >= 0 || Ke.has(e))
    return L;
  const T = /^(?:glass|tinted_glass|.*_stained_glass|ice|frosted_ice|.*_leaves)$/.test(e);
  return (!(e === "packed_ice" || e === "blue_ice" || e === "grass_block") && qe.test(e) ? 0 : 256) | (T ? 2048 : 0) | (Ge.test(e) ? 0 : 4096);
}
function Qe(s) {
  return (Me(s) & 3) !== te;
}
function P(s) {
  return s >= 8 || s === 0 ? 8 / 9 : (8 - s) / 9;
}
class ee {
  constructor(e) {
    K(this, "a");
    K(this, "n", 0);
    this.a = new Float32Array(Math.max(e, 64));
  }
  ensure(e) {
    if (this.n + e <= this.a.length)
      return;
    let r = this.a.length * 2;
    for (; r < this.n + e; )
      r *= 2;
    const i = new Float32Array(r);
    i.set(this.a.subarray(0, this.n)), this.a = i;
  }
  view() {
    return this.a.subarray(0, this.n);
  }
}
class Pe {
  constructor(e) {
    K(this, "a");
    K(this, "n", 0);
    this.a = new Uint32Array(Math.max(e, 64));
  }
  ensure(e) {
    if (this.n + e <= this.a.length)
      return;
    let r = this.a.length * 2;
    for (; r < this.n + e; )
      r *= 2;
    const i = new Uint32Array(r);
    i.set(this.a.subarray(0, this.n)), this.a = i;
  }
  view() {
    return this.a.subarray(0, this.n);
  }
}
const O = 1 / 1024;
function ze(s, e, r, i, T, c = 0, w) {
  const Ee = performance.now(), re = e * r * i, b = new Uint8Array(re), N = new Uint8Array(re), C = new Uint8Array(re), _e = /* @__PURE__ */ new Map(), he = [];
  let ne = 0, me = !1, we = !1, ge = !1;
  for (let l = 0; l < r; l++)
    for (let d = 0; d < i; d++) {
      const h = (l * i + d) * e;
      for (let g = 0; g < e; g++) {
        const o = s(g, l, d) || "";
        let A = _e.get(o);
        A === void 0 && (A = Me(o), _e.set(o, A));
        const q = A & 3;
        b[h + g] = q, N[h + g] = A >> 2 & 15, C[h + g] = A >> 8 & 25, A & 2048 && (ge = !0), !(q === te || g < c || g >= e - c || l < c || l >= r - c || d < c || d >= i - c) && (A & 512 && he.push({ x: g, y: l, z: d, downward: !!(A & 1024) }), ne++, q === L ? me = !0 : we = !0);
      }
    }
  const M = (l, d, h) => (d * i + h) * e + l, ae = (l, d, h) => l >= 0 && d >= 0 && h >= 0 && l < e && d < r && h < i, oe = (l, d, h, g) => {
    if (!ae(d, h, g))
      return 0;
    const o = M(d, h, g);
    return (b[o] & 3) === l ? h + 1 < r && (b[M(d, h + 1, g)] & 3) === l ? 1 : P(N[o]) : C[o] & 16 ? -1 : 0;
  }, be = (l) => {
    const d = l === L && ge && (e > 16 || r > 16 || i > 16), h = d ? 8 : Math.min(Math.max(ne, 1), 4096), g = () => ({
      pos: new ee(h * 3 * 4 * 3),
      face: new ee(h * 3 * 4),
      uv: new ee(h * 3 * 4 * 2),
      texture: new ee(h * 3 * 4),
      idx: new Pe(h * 3 * 6),
      vcount: 0
    });
    let o = g();
    const A = /* @__PURE__ */ new Map(), q = Math.ceil(e / 16), Le = Math.ceil(i / 16);
    let xe = -1, U = 0, W = 0, H = 0, R = 0, ye = 0, se = 0, Fe = 0;
    const j = (t, n, a) => {
      o.pos.ensure(3), o.face.ensure(1), o.uv.ensure(2), o.texture.ensure(1), o.pos.a[o.pos.n++] = t, o.pos.a[o.pos.n++] = n, o.pos.a[o.pos.n++] = a, o.face.a[o.face.n++] = U;
      const f = t - ye + 0.5, p = a - Fe + 0.5;
      let v, _;
      return U <= 1 ? R === 1 ? (v = 0.5 + 0.5 * (H * (f - 0.5) - W * (p - 0.5)), _ = 0.5 + 0.5 * (W * (f - 0.5) + H * (p - 0.5))) : (v = f, _ = p) : (v = (U === 2 ? f : U === 3 ? 1 - f : U === 4 ? 1 - p : p) * 0.5, _ = n <= se - 0.5 + O ? 0.5 : (se + 0.5 - n) * 0.5), o.uv.a[o.uv.n++] = v, o.uv.a[o.uv.n++] = _, o.texture.a[o.texture.n++] = R, o.vcount++;
    }, V = (t, n, a, f, p, v, _, x, y, k, I, $) => {
      const S = j(t, n, a), B = j(f, p, v), D = j(_, x, y), m = j(k, I, $);
      o.idx.ensure(6), o.idx.a[o.idx.n++] = S, o.idx.a[o.idx.n++] = B, o.idx.a[o.idx.n++] = D, o.idx.a[o.idx.n++] = S, o.idx.a[o.idx.n++] = D, o.idx.a[o.idx.n++] = m;
    };
    let X = 0, G = 0;
    const Y = (t) => {
      t >= 0.8 ? (X += t * 10, G += 10) : t >= 0 && (X += t, G += 1);
    }, Z = (t, n, a, f, p, v) => {
      const _ = oe(l, t + f, n, a), x = oe(l, t, n, a + p);
      if (_ >= 1 || x >= 1)
        return 1;
      if (X = 0, G = 0, _ > 0 || x > 0) {
        const y = oe(l, t + f, n, a + p);
        if (y >= 1)
          return 1;
        Y(y);
      }
      return Y(v), Y(_), Y(x), G > 0 ? Math.min(1, X / G) : v;
    }, J = (t, n, a, f) => {
      if (!ae(t, n, a))
        return 0;
      const p = M(t, n, a);
      return b[p] === l ? f - P(N[p]) : b[p] !== te || C[p] & 16 ? 0 : n > 0 && b[M(t, n - 1, a)] === l ? f - P(N[M(t, n - 1, a)]) + 8 / 9 : 0;
    };
    for (let t = c; t < r - c; t++)
      for (let n = c; n < i - c; n++)
        for (let a = c; a < e - c; a++) {
          const f = M(a, t, n);
          if ((b[f] & 3) !== l)
            continue;
          const p = t + 1 < r && (b[M(a, t + 1, n)] & 3) === l;
          if (p && t > 0 && a > 0 && a + 1 < e && n > 0 && n + 1 < i && b[M(a, t - 1, n)] === l && b[f - 1] === l && b[f + 1] === l && b[f - e] === l && b[f + e] === l)
            continue;
          if (d) {
            const u = ((t >> 4) * Le + (n >> 4)) * q + (a >> 4);
            if (u !== xe) {
              xe = u;
              let E = A.get(u);
              E || A.set(u, E = g()), o = E;
            }
          }
          const v = p ? 1 : P(N[f]);
          let _, x, y, k;
          v >= 1 ? _ = x = y = k = 1 : (_ = Z(a, t, n, -1, -1, v), x = Z(a, t, n, 1, -1, v), y = Z(a, t, n, 1, 1, v), k = Z(a, t, n, -1, 1, v)), W = H = 0;
          let I = 0;
          if (!p) {
            const u = P(N[f]);
            W = J(a + 1, t, n, u) - J(a - 1, t, n, u), H = J(a, t, n + 1, u) - J(a, t, n - 1, u), I = Math.hypot(W, H), I > 0 && (W /= I, H /= I);
          }
          ye = a, se = t, Fe = n, p || (_ -= O, x -= O, y -= O, k -= O);
          const $ = a - 0.5, S = a + 0.5, B = n - 0.5, D = n + 0.5, m = t - 0.5, ue = m + _, ce = m + x, fe = m + y, pe = m + k;
          p || (U = 0, R = I > 0 ? 1 : 0, V($, ue, B, $, pe, D, S, fe, D, S, ce, B));
          {
            const u = t > 0 ? b[M(a, t - 1, n)] & 3 : te, E = t > 0 ? C[M(a, t - 1, n)] : 0;
            u !== l && !(E & 1) && (U = 1, R = 0, V($, m + O, B, S, m + O, B, S, m + O, D, $, m + O, D));
          }
          const z = (u, E) => {
            if (R = 1, !ae(u, t, E))
              return !0;
            const de = M(u, t, E);
            return l === L && C[de] & 8 && (R = 2), (b[de] & 3) !== l && !(C[de] & 1);
          };
          if (z(a, n - 1)) {
            U = 2;
            const u = B + O;
            V(S, m, u, $, m, u, $, ue, u, S, ce, u);
          }
          if (z(a, n + 1)) {
            U = 3;
            const u = D - O;
            V($, m, u, S, m, u, S, fe, u, $, pe, u);
          }
          if (z(a - 1, n)) {
            U = 4;
            const u = $ + O;
            V(u, m, B, u, m, D, u, pe, D, u, ue, B);
          }
          if (z(a + 1, n)) {
            U = 5;
            const u = S - O;
            V(u, m, D, u, m, B, u, ce, B, u, fe, D);
          }
        }
    const le = Ae[l];
    let Q = w == null ? void 0 : w.get(le);
    const Ie = (t) => {
      if (t.idx.n === 0)
        return null;
      Q || (Q = Xe(le, !1, T), w == null || w.set(le, Q));
      const n = Q, a = new F.BufferGeometry();
      a.setAttribute("position", new F.BufferAttribute(t.pos.view().slice(), 3)), a.setAttribute("aFace", new F.Uint8BufferAttribute(t.face.view(), 1)), a.setAttribute("uv", new F.BufferAttribute(t.uv.view().slice(), 2)), a.setAttribute("aTexture", new F.Uint8BufferAttribute(t.texture.view(), 1)), a.setIndex(new F.BufferAttribute(t.idx.view().slice(), 1)), a.computeBoundingSphere(), a.computeBoundingBox();
      const f = new F.Mesh(a, n);
      if (f.name = `fluid:${Ae[l]}`, f.userData.animatedSurface = n.userData.animated(), f.frustumCulled = !0, f.onBeforeRender = () => Be(n, performance.now() / 1e3), l === L) {
        const p = new Float32Array(t.vcount / 4 * 3), v = t.pos.a;
        for (let _ = 0; _ < t.vcount / 4; _++)
          for (let x = 0; x < 3; x++) {
            const y = _ * 12 + x;
            p[_ * 3 + x] = (v[y] + v[y + 3] + v[y + 6] + v[y + 9]) * 0.25;
          }
        We(f, p);
      }
      return f;
    }, Te = [];
    for (const t of d ? A.values() : [o]) {
      const n = Ie(t);
      n && Te.push(n);
    }
    return Te;
  }, ie = [];
  return me && ie.push(...be(L)), we && ie.push(...be(De)), { meshes: ie, cells: ne, bubbleCells: he, ms: performance.now() - Ee };
}
const Se = /* @__PURE__ */ new Set(), Ue = /* @__PURE__ */ new WeakMap();
let je = null;
function Xe(s, e = !1, r) {
  const i = s === "water", T = new F.Color(i ? 4159204 : 16737792).convertLinearToSRGB(), c = new F.ShaderMaterial({
    glslVersion: F.GLSL3,
    vertexShader: Ve,
    fragmentShader: ke,
    uniforms: {
      uTex: { value: null },
      uFlowTex: { value: null },
      uOverlayTex: { value: null },
      uOverlayFrame: { value: new F.Vector3() },
      uOpaque: { value: !i },
      uStillFrame: { value: new F.Vector3() },
      uFlowFrame: { value: new F.Vector3() },
      uHasTex: { value: 0 },
      uTint: { value: T },
      uAlpha: { value: i ? He : 1 }
    },
    side: F.DoubleSide,
    forceSinglePass: !0,
    transparent: i,
    depthWrite: !i,
    depthTest: !0,
    // The host block wins coplanar ties on waterlogged faces.
    polygonOffset: i,
    polygonOffsetFactor: i ? 1 : 0,
    polygonOffsetUnits: i ? 1 : 0
  });
  return c.userData.kind = s, c.userData.fluidAlpha = c.uniforms.uAlpha.value, c.userData.updateFrames = () => Be(c, performance.now() / 1e3), c.userData.animated = () => ["uTex", "uFlowTex", "uOverlayTex"].some((w) => Re(c.uniforms[w].value)), r && Ue.set(c, r), Se.add(c), c.addEventListener("dispose", () => Se.delete(c)), $e(c), c;
}
function $e(s) {
  const e = Ue.get(s) ?? je, r = s.userData.kind === "water", i = (e == null ? void 0 : e[s.userData.kind]) ?? null, T = (r ? e == null ? void 0 : e.waterFlow : e == null ? void 0 : e.lavaFlow) ?? i, c = (r ? e == null ? void 0 : e.waterOverlay : null) ?? T, w = s.uniforms;
  w.uTex.value === i && w.uFlowTex.value === T && w.uOverlayTex.value === c || (w.uTex.value = i, w.uFlowTex.value = T, w.uOverlayTex.value = c, w.uHasTex.value = i ? 1 : 0);
}
function Be(s, e) {
  $e(s);
  const r = s.uniforms;
  r.uTex.value && r.uStillFrame.value.copy(ve(r.uTex.value, e)), r.uFlowTex.value && r.uFlowFrame.value.copy(ve(r.uFlowTex.value, e)), r.uOverlayTex.value && r.uOverlayFrame.value.copy(ve(r.uOverlayTex.value, e));
}
export {
  ze as buildFluidMeshes,
  Xe as createFluidMaterial,
  Qe as hasFluid
};
