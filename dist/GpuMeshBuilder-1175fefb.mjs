var Ee = Object.defineProperty;
var De = (D, u, a) => u in D ? Ee(D, u, { enumerable: !0, configurable: !0, writable: !0, value: a }) : D[u] = a;
var Me = (D, u, a) => (De(D, typeof u != "symbol" ? u + "" : u, a), a);
import * as ae from "three";
function ze(D, u, a = !1) {
  var P, V, C;
  const l = (((P = D.indices) == null ? void 0 : P[u]) ?? u) * 3;
  if (!((V = D.normals) != null && V.length))
    return -1;
  const c = a ? ($) => Math.sign($) * Math.round(Math.abs($)) : Math.round, T = c(D.normals[l]), H = c(D.normals[l + 1]), e = c(D.normals[l + 2]);
  if (Math.abs(T) + Math.abs(H) + Math.abs(e) !== 1)
    return -1;
  const i = T !== 0 ? 0 : H !== 0 ? 1 : 2, G = i === 0 ? T : i === 1 ? H : e, A = D.positions[l + i], b = 0.01;
  if (a) {
    if (Math.abs(A - G * 0.5) >= b && Math.abs(A - (G > 0 ? 1 : 0)) >= b)
      return -1;
  } else
    for (let $ = 0; $ < 3; $++) {
      const ue = (((C = D.indices) == null ? void 0 : C[u + $]) ?? u + $) * 3;
      if (Math.abs(D.positions[ue + i] - G * 0.5) >= b)
        return -1;
      for (let Q = 0; Q < 3; Q++)
        if (Q !== i && Math.abs(D.positions[ue + Q]) > 0.5 + b)
          return -1;
    }
  return i * 2 + (G < 0 ? 1 : 0);
}
const Oe = (
  /* wgsl */
  `
const DIRS = array<vec3<i32>, 6>(
  vec3<i32>(1, 0, 0), vec3<i32>(-1, 0, 0),
  vec3<i32>(0, 1, 0), vec3<i32>(0, -1, 0),
  vec3<i32>(0, 0, 1), vec3<i32>(0, 0, -1),
);

fn neighborOccludes(cell: vec3<u32>, side: u32, sourceFlags: u32) -> bool {
  let n = vec3<i32>(cell) + DIRS[side];
  if (n.x < 0 || n.y < 0 || n.z < 0 || n.x >= i32(dims.sx) || n.y >= i32(dims.sy) || n.z >= i32(dims.sz)) {
    return false;
  }
  let nu = vec3<u32>(n);
  let pv = grid[(nu.y * dims.sz + nu.z) * dims.sx + nu.x];
  if (pv == 0u || pv >= arrayLength(&desc)) { return false; }
  let neighborFlags = desc[pv].w;
  let fluid = sourceFlags & 192u;
  return (neighborFlags & (1u << side)) != 0u ||
         (fluid != 0u && (neighborFlags & 192u) == fluid);
}
`
), ke = (
  /* wgsl */
  `
struct Dims { sx: u32, sy: u32, sz: u32, mode: u32, nSlots: u32, y0: u32, slabH: u32, _p: u32 };
@group(0) @binding(0) var<storage, read> grid: array<u32>;
@group(0) @binding(1) var<uniform> dims: Dims;
@group(0) @binding(2) var<storage, read> desc: array<vec4<u32>>;
@group(0) @binding(3) var<storage, read> desc2: array<vec4<u32>>;
@group(0) @binding(4) var<storage, read> tpl_tri_cull: array<u32>;
@group(0) @binding(5) var<storage, read_write> counters: array<atomic<u32>>;
@group(0) @binding(6) var<storage, read> cat_offsets: array<u32>;
@group(0) @binding(7) var<storage, read> tpl_tri_mat: array<u32>;
@group(0) @binding(8) var<storage, read_write> out_records: array<vec2<u32>>;
${Oe}

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= dims.sx || gid.y >= dims.slabH || gid.z >= dims.sz) { return; }
  let cell = vec3<u32>(gid.x, gid.y + dims.y0, gid.z);
  let ci = (cell.y * dims.sz + cell.z) * dims.sx + cell.x;
  let pv = grid[ci];
  if (pv == 0u || pv >= arrayLength(&desc)) { return; }
  let d0 = desc[pv];
  let d1 = desc2[pv];
  let triStart = d0.z;
  let triCount = d1.y / 3u;
  let slotBase = d1.w;
  var nbCulled: array<bool, 6>;
  var nbKnown: array<bool, 6>;
  for (var t = 0u; t < triCount; t++) {
    let side = tpl_tri_cull[triStart + t];
    if (side != 255u) {
      if (!nbKnown[side]) {
        nbKnown[side] = true;
        nbCulled[side] = neighborOccludes(cell, side, d0.w);
      }
      if (nbCulled[side]) { continue; }
    }
    let seg = slotBase + tpl_tri_mat[triStart + t];
    let i = atomicAdd(&counters[seg * 2u + 1u], 1u);
    if (dims.mode == 3u) {
      out_records[cat_offsets[dims.nSlots + seg] + i] = vec2<u32>(ci, triStart + t);
    }
  }
}
`
), Ie = (
  /* wgsl */
  `
struct Dims { sx: u32, sy: u32, sz: u32, mode: u32, nSlots: u32, y0: u32, slabH: u32, _p: u32 };
// modes: 0 = count (f32 vertex path), 1 = emit (f32 vertex path),
//        2 = count (records path, TRIANGLE counters), 3 = emit (records path)
@group(0) @binding(0) var<storage, read> grid: array<u32>;
@group(0) @binding(1) var<uniform> dims: Dims;
@group(0) @binding(2) var<storage, read> desc: array<vec4<u32>>;
@group(0) @binding(3) var<storage, read> desc2: array<vec4<u32>>;
@group(0) @binding(4) var<storage, read> tpl_pos: array<f32>;
@group(0) @binding(5) var<storage, read> tpl_idx: array<u32>;
@group(0) @binding(6) var<storage, read> tpl_tri_cull: array<u32>;
@group(0) @binding(7) var<storage, read_write> out_pos: array<f32>;
@group(0) @binding(8) var<storage, read_write> out_idx: array<u32>;
@group(0) @binding(9) var<storage, read_write> counters: array<atomic<u32>>;
@group(0) @binding(10) var<storage, read> cat_offsets: array<u32>;
@group(0) @binding(11) var<storage, read> tpl_tri_mat: array<u32>; // per template triangle
// binding 12 was out_mat (per-vertex material) — dead since groups derive from segment
// layout; the slot now carries the records-path output (adapter caps at 16 storage bindings)
@group(0) @binding(12) var<storage, read_write> out_records: array<vec2<u32>>; // (blockIdx, templateTriRow) per triangle
@group(0) @binding(13) var<storage, read> tpl_nrm: array<f32>;
@group(0) @binding(14) var<storage, read> tpl_uv: array<f32>;
@group(0) @binding(15) var<storage, read_write> out_nrm: array<f32>;
@group(0) @binding(16) var<storage, read_write> out_uv: array<f32>;

${Oe}

const MAXV: u32 = 128u; // local unique-vertex table; templates above this fall back to 3/tri

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let sx = dims.sx; let sy = dims.sy; let sz = dims.sz;
  // slab chunking: dispatch covers only [y0, y0+slabH) but ALL indexing/culling uses world
  // coordinates against the FULL grid, so the emitted triangle set is identical to a
  // monolithic run — interior seam faces still cull against neighbors outside the slab
  if (gid.x >= sx || gid.y >= dims.slabH || gid.z >= sz) { return; }
  let cell = vec3<u32>(gid.x, gid.y + dims.y0, gid.z);
  let ci = (cell.y * sz + cell.z) * sx + cell.x;
  let pv = grid[ci];
  if (pv == 0u || pv >= arrayLength(&desc)) { return; }

  let d0 = desc[pv];
  let d1 = desc2[pv];
  let vertStart = d0.x; let idxStart = d0.y; let triStart = d0.z;
  let vertCount = d1.x; let idxCount = d1.y; let category = d1.z;
  let slotBase = d1.w; // first (category, material) counter slot for this blockstate's category

  var nbCulled: array<bool, 6>;
  var nbKnown: array<bool, 6>;
  for (var s = 0u; s < 6u; s++) { nbKnown[s] = false; nbCulled[s] = false; }

  let triCount = idxCount / 3u;
  let dedup = vertCount <= MAXV;

  // pass 1: determine surviving triangles; collect unique template vertices (deterministic
  // single-threaded order, identical in count and emit passes)
  var uniq: array<u32, MAXV>; // local template-vertex ids in first-seen order
  var nUniq: u32 = 0u;
  var slot0: u32 = 0xFFFFFFFFu; // segment receiving this cell's deduplicated vertices
  if (dedup) { for (var u = 0u; u < vertCount; u++) { uniq[u] = 0xFFFFFFFFu; } }

  for (var t = 0u; t < triCount; t++) {
    let slot = tpl_tri_cull[triStart + t];
    if (slot != 255u) {
      let s = slot;
      if (!nbKnown[s]) {
        nbKnown[s] = true; nbCulled[s] = neighborOccludes(cell, s, d0.w);
      }
      if (nbCulled[s]) { continue; }
    }

    if (slot0 == 0xFFFFFFFFu) { slot0 = slotBase + tpl_tri_mat[triStart + t]; }
    if (dedup && dims.mode < 2u) {
      for (var k = 0u; k < 3u; k++) {
        let loc = tpl_idx[idxStart + t * 3u + k] - vertStart;
        if (loc < MAXV && uniq[loc] == 0xFFFFFFFFu) { uniq[loc] = nUniq; nUniq++; }
      }
    }
  }

  // count pass: idx per material slot (3/tri); verts: deduped once per cell (or 3/tri legacy)
  if (dims.mode == 0u) {
    for (var t = 0u; t < triCount; t++) {
      let slot = tpl_tri_cull[triStart + t];
      if (slot != 255u && nbCulled[slot]) { continue; }
      atomicAdd(&counters[(slotBase + tpl_tri_mat[triStart + t]) * 2u + 1u], 3u);
      if (!dedup) { atomicAdd(&counters[(slotBase + tpl_tri_mat[triStart + t]) * 2u + 0u], 3u); }
    }
    if (dedup && slot0 != 0xFFFFFFFFu) { atomicAdd(&counters[slot0 * 2u + 0u], nUniq); }
    return;
  }

  // RECORDS path (mode 2 count / mode 3 emit): one 8-byte record per surviving triangle —
  // (linear cell index, globalThis template-triangle row). Vertices/UVs/normals are expanded
  // by the consumer (render shader or CPU oracle) from the template tables. Material
  // segmentation still applies: records are written into per-(category x material)
  // segments so the record stream can be drawn in material runs without per-tri tags.
  if (dims.mode == 2u || dims.mode == 3u) {
    let ci = (cell.y * sz + cell.z) * sx + cell.x;
    for (var t = 0u; t < triCount; t++) {
      let slot = tpl_tri_cull[triStart + t];
      if (slot != 255u && nbCulled[slot]) { continue; }
      let matIdx = tpl_tri_mat[triStart + t];
      let seg = slotBase + matIdx;
      if (dims.mode == 2u) {
        atomicAdd(&counters[seg * 2u + 1u], 1u); // TRIANGLE count
      } else {
        let i = atomicAdd(&counters[seg * 2u + 1u], 1u);
        out_records[cat_offsets[dims.nSlots + seg] + i] = vec2<u32>(ci, triStart + t);
      }
    }
    return;
  }

  // emit pass
  let catVertRegion = cat_offsets[slotBase];
  if (dedup && slot0 != 0xFFFFFFFFu) {
    let vRegion = cat_offsets[slot0];
    let vBase = atomicAdd(&counters[slot0 * 2u + 0u], nUniq);
    for (var w = 0u; w < vertCount; w++) {
      let u = uniq[w];
      if (u == 0xFFFFFFFFu) { continue; } // local vertex not used by any surviving triangle
      let vi = vertStart + w;
      let ob = vRegion + vBase + u;
      out_pos[ob * 3u + 0u] = f32(cell.x) + tpl_pos[vi * 3u + 0u];
      out_pos[ob * 3u + 1u] = f32(cell.y) + tpl_pos[vi * 3u + 1u];
      out_pos[ob * 3u + 2u] = f32(cell.z) + tpl_pos[vi * 3u + 2u];
      out_nrm[ob * 3u + 0u] = tpl_nrm[vi * 3u + 0u];
      out_nrm[ob * 3u + 1u] = tpl_nrm[vi * 3u + 1u];
      out_nrm[ob * 3u + 2u] = tpl_nrm[vi * 3u + 2u];
      out_uv[ob * 2u + 0u] = tpl_uv[vi * 2u + 0u];
      out_uv[ob * 2u + 1u] = tpl_uv[vi * 2u + 1u];
    }
    for (var t = 0u; t < triCount; t++) {
      let slot = tpl_tri_cull[triStart + t];
      if (slot != 255u && nbCulled[slot]) { continue; }
      let matIdx = tpl_tri_mat[triStart + t];
      let iRegion = cat_offsets[dims.nSlots + slotBase + matIdx];
      let iBase = atomicAdd(&counters[(slotBase + matIdx) * 2u + 1u], 3u);
      for (var k = 0u; k < 3u; k++) {
        let loc = tpl_idx[idxStart + t * 3u + k] - vertStart;
        let u = uniq[loc];
        out_idx[iRegion + iBase + k] = (vRegion + vBase + u) - catVertRegion;
      }
    }
  } else {
    // legacy: 3 vertices per triangle, verts in the triangle's own material slot
    for (var t = 0u; t < triCount; t++) {
      let slot = tpl_tri_cull[triStart + t];
      if (slot != 255u && nbCulled[slot]) { continue; }
      let matIdx = tpl_tri_mat[triStart + t];
      let vRegion = cat_offsets[slotBase + matIdx];
      let iRegion = cat_offsets[dims.nSlots + slotBase + matIdx];
      let vBase = atomicAdd(&counters[(slotBase + matIdx) * 2u + 0u], 3u);
      let iBase = atomicAdd(&counters[(slotBase + matIdx) * 2u + 1u], 3u);
      for (var k = 0u; k < 3u; k++) {
        let vi = tpl_idx[idxStart + t * 3u + k];
        let ob = vRegion + vBase + k;
        out_pos[ob * 3u + 0u] = f32(cell.x) + tpl_pos[vi * 3u + 0u];
        out_pos[ob * 3u + 1u] = f32(cell.y) + tpl_pos[vi * 3u + 1u];
        out_pos[ob * 3u + 2u] = f32(cell.z) + tpl_pos[vi * 3u + 2u];
        out_nrm[ob * 3u + 0u] = tpl_nrm[vi * 3u + 0u];
        out_nrm[ob * 3u + 1u] = tpl_nrm[vi * 3u + 1u];
        out_nrm[ob * 3u + 2u] = tpl_nrm[vi * 3u + 2u];
        out_uv[ob * 2u + 0u] = tpl_uv[vi * 2u + 0u];
        out_uv[ob * 2u + 1u] = tpl_uv[vi * 2u + 1u];
        out_idx[iRegion + iBase + k] = (vRegion + vBase + k) - catVertRegion;
      }
    }
  }
}
`
);
class qe {
  constructor() {
    Me(this, "device", null);
    Me(this, "pipeline", null);
    Me(this, "recordPipeline", null);
    Me(this, "generation", 0);
    Me(this, "available", !1);
  }
  /** Each schematic owns its compute device; release it when the schematic is removed. */
  dispose() {
    var u;
    this.generation++, this.available = !1, this.pipeline = null, this.recordPipeline = null, (u = this.device) == null || u.destroy(), this.device = null;
  }
  async init() {
    if (this.device && this.available)
      return !0;
    const u = this.generation;
    if (typeof navigator < "u" && navigator.gpu)
      try {
        const a = await navigator.gpu.requestAdapter();
        if (!a || u !== this.generation)
          return !1;
        const l = a.limits.maxStorageBuffersPerShaderStage;
        if (l < 8)
          return !1;
        const c = await a.requestDevice({
          requiredLimits: {
            // The record path runs on the minimum eight-buffer WebGPU limit.
            // Devices with sixteen buffers retain the direct vertex-output path.
            maxStorageBuffersPerShaderStage: l >= 16 ? 16 : 8,
            // large builds need big output buffers (3.1M blocks -> ~360MB positions)
            maxStorageBufferBindingSize: a.limits.maxStorageBufferBindingSize,
            maxBufferSize: a.limits.maxBufferSize
          }
        });
        if (u !== this.generation)
          return c.destroy(), !1;
        this.device = c, c.lost.then((e) => {
          this.device === c && (this.available = !1, this.device = null, this.pipeline = null, this.recordPipeline = null, console.warn("[GpuMeshBuilder] device lost:", e == null ? void 0 : e.reason, e == null ? void 0 : e.message));
        });
        const T = async (e) => {
          const i = c.createShaderModule({ code: e }), G = await i.getCompilationInfo();
          for (const A of G.messages)
            (A.type === "error" || A.type === "warning") && console.warn(`[GpuMeshBuilder][wgsl:${A.type}] line ${A.lineNum}: ${A.message}`);
          if (G.messages.some((A) => A.type === "error"))
            throw new Error("Invalid GPU mesher shader");
          return c.createComputePipelineAsync({
            layout: "auto",
            compute: { module: i, entryPoint: "main" }
          });
        }, H = await T(ke);
        if (u !== this.generation || this.device !== c)
          return !1;
        if (this.recordPipeline = H, l >= 16)
          try {
            const e = await T(Ie);
            if (u !== this.generation || this.device !== c)
              return !1;
            this.pipeline = e;
          } catch (e) {
            console.warn(
              "[GpuMeshBuilder] Direct vertex pipeline unavailable; expanding GPU records instead",
              e
            );
          }
        return u !== this.generation || this.device !== c ? !1 : (this.available = !0, !0);
      } catch (a) {
        return u === this.generation && this.dispose(), console.warn("[GpuMeshBuilder] WebGPU init failed, falling back:", a), !1;
      }
    return !1;
  }
  /** Flatten palette descriptors + templates into GPU buffers (reusable across meshes). */
  buildTemplateBuffers(u) {
    const a = [...new Set(u.map((v) => v.category))].sort(), l = new Map(a.map((v, m) => [v, m])), c = a.map(() => 1);
    for (const v of u) {
      const m = l.get(v.category);
      for (const d of v.geometries)
        c[m] = Math.max(c[m], (d.materialIndex || 0) + 1);
    }
    const T = [];
    let H = 0;
    for (let v = 0; v < a.length; v++)
      T.push(H), H += c[v];
    const e = [], i = [], G = [], A = [], b = [], P = [], V = [], C = [], $ = [], ue = /* @__PURE__ */ new Map(), Q = [[0, 0, 0, 0]], we = [[0, 0, 0, 0]], ye = Math.max(...u.map((v) => v.index)), Ue = new Map(u.map((v) => [v.index, v]));
    for (let v = 1; v <= ye; v++) {
      const m = Ue.get(v);
      if (!m) {
        Q.push([0, 0, 0, 0]), we.push([0, 0, 0, 0]);
        continue;
      }
      const d = i.length, _e = G.length, be = e.length / 3;
      for (const O of m.geometries) {
        const ce = O.materialIndex || 0, Ae = e.length / 3, de = i.length, Re = G.length, fe = O.positions, ve = O.normals || [], Z = O.indices ?? Array.from({ length: fe.length / 3 }, (t, q) => q);
        for (let t = 0; t < fe.length; t++)
          e.push(fe[t]);
        const K = O.uvs || [];
        for (let t = 0; t < ve.length; t++)
          b.push(ve[t]);
        for (let t = 0; t < K.length; t++)
          P.push(K[t]);
        const ee = O.anim, te = fe.length / 3;
        for (let t = 0; t < te; t++)
          V.push(ee ? ee.frames : 0), C.push(ee ? ee.step : 0), $.push(ee ? ee.vTop : 0);
        for (; b.length < e.length; )
          b.push(0);
        for (; P.length < e.length / 3 * 2; )
          P.push(0);
        for (let t = 0; t < Z.length; t++)
          i.push(Ae + Z[t]);
        for (let t = 0; t + 2 < Z.length; t += 3) {
          const q = ze(O, t);
          G.push(q < 0 ? 255 : q), A.push(ce);
        }
        const Se = Math.floor(Z.length / 3);
        for (let t = 0; t + 1 < Se; t += 2) {
          const q = Re + t, n = i[de + t * 3], x = i[de + t * 3 + 1], w = i[de + t * 3 + 2], E = i[de + t * 3 + 3], N = i[de + t * 3 + 4], ne = i[de + t * 3 + 5], oe = [n, x, w].filter((o) => [E, N, ne].includes(o));
          if (oe.length !== 2)
            continue;
          const W = [E, N, ne].find((o) => !oe.includes(o)), j = [n, x, w].find((o) => !oe.includes(o));
          if (W === void 0 || j === void 0 || W === n || W === x || W === w)
            continue;
          const [re, X] = oe, ge = (o, g, p, r) => o[0] === g && o[1] === p && o[2] === r || o[0] === p && o[1] === r && o[2] === g || o[0] === r && o[1] === g && o[2] === p, s = [n, x, w], U = [E, N, ne];
          ge(s, re, j, X) && ge(U, re, X, W) ? ue.set(q, [re, j, X, W]) : ge(s, X, j, re) && ge(U, X, re, W) && ue.set(q, [X, j, re, W]);
        }
      }
      const le = m.fluid === "water" ? 64 : m.fluid === "lava" ? 128 : 0;
      Q.push([be, d, _e, m.occlusionFlags & 63 | le]), we.push([
        e.length / 3 - be,
        i.length - d,
        l.get(m.category),
        T[l.get(m.category)]
      ]);
    }
    return {
      catNames: a,
      catMatCount: c,
      slotBase: T,
      nSlots: H,
      tplPos: e,
      tplIdx: i,
      tplCull: G,
      tplTriMat: A,
      tplNrm: b,
      tplUv: P,
      tplPosW: C,
      tplNrmW: $,
      tplUvW: V,
      quadStart: ue,
      desc: Q.flat(),
      desc2: we.flat()
    };
  }
  /**
   * Build meshes for a full-block grid. `grid` is palette-index-per-cell in
   * (y*sz+z)*sx+x order, 0 = air. Returns BufferGeometry per category with the
   * same {category, positions, indices} shape the batched wasm path produces.
   */
  async buildMeshes(u, a, l, c, T, H) {
    var ge;
    if (T.length === 0)
      return [];
    if (!this.device || !this.recordPipeline)
      throw new Error("GpuMeshBuilder not initialized");
    if (!this.pipeline) {
      const { stream: s } = await this.buildRecordMeshes(
        u,
        a,
        l,
        c,
        T,
        H,
        !1
      ), { materializeRecordMeshes: U } = await import("./index-26dc66f2.mjs").then((o) => o.V);
      return s ? U(s) : [];
    }
    const e = this.device, i = performance.now(), {
      catNames: G,
      catMatCount: A,
      slotBase: b,
      nSlots: P,
      tplPos: V,
      tplIdx: C,
      tplCull: $,
      tplTriMat: ue,
      tplNrm: Q,
      tplUv: we,
      desc: ye,
      desc2: Ue
    } = this.buildTemplateBuffers(T), v = G.length, m = (s, U) => {
      const o = e.createBuffer({
        size: s.byteLength + 3 & -4,
        usage: U | GPUBufferUsage.COPY_DST
      });
      return e.queue.writeBuffer(o, 0, s.buffer, s.byteOffset, s.byteLength), o;
    }, d = {
      grid: m(u, GPUBufferUsage.STORAGE),
      desc: m(new Uint32Array(ye), GPUBufferUsage.STORAGE),
      desc2: m(new Uint32Array(Ue), GPUBufferUsage.STORAGE),
      tp: m(new Float32Array(V), GPUBufferUsage.STORAGE),
      ti: m(new Uint32Array(C), GPUBufferUsage.STORAGE),
      tc: m(new Uint32Array($), GPUBufferUsage.STORAGE),
      tm: m(new Uint32Array(ue), GPUBufferUsage.STORAGE),
      tn: m(new Float32Array(Q), GPUBufferUsage.STORAGE),
      tu: m(new Float32Array(we), GPUBufferUsage.STORAGE),
      co: m(new Uint32Array(2 * P), GPUBufferUsage.STORAGE)
    }, _e = m(
      new Uint32Array([a, l, c, 0, P, 0, 0, 0]),
      GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    ), be = Math.max(64, P * 2) * 4, le = e.createBuffer({
      size: be,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST
    }), O = e.createBuffer({
      size: be,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ
    }), ce = async () => {
      const s = e.createCommandEncoder();
      s.copyBufferToBuffer(le, 0, O, 0, be), e.queue.submit([s.finish()]), await O.mapAsync(GPUMapMode.READ);
      const U = new Uint32Array(O.getMappedRange().slice(0));
      return O.unmap(), U;
    }, Ae = (s, U, o, g, p) => e.createBindGroup({
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: d.grid } },
        { binding: 1, resource: { buffer: _e } },
        { binding: 2, resource: { buffer: d.desc } },
        { binding: 3, resource: { buffer: d.desc2 } },
        { binding: 4, resource: { buffer: d.tp } },
        { binding: 5, resource: { buffer: d.ti } },
        { binding: 6, resource: { buffer: d.tc } },
        { binding: 7, resource: { buffer: s } },
        { binding: 8, resource: { buffer: U } },
        { binding: 9, resource: { buffer: le } },
        { binding: 10, resource: { buffer: d.co } },
        { binding: 11, resource: { buffer: d.tm } },
        { binding: 12, resource: { buffer: p } },
        { binding: 13, resource: { buffer: d.tn } },
        { binding: 14, resource: { buffer: d.tu } },
        { binding: 15, resource: { buffer: o } },
        { binding: 16, resource: { buffer: g } }
      ]
    }), de = Math.ceil(a / 4), Re = Math.ceil(c / 4), fe = e.createBuffer({
      size: 16,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
    }), ve = e.createBuffer({
      size: 16,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
    }), Z = e.createBuffer({
      size: 16,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
    }), K = e.createBuffer({
      size: 16,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
    }), ee = e.createBuffer({
      size: 16,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
    }), te = e.createBuffer({
      size: 16,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
    }), Se = () => [
      fe,
      ve,
      Z,
      K,
      ee,
      te,
      d.grid,
      d.desc,
      d.desc2,
      d.tp,
      d.ti,
      d.tc,
      d.tm,
      d.tn,
      d.tu,
      d.co,
      _e,
      le,
      O
    ].forEach((s) => s.destroy()), t = async (s, U, o, g) => {
      e.queue.writeBuffer(_e, 0, new Uint32Array([a, l, c, s, P, U, o, 0]));
      const p = e.createCommandEncoder(), r = p.beginComputePass();
      r.setPipeline(this.pipeline), r.setBindGroup(
        0,
        Ae(
          g ? g[0] : fe,
          g ? g[1] : ve,
          g ? g[2] : Z,
          g ? g[3] : K,
          g ? g[4] : ee
        )
      ), r.dispatchWorkgroups(de, Math.ceil(o / 4), Re), r.end(), e.queue.submit([p.finish()]), await e.queue.onSubmittedWorkDone();
    }, q = () => e.queue.writeBuffer(le, 0, new Uint32Array(P * 2));
    q(), await t(0, 0, l, null);
    const n = await ce(), x = performance.now() - i;
    let w = 0, E = 0;
    for (let s = 0; s < P; s++)
      w += n[s * 2], E += n[s * 2 + 1];
    const N = w * 32 + E * 8;
    if (N > 4 * 1024 ** 3)
      throw Se(), new Error(
        `[GpuMeshBuilder] output ${Math.round(N / 1048576)}MB exceeds the 4GB budget — batched fallback`
      );
    const ne = 384 * 1024 * 1024, oe = Math.min(
      l,
      Math.max(8, N <= ne ? l : Math.floor(l * ne / N))
    ), W = [], j = async (s, U, o, g) => {
      const p = e.createBuffer({
        size: o * 4,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ
      }), r = e.createCommandEncoder();
      r.copyBufferToBuffer(s, U, p, 0, o * 4), e.queue.submit([r.finish()]), await p.mapAsync(GPUMapMode.READ);
      const h = new g(p.getMappedRange().slice(0));
      return p.unmap(), p.destroy(), h;
    };
    let re = 0, X = !0;
    try {
      for (let s = 0; s < l; s += oe) {
        const U = Math.min(oe, l - s);
        let o = n;
        X && U === l || (q(), await t(0, s, U, null), o = await ce());
        const g = [], p = [];
        let r = 0, h = 0;
        for (let B = 0; B < P; B++)
          g.push(r), r += o[B * 2], p.push(h), h += o[B * 2 + 1];
        if (e.queue.writeBuffer(d.co, 0, new Uint32Array([...g, ...p])), q(), X && window.__gpuOracle && (window.__gpuDebug = {
          nSlots: P,
          slotBase: b,
          catMatCount: A,
          counts: Array.from(n),
          segV: g,
          segI: p
        }), h === 0) {
          X = !1;
          continue;
        }
        const z = e.createBuffer({
          size: r * 3 * 4,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC
        }), L = e.createBuffer({
          size: h * 4,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC
        }), k = e.createBuffer({
          size: r * 3 * 4,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC
        }), M = e.createBuffer({
          size: r * 2 * 4,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC
        }), _ = performance.now();
        await t(1, s, U, [z, L, k, M, te]), re += performance.now() - _;
        const pe = await ce();
        for (let B = 0; B < v; B++) {
          const f = G[B];
          let R = 0, Y = 0;
          for (let y = 0; y < A[B]; y++)
            R += pe[(b[B] + y) * 2 + 1], Y += pe[(b[B] + y) * 2];
          if (R === 0)
            continue;
          const I = g[b[B]], me = p[b[B]], J = await j(z, I * 3 * 4, Y * 3, Float32Array), S = await j(L, me * 4, R, Uint32Array), se = await j(k, I * 3 * 4, Y * 3, Float32Array), Pe = await j(M, I * 2 * 4, Y * 2, Float32Array), F = new ae.BufferGeometry();
          F.setAttribute("position", new ae.BufferAttribute(J, 3)), F.setAttribute("normal", new ae.BufferAttribute(se, 3)), F.setAttribute("uv", new ae.BufferAttribute(Pe, 2)), F.setIndex(
            R > 65535 ? new ae.BufferAttribute(S, 1) : new ae.BufferAttribute(Uint16Array.from(S), 1)
          );
          for (const y of [
            F.attributes.position,
            F.attributes.normal,
            F.attributes.uv,
            F.index
          ])
            y.onUpload(() => {
              y.array = null;
            });
          const Fe = H(f);
          for (let y = 0; y < A[B]; y++) {
            const Be = pe[(b[B] + y) * 2 + 1];
            Be > 0 && F.addGroup(p[b[B] + y] - me, Be, y);
          }
          F.boundingBox = new ae.Box3(
            new ae.Vector3(-0.51, s - 0.51, -0.51),
            new ae.Vector3(a - 0.49, s + U + 0.01, c - 0.49)
          ), F.boundingSphere = F.boundingBox.getBoundingSphere(new ae.Sphere());
          const Ce = new ae.Mesh(F, Fe);
          if (window.__gpuOracle) {
            const y = window;
            (y.__gpuDump = y.__gpuDump || {})[f] = {
              posArr: J,
              idxArr: S,
              groups: ((ge = F.groups) == null ? void 0 : ge.length) ?? 0
            };
          }
          Ce.userData.category = f, Ce.userData.gpuBuilt = !0, W.push(Ce);
          try {
            const y = window;
            if (y.__meshHashes = y.__meshHashes || [], y.__gpuOracle) {
              let Be = 2166136261;
              const xe = [];
              for (let he = 0; he + 2 < R; he += 3) {
                const ie = [];
                for (let Ge = 0; Ge < 3; Ge++) {
                  const Te = S[he + Ge];
                  ie.push(
                    `${Math.round(J[Te * 3] * 1024)},${Math.round(J[Te * 3 + 1] * 1024)},${Math.round(J[Te * 3 + 2] * 1024)}`
                  );
                }
                ie.sort(), xe.push(ie.join(";"));
              }
              xe.sort();
              for (const he of xe)
                for (let ie = 0; ie < he.length; ie++)
                  Be ^= he.charCodeAt(ie), Be = Be * 16777619 >>> 0;
              y.__meshHashes.push({ category: f, tris: xe.length, hash: Be.toString(16) });
            }
          } catch {
          }
        }
        [z, L, k, M].forEach((B) => B.destroy()), X = !1;
      }
      if (window.__gpuRecords) {
        const s = performance.now(), U = Ue.length / 4 - 1, o = new Uint32Array($.length);
        for (let f = 1; f <= U; f++) {
          const R = ye[f * 4 + 2];
          for (let Y = 0; Y < Ue[f * 4 + 1] / 3; Y++)
            o[R + Y] = f;
        }
        q(), await t(2, 0, l, null);
        const g = await ce(), p = [];
        let r = 0;
        for (let f = 0; f < P; f++)
          p.push(r), r += g[f * 2 + 1];
        e.queue.writeBuffer(
          d.co,
          0,
          new Uint32Array([...new Array(P).fill(0), ...p])
        ), q();
        const h = e.createBuffer({
          size: Math.max(r, 1) * 8,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC
        });
        await t(3, 0, l, [fe, ve, Z, K, h]);
        const z = await ce(), L = performance.now() - s, k = /* @__PURE__ */ new Map();
        for (const f of window.__meshHashes ?? []) {
          const R = k.get(f.category) ?? [];
          R.push(f), k.set(f.category, R);
        }
        let M = !0, _ = 0, pe = 0;
        for (let f = 0; f < v; f++) {
          let R = 0;
          for (let S = 0; S < A[f]; S++)
            R += z[(b[f] + S) * 2 + 1];
          if (R === 0)
            continue;
          _ += R, pe += R * 8;
          const Y = await j(h, p[b[f]] * 8, R * 2, Uint32Array);
          let I = 2166136261;
          const me = [];
          for (let S = 0; S < R; S++) {
            const se = Y[S * 2], Pe = Y[S * 2 + 1], F = se % a, Fe = se / (a * c) | 0, Ce = (se / a | 0) % c, y = o[Pe], Be = Pe - ye[y * 4 + 2], xe = ye[y * 4 + 1], he = [];
            for (let ie = 0; ie < 3; ie++) {
              const Ge = C[xe + Be * 3 + ie];
              he.push(
                Math.round(Math.fround(F + V[Ge * 3]) * 1024) + "," + Math.round(Math.fround(Fe + V[Ge * 3 + 1]) * 1024) + "," + Math.round(Math.fround(Ce + V[Ge * 3 + 2]) * 1024)
              );
            }
            he.sort(), me.push(he.join(";"));
          }
          me.sort();
          for (const S of me)
            for (let se = 0; se < S.length; se++)
              I ^= S.charCodeAt(se), I = I * 16777619 >>> 0;
          const J = k.get(G[f]) ?? [];
          if (J.length === 1) {
            const S = J[0].tris === me.length && J[0].hash === (I >>> 0).toString(16);
            S || (M = !1), console.log(
              `[GpuMeshBuilder][records] ${G[f]}: ${me.length} tris ${(I >>> 0).toString(16)} vs vertex-path ${J[0].tris} ${J[0].hash} ${S ? "✓ MATCH" : "✗ MISMATCH"}`
            );
          } else {
            const S = J.reduce((Pe, F) => Pe + F.tris, 0), se = S === me.length;
            se || (M = !1), console.log(
              `[GpuMeshBuilder][records] ${G[f]}: ${me.length} tris (multi-slab, ${(I >>> 0).toString(16)}) vs vertex-path slabs ${J.length} totaling ${S} ${se ? "✓ TOTAL MATCH" : "✗ MISMATCH"}`
            );
          }
        }
        h.destroy();
        const B = _ === Math.round(E / 3);
        B || (M = !1), console.log(
          `[GpuMeshBuilder][records] ${M ? "★ ALL MATCH" : "✗ FAILED"} — ${_.toLocaleString()} tris as ${(pe / 1048576).toFixed(1)} MB of records (${L.toFixed(0)}ms count+emit+verify; count-pass total ${B ? "exact" : "DIFFERS"})`
        );
      }
    } finally {
      Se();
    }
    return console.log(
      `[GpuMeshBuilder] count=${x.toFixed(1)}ms emit=${re.toFixed(1)}ms ${W.length} meshes, ${Math.round(E / 3).toLocaleString()} tris / ${w.toLocaleString()} verts (dedup ${((1 - w / E) * 100).toFixed(1)}%)`
    ), W;
  }
  /**
   * Phase B: build meshes that RENDER DIRECTLY from the 8B/triangle record stream
   * (WebGL2 gl_VertexID vertex pulling — no vertex data readback at all).
   * Returns one pulling mesh per non-empty category plus the record stream for
   * verification. Falls back to plain buildMeshes on any WebGPU failure upstream.
   */
  async buildRecordMeshes(u, a, l, c, T, H, e = !0) {
    if (T.length === 0)
      return { meshes: [], stream: null };
    if (!this.device || !this.recordPipeline)
      throw new Error("GpuMeshBuilder not initialized");
    const i = this.device, G = this.recordPipeline, A = performance.now(), {
      catNames: b,
      catMatCount: P,
      slotBase: V,
      nSlots: C,
      tplPos: $,
      tplIdx: ue,
      tplCull: Q,
      tplTriMat: we,
      tplNrm: ye,
      tplUv: Ue,
      tplPosW: v,
      tplNrmW: m,
      tplUvW: d,
      quadStart: _e,
      desc: be,
      desc2: le
    } = this.buildTemplateBuffers(T), O = 16, ce = Math.ceil(a / 4), Ae = Math.ceil(c / 4), { maxBufferSize: de, maxStorageBufferBindingSize: Re, maxComputeWorkgroupsPerDimension: fe } = i.limits;
    if (Math.max(ce, Math.ceil(Math.min(l, O) / 4), Ae) > fe)
      throw new Error("[GpuMeshBuilder] Record dispatch exceeds device workgroup limit");
    const ve = async (n) => {
      i.pushErrorScope("out-of-memory"), i.pushErrorScope("validation");
      let x;
      try {
        x = n();
      } catch (oe) {
        x = Promise.reject(oe);
      }
      const [w, E, N] = await Promise.all([
        x,
        i.popErrorScope(),
        i.popErrorScope()
      ]), ne = E ?? N;
      if (ne)
        throw new Error(`[GpuMeshBuilder] WebGPU record build failed: ${ne.message}`);
      return w;
    }, Z = /* @__PURE__ */ new Set(), K = (n, x) => {
      if (n > de || x & GPUBufferUsage.STORAGE && n > Re)
        throw new Error(`[GpuMeshBuilder] Record buffer (${n} bytes) exceeds device limits`);
      const w = i.createBuffer({ size: n, usage: x });
      return Z.add(w), w;
    }, ee = (n) => {
      n.destroy(), Z.delete(n);
    }, te = (n, x) => {
      const w = K(Math.max(4, n.byteLength), x | GPUBufferUsage.COPY_DST);
      return n.byteLength && i.queue.writeBuffer(w, 0, n.buffer, n.byteOffset, n.byteLength), w;
    }, Se = GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ, t = Math.max(64, C * 2) * 4, q = () => {
      const n = {
        grid: te(u, GPUBufferUsage.STORAGE),
        desc: te(new Uint32Array(be), GPUBufferUsage.STORAGE),
        desc2: te(new Uint32Array(le), GPUBufferUsage.STORAGE),
        tc: te(new Uint32Array(Q), GPUBufferUsage.STORAGE),
        tm: te(new Uint32Array(we), GPUBufferUsage.STORAGE),
        co: te(new Uint32Array(2 * C), GPUBufferUsage.STORAGE)
      }, x = te(
        new Uint32Array([a, l, c, 0, C, 0, 0, 0]),
        GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
      ), w = K(
        t,
        GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST
      ), E = K(t, Se), N = K(16, GPUBufferUsage.STORAGE);
      return { bufs: n, dims: x, counters: w, countersRead: E, outRecDummy: N };
    };
    try {
      const [{ bufs: n, dims: x, counters: w, countersRead: E, outRecDummy: N }, ne] = await Promise.all([
        ve(q),
        import("./index-26dc66f2.mjs").then((r) => r.V)
      ]), { buildRecordTables: oe, makeRecordMeshes: W, splitRecordMaterialRuns: j } = ne, re = async (r) => {
        const h = await ve(() => {
          const z = i.createCommandEncoder(), L = r(z);
          return i.queue.submit([z.finish()]), L.mapAsync(GPUMapMode.READ).then(() => L);
        });
        try {
          return new Uint32Array(h.getMappedRange().slice(0));
        } finally {
          h.unmap(), h !== E && ee(h);
        }
      }, X = (r) => i.createBindGroup({
        layout: G.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: n.grid } },
          { binding: 1, resource: { buffer: x } },
          { binding: 2, resource: { buffer: n.desc } },
          { binding: 3, resource: { buffer: n.desc2 } },
          { binding: 4, resource: { buffer: n.tc } },
          { binding: 5, resource: { buffer: w } },
          { binding: 6, resource: { buffer: n.co } },
          { binding: 7, resource: { buffer: n.tm } },
          { binding: 8, resource: { buffer: r } }
        ]
      }), ge = (r, h, z, L, k) => {
        i.queue.writeBuffer(x, 0, new Uint32Array([a, l, c, h, C, L, k, 0])), r.clearBuffer(w);
        const M = r.beginComputePass();
        M.setPipeline(G), M.setBindGroup(0, X(z)), M.dispatchWorkgroups(ce, Math.ceil(k / 4), Ae), M.end();
      }, s = [];
      for (let r = 0; r < l; r += O) {
        const h = Math.min(O, l - r), z = await re((_) => (ge(_, 2, N, r, h), _.copyBufferToBuffer(w, 0, E, 0, t), E)), L = new Uint32Array(C * 2);
        let k = 0;
        for (let _ = 0; _ < C; _++)
          L[C + _] = k, k += z[_ * 2 + 1];
        if (k === 0)
          continue;
        let M;
        for (let _ = 0; _ < b.length; _++) {
          const pe = L[C + V[_]], B = _ + 1 < b.length ? L[C + V[_ + 1]] : k;
          if (pe === B)
            continue;
          const f = await re((Y) => {
            M || (M = K(k * 8, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC), i.queue.writeBuffer(n.co, 0, L), ge(Y, 3, M, r, h));
            const I = K((B - pe) * 8, Se);
            return Y.copyBufferToBuffer(M, pe * 8, I, 0, I.size), I;
          }), R = Array.from(
            { length: P[_] },
            (Y, I) => z[(V[_] + I) * 2 + 1]
          );
          s.push(
            ...j(
              f,
              R,
              H(b[_]),
              b[_],
              r,
              h
            )
          );
        }
        M && ee(M);
      }
      const U = oe(
        $,
        ye,
        Ue,
        ue,
        be,
        le,
        le.length / 4 - 1,
        v,
        m,
        d
      ), o = (r, h) => {
        const z = _e.get(r);
        return z ? { quad: !0, corners: z } : { quad: !1, corners: null };
      }, g = { perCategory: s, tables: U, sx: a, sy: l, sz: c }, p = e ? W(g, null, o) : [];
      return console.log(
        `[GpuMeshBuilder][pull] ${s.reduce((r, h) => r + h.tris, 0).toLocaleString()} tris → ${p.length} pulling meshes in ${(performance.now() - A).toFixed(0)}ms (readback ${(s.reduce((r, h) => r + h.tris * 8, 0) / 1048576).toFixed(1)}MB)`
      ), { meshes: p, stream: g };
    } finally {
      for (const n of Z)
        n.destroy();
    }
  }
}
export {
  qe as GpuMeshBuilder
};
