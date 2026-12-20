var De=Object.defineProperty;var Ie=(O,a,o)=>a in O?De(O,a,{enumerable:!0,configurable:!0,writable:!0,value:o}):O[a]=o;var xe=(O,a,o)=>(Ie(O,typeof a!="symbol"?a+"":a,o),o);import{aE as Oe,z as ke,a6 as Ce,B as qe,V as Ee,a5 as $e,M as Le}from"./SchematicRenderer-6f500fb1.js";function Ye(O,a,o=!1){var y,$,E;const u=(((y=O.indices)==null?void 0:y[a])??a)*3;if(!(($=O.normals)!=null&&$.length))return-1;const l=o?D=>Math.sign(D)*Math.round(Math.abs(D)):Math.round,R=l(O.normals[u]),q=l(O.normals[u+1]),e=l(O.normals[u+2]);if(Math.abs(R)+Math.abs(q)+Math.abs(e)!==1)return-1;const t=R!==0?0:q!==0?1:2,w=t===0?R:t===1?q:e,P=O.positions[u+t],_=.01;if(o){if(Math.abs(P-w*.5)>=_&&Math.abs(P-(w>0?1:0))>=_)return-1}else for(let D=0;D<3;D++){const re=(((E=O.indices)==null?void 0:E[a+D])??a+D)*3;if(Math.abs(O.positions[re+t]-w*.5)>=_)return-1;for(let W=0;W<3;W++)if(W!==t&&Math.abs(O.positions[re+W])>.5+_)return-1}return t*2+(w<0?1:0)}const ze=`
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
  if (pv == 0u) { return false; }
  let neighborFlags = desc[pv].w;
  let fluid = sourceFlags & 192u;
  return (neighborFlags & (1u << side)) != 0u ||
         (fluid != 0u && (neighborFlags & 192u) == fluid);
}
`,Ve=`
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
${ze}

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= dims.sx || gid.y >= dims.slabH || gid.z >= dims.sz) { return; }
  let cell = vec3<u32>(gid.x, gid.y + dims.y0, gid.z);
  let ci = (cell.y * dims.sz + cell.z) * dims.sx + cell.x;
  let pv = grid[ci];
  if (pv == 0u) { return; }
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
`,He=`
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

${ze}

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
  if (pv == 0u) { return; }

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
`;class Ke{constructor(){xe(this,"device",null);xe(this,"pipeline",null);xe(this,"recordPipeline",null);xe(this,"generation",0);xe(this,"available",!1)}dispose(){var a;this.generation++,this.available=!1,this.pipeline=null,this.recordPipeline=null,(a=this.device)==null||a.destroy(),this.device=null}async init(){if(this.device&&this.available)return!0;const a=this.generation;if(typeof navigator<"u"&&navigator.gpu)try{const o=await navigator.gpu.requestAdapter();if(!o||a!==this.generation)return!1;const u=o.limits.maxStorageBuffersPerShaderStage;if(u<8)return!1;const l=await o.requestDevice({requiredLimits:{maxStorageBuffersPerShaderStage:u>=16?16:8,maxStorageBufferBindingSize:o.limits.maxStorageBufferBindingSize,maxBufferSize:o.limits.maxBufferSize}});if(a!==this.generation)return l.destroy(),!1;this.device=l,l.lost.then(e=>{this.device===l&&(this.available=!1,this.device=null,this.pipeline=null,this.recordPipeline=null,console.warn("[GpuMeshBuilder] device lost:",e==null?void 0:e.reason,e==null?void 0:e.message))});const R=async e=>{const t=l.createShaderModule({code:e}),w=await t.getCompilationInfo();for(const P of w.messages)(P.type==="error"||P.type==="warning")&&console.warn(`[GpuMeshBuilder][wgsl:${P.type}] line ${P.lineNum}: ${P.message}`);if(w.messages.some(P=>P.type==="error"))throw new Error("Invalid GPU mesher shader");return l.createComputePipelineAsync({layout:"auto",compute:{module:t,entryPoint:"main"}})},q=await R(Ve);if(a!==this.generation||this.device!==l)return!1;if(this.recordPipeline=q,u>=16)try{const e=await R(He);if(a!==this.generation||this.device!==l)return!1;this.pipeline=e}catch(e){console.warn("[GpuMeshBuilder] Direct vertex pipeline unavailable; expanding GPU records instead",e)}return a!==this.generation||this.device!==l?!1:(this.available=!0,!0)}catch(o){return a===this.generation&&this.dispose(),console.warn("[GpuMeshBuilder] WebGPU init failed, falling back:",o),!1}return!1}buildTemplateBuffers(a){const o=[...new Set(a.map(v=>v.category))].sort(),u=new Map(o.map((v,m)=>[v,m])),l=o.map(()=>1);for(const v of a){const m=u.get(v.category);for(const c of v.geometries)l[m]=Math.max(l[m],(c.materialIndex||0)+1)}const R=[];let q=0;for(let v=0;v<o.length;v++)R.push(q),q+=l[v];const e=[],t=[],w=[],P=[],_=[],y=[],$=[],E=[],D=[],re=new Map,W=[[0,0,0,0]],he=[[0,0,0,0]],fe=Math.max(...a.map(v=>v.index)),be=new Map(a.map(v=>[v.index,v]));for(let v=1;v<=fe;v++){const m=be.get(v);if(!m){W.push([0,0,0,0]),he.push([0,0,0,0]);continue}const c=t.length,ve=w.length,le=e.length/3;for(const S of m.geometries){const A=S.materialIndex||0,Be=e.length/3,K=t.length,ge=w.length,L=S.positions,ce=S.normals||[],J=S.indices??Array.from({length:L.length/3},(r,f)=>f);for(let r=0;r<L.length;r++)e.push(L[r]);const pe=S.uvs||[];for(let r=0;r<ce.length;r++)_.push(ce[r]);for(let r=0;r<pe.length;r++)y.push(pe[r]);const Q=S.anim,Se=L.length/3;for(let r=0;r<Se;r++)$.push(Q?Q.frames:0),E.push(Q?Q.step:0),D.push(Q?Q.vTop:0);for(;_.length<e.length;)_.push(0);for(;y.length<e.length/3*2;)y.push(0);for(let r=0;r<J.length;r++)t.push(Be+J[r]);for(let r=0;r+2<J.length;r+=3){const f=Ye(S,r);w.push(f<0?255:f),P.push(A)}const _e=Math.floor(J.length/3);for(let r=0;r+1<_e;r+=2){const f=ge+r,C=t[K+r*3],V=t[K+r*3+1],Y=t[K+r*3+2],F=t[K+r*3+3],I=t[K+r*3+4],me=t[K+r*3+5],ne=[C,V,Y].filter(i=>[F,I,me].includes(i));if(ne.length!==2)continue;const k=[F,I,me].find(i=>!ne.includes(i)),h=[C,V,Y].find(i=>!ne.includes(i));if(k===void 0||h===void 0||k===C||k===V||k===Y)continue;const[x,z]=ne,Z=(i,n,d,g)=>i[0]===n&&i[1]===d&&i[2]===g||i[0]===d&&i[1]===g&&i[2]===n||i[0]===g&&i[1]===n&&i[2]===d,s=[C,V,Y],b=[F,I,me];Z(s,x,h,z)&&Z(b,x,z,k)?re.set(f,[x,h,z,k]):Z(s,z,h,x)&&Z(b,z,x,k)&&re.set(f,[z,h,x,k])}}const se=m.fluid==="water"?64:m.fluid==="lava"?128:0;W.push([le,c,ve,m.occlusionFlags&63|se]),he.push([e.length/3-le,t.length-c,u.get(m.category),R[u.get(m.category)]])}return{catNames:o,catMatCount:l,slotBase:R,nSlots:q,tplPos:e,tplIdx:t,tplCull:w,tplTriMat:P,tplNrm:_,tplUv:y,tplPosW:E,tplNrmW:D,tplUvW:$,quadStart:re,desc:W.flat(),desc2:he.flat()}}async buildMeshes(a,o,u,l,R,q){var Z;if(R.length===0)return[];if(!this.device||!this.recordPipeline)throw new Error("GpuMeshBuilder not initialized");if(!this.pipeline){const{stream:s}=await this.buildRecordMeshes(a,o,u,l,R,q,!1),{materializeRecordMeshes:b}=await Oe(()=>import("./SchematicRenderer-6f500fb1.js").then(i=>i.gm),[],import.meta.url);return s?b(s):[]}const e=this.device,t=performance.now(),{catNames:w,catMatCount:P,slotBase:_,nSlots:y,tplPos:$,tplIdx:E,tplCull:D,tplTriMat:re,tplNrm:W,tplUv:he,desc:fe,desc2:be}=this.buildTemplateBuffers(R),v=w.length,m=(s,b)=>{const i=e.createBuffer({size:s.byteLength+3&-4,usage:b|GPUBufferUsage.COPY_DST});return e.queue.writeBuffer(i,0,s.buffer,s.byteOffset,s.byteLength),i},c={grid:m(a,GPUBufferUsage.STORAGE),desc:m(new Uint32Array(fe),GPUBufferUsage.STORAGE),desc2:m(new Uint32Array(be),GPUBufferUsage.STORAGE),tp:m(new Float32Array($),GPUBufferUsage.STORAGE),ti:m(new Uint32Array(E),GPUBufferUsage.STORAGE),tc:m(new Uint32Array(D),GPUBufferUsage.STORAGE),tm:m(new Uint32Array(re),GPUBufferUsage.STORAGE),tn:m(new Float32Array(W),GPUBufferUsage.STORAGE),tu:m(new Float32Array(he),GPUBufferUsage.STORAGE),co:m(new Uint32Array(2*y),GPUBufferUsage.STORAGE)},ve=m(new Uint32Array([o,u,l,0,y,0,0,0]),GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST),le=Math.max(64,y*2)*4,se=e.createBuffer({size:le,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC|GPUBufferUsage.COPY_DST}),S=e.createBuffer({size:le,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ}),A=async()=>{const s=e.createCommandEncoder();s.copyBufferToBuffer(se,0,S,0,le),e.queue.submit([s.finish()]),await S.mapAsync(GPUMapMode.READ);const b=new Uint32Array(S.getMappedRange().slice(0));return S.unmap(),b},Be=(s,b,i,n,d)=>e.createBindGroup({layout:this.pipeline.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:c.grid}},{binding:1,resource:{buffer:ve}},{binding:2,resource:{buffer:c.desc}},{binding:3,resource:{buffer:c.desc2}},{binding:4,resource:{buffer:c.tp}},{binding:5,resource:{buffer:c.ti}},{binding:6,resource:{buffer:c.tc}},{binding:7,resource:{buffer:s}},{binding:8,resource:{buffer:b}},{binding:9,resource:{buffer:se}},{binding:10,resource:{buffer:c.co}},{binding:11,resource:{buffer:c.tm}},{binding:12,resource:{buffer:d}},{binding:13,resource:{buffer:c.tn}},{binding:14,resource:{buffer:c.tu}},{binding:15,resource:{buffer:i}},{binding:16,resource:{buffer:n}}]}),K=Math.ceil(o/4),ge=Math.ceil(l/4),L=e.createBuffer({size:16,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST}),ce=e.createBuffer({size:16,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST}),J=e.createBuffer({size:16,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST}),pe=e.createBuffer({size:16,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST}),Q=e.createBuffer({size:16,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST}),Se=e.createBuffer({size:16,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST}),_e=()=>[L,ce,J,pe,Q,Se,c.grid,c.desc,c.desc2,c.tp,c.ti,c.tc,c.tm,c.tn,c.tu,c.co,ve,se,S].forEach(s=>s.destroy()),r=async(s,b,i,n)=>{e.queue.writeBuffer(ve,0,new Uint32Array([o,u,l,s,y,b,i,0]));const d=e.createCommandEncoder(),g=d.beginComputePass();g.setPipeline(this.pipeline),g.setBindGroup(0,Be(n?n[0]:L,n?n[1]:ce,n?n[2]:J,n?n[3]:pe,n?n[4]:Q)),g.dispatchWorkgroups(K,Math.ceil(i/4),ge),g.end(),e.queue.submit([d.finish()]),await e.queue.onSubmittedWorkDone()},f=()=>e.queue.writeBuffer(se,0,new Uint32Array(y*2));f(),await r(0,0,u,null);const C=await A(),V=performance.now()-t;let Y=0,F=0;for(let s=0;s<y;s++)Y+=C[s*2],F+=C[s*2+1];const I=Y*32+F*8;if(I>4*1024**3)throw _e(),new Error(`[GpuMeshBuilder] output ${Math.round(I/1048576)}MB exceeds the 4GB budget — batched fallback`);const me=384*1024*1024,ne=Math.min(u,Math.max(8,I<=me?u:Math.floor(u*me/I))),k=[],h=async(s,b,i,n)=>{const d=e.createBuffer({size:i*4,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ}),g=e.createCommandEncoder();g.copyBufferToBuffer(s,b,d,0,i*4),e.queue.submit([g.finish()]),await d.mapAsync(GPUMapMode.READ);const H=new n(d.getMappedRange().slice(0));return d.unmap(),d.destroy(),H};let x=0,z=!0;try{for(let s=0;s<u;s+=ne){const b=Math.min(ne,u-s);let i=C;z&&b===u||(f(),await r(0,s,b,null),i=await A());const n=[],d=[];let g=0,H=0;for(let G=0;G<y;G++)n.push(g),g+=i[G*2],d.push(H),H+=i[G*2+1];if(e.queue.writeBuffer(c.co,0,new Uint32Array([...n,...d])),f(),z&&window.__gpuOracle&&(window.__gpuDebug={nSlots:y,slotBase:_,catMatCount:P,counts:Array.from(C),segV:n,segI:d}),H===0){z=!1;continue}const Ue=e.createBuffer({size:g*3*4,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC}),we=e.createBuffer({size:H*4,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC}),X=e.createBuffer({size:g*3*4,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC}),ie=e.createBuffer({size:g*2*4,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC}),Me=performance.now();await r(1,s,b,[Ue,we,X,ie,Se]),x+=performance.now()-Me;const Ae=await A();for(let G=0;G<v;G++){const p=w[G];let T=0,ee=0;for(let B=0;B<P[G];B++)T+=Ae[(_[G]+B)*2+1],ee+=Ae[(_[G]+B)*2];if(T===0)continue;const oe=n[_[G]],ae=d[_[G]],N=await h(Ue,oe*3*4,ee*3,Float32Array),U=await h(we,ae*4,T,Uint32Array),j=await h(X,oe*3*4,ee*3,Float32Array),Ge=await h(ie,oe*2*4,ee*2,Float32Array),M=new ke;M.setAttribute("position",new Ce(N,3)),M.setAttribute("normal",new Ce(j,3)),M.setAttribute("uv",new Ce(Ge,2)),M.setIndex(T>65535?new Ce(U,1):new Ce(Uint16Array.from(U),1));for(const B of[M.attributes.position,M.attributes.normal,M.attributes.uv,M.index])B.onUpload(()=>{B.array=null});const Fe=q(p);for(let B=0;B<P[G];B++){const de=Ae[(_[G]+B)*2+1];de>0&&M.addGroup(d[_[G]+B]-ae,de,B)}M.boundingBox=new qe(new Ee(-.51,s-.51,-.51),new Ee(o-.49,s+b+.01,l-.49)),M.boundingSphere=M.boundingBox.getBoundingSphere(new $e);const Re=new Le(M,Fe);if(window.__gpuOracle){const B=window;(B.__gpuDump=B.__gpuDump||{})[p]={posArr:N,idxArr:U,groups:((Z=M.groups)==null?void 0:Z.length)??0}}Re.userData.category=p,Re.userData.gpuBuilt=!0,k.push(Re);try{const B=window;if(B.__meshHashes=B.__meshHashes||[],B.__gpuOracle){let de=2166136261;const Pe=[];for(let ue=0;ue+2<T;ue+=3){const te=[];for(let ye=0;ye<3;ye++){const Te=U[ue+ye];te.push(`${Math.round(N[Te*3]*1024)},${Math.round(N[Te*3+1]*1024)},${Math.round(N[Te*3+2]*1024)}`)}te.sort(),Pe.push(te.join(";"))}Pe.sort();for(const ue of Pe)for(let te=0;te<ue.length;te++)de^=ue.charCodeAt(te),de=de*16777619>>>0;B.__meshHashes.push({category:p,tris:Pe.length,hash:de.toString(16)})}}catch{}}[Ue,we,X,ie].forEach(G=>G.destroy()),z=!1}if(window.__gpuRecords){const s=performance.now(),b=be.length/4-1,i=new Uint32Array(D.length);for(let p=1;p<=b;p++){const T=fe[p*4+2];for(let ee=0;ee<be[p*4+1]/3;ee++)i[T+ee]=p}f(),await r(2,0,u,null);const n=await A(),d=[];let g=0;for(let p=0;p<y;p++)d.push(g),g+=n[p*2+1];e.queue.writeBuffer(c.co,0,new Uint32Array([...new Array(y).fill(0),...d])),f();const H=e.createBuffer({size:Math.max(g,1)*8,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC});await r(3,0,u,[L,ce,J,pe,H]);const Ue=await A(),we=performance.now()-s,X=new Map;for(const p of window.__meshHashes??[]){const T=X.get(p.category)??[];T.push(p),X.set(p.category,T)}let ie=!0,Me=0,Ae=0;for(let p=0;p<v;p++){let T=0;for(let U=0;U<P[p];U++)T+=Ue[(_[p]+U)*2+1];if(T===0)continue;Me+=T,Ae+=T*8;const ee=await h(H,d[_[p]]*8,T*2,Uint32Array);let oe=2166136261;const ae=[];for(let U=0;U<T;U++){const j=ee[U*2],Ge=ee[U*2+1],M=j%o,Fe=j/(o*l)|0,Re=(j/o|0)%l,B=i[Ge],de=Ge-fe[B*4+2],Pe=fe[B*4+1],ue=[];for(let te=0;te<3;te++){const ye=E[Pe+de*3+te];ue.push(Math.round(Math.fround(M+$[ye*3])*1024)+","+Math.round(Math.fround(Fe+$[ye*3+1])*1024)+","+Math.round(Math.fround(Re+$[ye*3+2])*1024))}ue.sort(),ae.push(ue.join(";"))}ae.sort();for(const U of ae)for(let j=0;j<U.length;j++)oe^=U.charCodeAt(j),oe=oe*16777619>>>0;const N=X.get(w[p])??[];if(N.length===1){const U=N[0].tris===ae.length&&N[0].hash===(oe>>>0).toString(16);U||(ie=!1),console.log(`[GpuMeshBuilder][records] ${w[p]}: ${ae.length} tris ${(oe>>>0).toString(16)} vs vertex-path ${N[0].tris} ${N[0].hash} ${U?"✓ MATCH":"✗ MISMATCH"}`)}else{const U=N.reduce((Ge,M)=>Ge+M.tris,0),j=U===ae.length;j||(ie=!1),console.log(`[GpuMeshBuilder][records] ${w[p]}: ${ae.length} tris (multi-slab, ${(oe>>>0).toString(16)}) vs vertex-path slabs ${N.length} totaling ${U} ${j?"✓ TOTAL MATCH":"✗ MISMATCH"}`)}}H.destroy();const G=Me===Math.round(F/3);G||(ie=!1),console.log(`[GpuMeshBuilder][records] ${ie?"★ ALL MATCH":"✗ FAILED"} — ${Me.toLocaleString()} tris as ${(Ae/1048576).toFixed(1)} MB of records (${we.toFixed(0)}ms count+emit+verify; count-pass total ${G?"exact":"DIFFERS"})`)}}finally{_e()}return console.log(`[GpuMeshBuilder] count=${V.toFixed(1)}ms emit=${x.toFixed(1)}ms ${k.length} meshes, ${Math.round(F/3).toLocaleString()} tris / ${Y.toLocaleString()} verts (dedup ${((1-Y/F)*100).toFixed(1)}%)`),k}async buildRecordMeshes(a,o,u,l,R,q,e=!0){if(R.length===0)return{meshes:[],stream:null};if(!this.device||!this.recordPipeline)throw new Error("GpuMeshBuilder not initialized");const t=this.device,w=this.recordPipeline,P=performance.now(),{catNames:_,catMatCount:y,slotBase:$,nSlots:E,tplPos:D,tplIdx:re,tplCull:W,tplTriMat:he,tplNrm:fe,tplUv:be,tplPosW:v,tplNrmW:m,tplUvW:c,quadStart:ve,desc:le,desc2:se}=this.buildTemplateBuffers(R),S=(f,C)=>{const V=t.createBuffer({size:f.byteLength+3&-4,usage:C|GPUBufferUsage.COPY_DST});return t.queue.writeBuffer(V,0,f.buffer,f.byteOffset,f.byteLength),V},A={grid:S(a,GPUBufferUsage.STORAGE),desc:S(new Uint32Array(le),GPUBufferUsage.STORAGE),desc2:S(new Uint32Array(se),GPUBufferUsage.STORAGE),tc:S(new Uint32Array(W),GPUBufferUsage.STORAGE),tm:S(new Uint32Array(he),GPUBufferUsage.STORAGE),co:S(new Uint32Array(2*E),GPUBufferUsage.STORAGE)},Be=S(new Uint32Array([o,u,l,0,E,0,0,0]),GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST),K=Math.max(64,E*2)*4,ge=t.createBuffer({size:K,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC|GPUBufferUsage.COPY_DST}),L=t.createBuffer({size:K,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ}),ce=async()=>{const f=t.createCommandEncoder();f.copyBufferToBuffer(ge,0,L,0,K),t.queue.submit([f.finish()]),await L.mapAsync(GPUMapMode.READ);const C=new Uint32Array(L.getMappedRange().slice(0));return L.unmap(),C},J=t.createBuffer({size:16,usage:GPUBufferUsage.STORAGE}),pe=f=>t.createBindGroup({layout:w.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:A.grid}},{binding:1,resource:{buffer:Be}},{binding:2,resource:{buffer:A.desc}},{binding:3,resource:{buffer:A.desc2}},{binding:4,resource:{buffer:A.tc}},{binding:5,resource:{buffer:ge}},{binding:6,resource:{buffer:A.co}},{binding:7,resource:{buffer:A.tm}},{binding:8,resource:{buffer:f}}]}),Q=Math.ceil(o/4),Se=Math.ceil(l/4),_e=async(f,C,V,Y)=>{t.queue.writeBuffer(Be,0,new Uint32Array([o,u,l,f,E,V,Y,0]));const F=t.createCommandEncoder(),I=F.beginComputePass();I.setPipeline(w),I.setBindGroup(0,pe(C)),I.dispatchWorkgroups(Q,Math.ceil(Y/4),Se),I.end(),t.queue.submit([F.finish()]),await t.queue.onSubmittedWorkDone()},r=()=>t.queue.writeBuffer(ge,0,new Uint32Array(E*2));try{const{buildRecordTables:C,makeRecordMeshes:V,splitRecordMaterialRuns:Y}=await Oe(()=>import("./SchematicRenderer-6f500fb1.js").then(h=>h.gm),[],import.meta.url),F=[];for(let h=0;h<u;h+=16){const x=Math.min(16,u-h);r(),await _e(2,J,h,x);const z=await ce(),Z=[];let s=0;for(let n=0;n<E;n++)Z.push(s),s+=z[n*2+1];if(s===0)continue;t.queue.writeBuffer(A.co,0,new Uint32Array([...new Array(E).fill(0),...Z])),r();const b=t.createBuffer({size:s*8,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC});await _e(3,b,h,x);const i=await ce();for(let n=0;n<_.length;n++){let d=0;for(let X=0;X<y[n];X++)d+=i[($[n]+X)*2+1];if(d===0)continue;const g=t.createBuffer({size:d*8,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ}),H=t.createCommandEncoder();H.copyBufferToBuffer(b,Z[$[n]]*8,g,0,d*8),t.queue.submit([H.finish()]),await g.mapAsync(GPUMapMode.READ);const Ue=new Uint32Array(g.getMappedRange().slice(0));g.unmap(),g.destroy();const we=Array.from({length:y[n]},(X,ie)=>i[($[n]+ie)*2+1]);F.push(...Y(Ue,we,q(_[n]),_[n],h,x))}b.destroy()}const I=C(D,fe,be,re,le,se,se.length/4-1,v,m,c),me=(h,x)=>{const z=ve.get(h);return z?{quad:!0,corners:z}:{quad:!1,corners:null}},ne={perCategory:F,tables:I,sx:o,sy:u,sz:l},k=e?V(ne,null,me):[];return console.log(`[GpuMeshBuilder][pull] ${F.reduce((h,x)=>h+x.tris,0).toLocaleString()} tris → ${k.length} pulling meshes in ${(performance.now()-P).toFixed(0)}ms (readback ${(F.reduce((h,x)=>h+x.tris*8,0)/1048576).toFixed(1)}MB)`),{meshes:k,stream:ne}}finally{[J,A.grid,A.desc,A.desc2,A.tc,A.tm,A.co,Be,ge,L].forEach(f=>f.destroy())}}}export{Ke as GpuMeshBuilder};
