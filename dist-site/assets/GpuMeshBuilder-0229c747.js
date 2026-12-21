var ze=Object.defineProperty;var ke=(D,u,a)=>u in D?ze(D,u,{enumerable:!0,configurable:!0,writable:!0,value:a}):D[u]=a;var xe=(D,u,a)=>(ke(D,typeof u!="symbol"?u+"":u,a),a);import{aE as Ee,z as Ie,a6 as Ce,B as $e,V as Oe,a5 as qe,M as Le}from"./SchematicRenderer-a3d0b90a.js";function Ye(D,u,a=!1){var A,H,C;const l=(((A=D.indices)==null?void 0:A[u])??u)*3;if(!((H=D.normals)!=null&&H.length))return-1;const c=a?$=>Math.sign($)*Math.round(Math.abs($)):Math.round,T=c(D.normals[l]),V=c(D.normals[l+1]),e=c(D.normals[l+2]);if(Math.abs(T)+Math.abs(V)+Math.abs(e)!==1)return-1;const i=T!==0?0:V!==0?1:2,G=i===0?T:i===1?V:e,P=D.positions[l+i],b=.01;if(a){if(Math.abs(P-G*.5)>=b&&Math.abs(P-(G>0?1:0))>=b)return-1}else for(let $=0;$<3;$++){const ae=(((C=D.indices)==null?void 0:C[u+$])??u+$)*3;if(Math.abs(D.positions[ae+i]-G*.5)>=b)return-1;for(let Q=0;Q<3;Q++)if(Q!==i&&Math.abs(D.positions[ae+Q])>.5+b)return-1}return i*2+(G<0?1:0)}const De=`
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
${De}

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

${De}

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
`;class Ke{constructor(){xe(this,"device",null);xe(this,"pipeline",null);xe(this,"recordPipeline",null);xe(this,"generation",0);xe(this,"available",!1)}dispose(){var u;this.generation++,this.available=!1,this.pipeline=null,this.recordPipeline=null,(u=this.device)==null||u.destroy(),this.device=null}async init(){if(this.device&&this.available)return!0;const u=this.generation;if(typeof navigator<"u"&&navigator.gpu)try{const a=await navigator.gpu.requestAdapter();if(!a||u!==this.generation)return!1;const l=a.limits.maxStorageBuffersPerShaderStage;if(l<8)return!1;const c=await a.requestDevice({requiredLimits:{maxStorageBuffersPerShaderStage:l>=16?16:8,maxStorageBufferBindingSize:a.limits.maxStorageBufferBindingSize,maxBufferSize:a.limits.maxBufferSize}});if(u!==this.generation)return c.destroy(),!1;this.device=c,c.lost.then(e=>{this.device===c&&(this.available=!1,this.device=null,this.pipeline=null,this.recordPipeline=null,console.warn("[GpuMeshBuilder] device lost:",e==null?void 0:e.reason,e==null?void 0:e.message))});const T=async e=>{const i=c.createShaderModule({code:e}),G=await i.getCompilationInfo();for(const P of G.messages)(P.type==="error"||P.type==="warning")&&console.warn(`[GpuMeshBuilder][wgsl:${P.type}] line ${P.lineNum}: ${P.message}`);if(G.messages.some(P=>P.type==="error"))throw new Error("Invalid GPU mesher shader");return c.createComputePipelineAsync({layout:"auto",compute:{module:i,entryPoint:"main"}})},V=await T(Ve);if(u!==this.generation||this.device!==c)return!1;if(this.recordPipeline=V,l>=16)try{const e=await T(He);if(u!==this.generation||this.device!==c)return!1;this.pipeline=e}catch(e){console.warn("[GpuMeshBuilder] Direct vertex pipeline unavailable; expanding GPU records instead",e)}return u!==this.generation||this.device!==c?!1:(this.available=!0,!0)}catch(a){return u===this.generation&&this.dispose(),console.warn("[GpuMeshBuilder] WebGPU init failed, falling back:",a),!1}return!1}buildTemplateBuffers(u){const a=[...new Set(u.map(v=>v.category))].sort(),l=new Map(a.map((v,m)=>[v,m])),c=a.map(()=>1);for(const v of u){const m=l.get(v.category);for(const d of v.geometries)c[m]=Math.max(c[m],(d.materialIndex||0)+1)}const T=[];let V=0;for(let v=0;v<a.length;v++)T.push(V),V+=c[v];const e=[],i=[],G=[],P=[],b=[],A=[],H=[],C=[],$=[],ae=new Map,Q=[[0,0,0,0]],_e=[[0,0,0,0]],Be=Math.max(...u.map(v=>v.index)),we=new Map(u.map(v=>[v.index,v]));for(let v=1;v<=Be;v++){const m=we.get(v);if(!m){Q.push([0,0,0,0]),_e.push([0,0,0,0]);continue}const d=i.length,Ue=G.length,he=e.length/3;for(const E of m.geometries){const le=E.materialIndex||0,Ge=e.length/3,ce=i.length,Me=G.length,de=E.positions,be=E.normals||[],Z=E.indices??Array.from({length:de.length/3},(t,q)=>q);for(let t=0;t<de.length;t++)e.push(de[t]);const K=E.uvs||[];for(let t=0;t<be.length;t++)b.push(be[t]);for(let t=0;t<K.length;t++)A.push(K[t]);const ee=E.anim,te=de.length/3;for(let t=0;t<te;t++)H.push(ee?ee.frames:0),C.push(ee?ee.step:0),$.push(ee?ee.vTop:0);for(;b.length<e.length;)b.push(0);for(;A.length<e.length/3*2;)A.push(0);for(let t=0;t<Z.length;t++)i.push(Ge+Z[t]);for(let t=0;t+2<Z.length;t+=3){const q=Ye(E,t);G.push(q<0?255:q),P.push(le)}const ye=Math.floor(Z.length/3);for(let t=0;t+1<ye;t+=2){const q=Me+t,n=i[ce+t*3],x=i[ce+t*3+1],w=i[ce+t*3+2],O=i[ce+t*3+3],N=i[ce+t*3+4],ne=i[ce+t*3+5],oe=[n,x,w].filter(o=>[O,N,ne].includes(o));if(oe.length!==2)continue;const W=[O,N,ne].find(o=>!oe.includes(o)),j=[n,x,w].find(o=>!oe.includes(o));if(W===void 0||j===void 0||W===n||W===x||W===w)continue;const[re,X]=oe,fe=(o,g,p,r)=>o[0]===g&&o[1]===p&&o[2]===r||o[0]===p&&o[1]===r&&o[2]===g||o[0]===r&&o[1]===g&&o[2]===p,s=[n,x,w],U=[O,N,ne];fe(s,re,j,X)&&fe(U,re,X,W)?ae.set(q,[re,j,X,W]):fe(s,X,j,re)&&fe(U,X,re,W)&&ae.set(q,[X,j,re,W])}}const ue=m.fluid==="water"?64:m.fluid==="lava"?128:0;Q.push([he,d,Ue,m.occlusionFlags&63|ue]),_e.push([e.length/3-he,i.length-d,l.get(m.category),T[l.get(m.category)]])}return{catNames:a,catMatCount:c,slotBase:T,nSlots:V,tplPos:e,tplIdx:i,tplCull:G,tplTriMat:P,tplNrm:b,tplUv:A,tplPosW:C,tplNrmW:$,tplUvW:H,quadStart:ae,desc:Q.flat(),desc2:_e.flat()}}async buildMeshes(u,a,l,c,T,V){var fe;if(T.length===0)return[];if(!this.device||!this.recordPipeline)throw new Error("GpuMeshBuilder not initialized");if(!this.pipeline){const{stream:s}=await this.buildRecordMeshes(u,a,l,c,T,V,!1),{materializeRecordMeshes:U}=await Ee(()=>import("./SchematicRenderer-a3d0b90a.js").then(o=>o.gm),[],import.meta.url);return s?U(s):[]}const e=this.device,i=performance.now(),{catNames:G,catMatCount:P,slotBase:b,nSlots:A,tplPos:H,tplIdx:C,tplCull:$,tplTriMat:ae,tplNrm:Q,tplUv:_e,desc:Be,desc2:we}=this.buildTemplateBuffers(T),v=G.length,m=(s,U)=>{const o=e.createBuffer({size:s.byteLength+3&-4,usage:U|GPUBufferUsage.COPY_DST});return e.queue.writeBuffer(o,0,s.buffer,s.byteOffset,s.byteLength),o},d={grid:m(u,GPUBufferUsage.STORAGE),desc:m(new Uint32Array(Be),GPUBufferUsage.STORAGE),desc2:m(new Uint32Array(we),GPUBufferUsage.STORAGE),tp:m(new Float32Array(H),GPUBufferUsage.STORAGE),ti:m(new Uint32Array(C),GPUBufferUsage.STORAGE),tc:m(new Uint32Array($),GPUBufferUsage.STORAGE),tm:m(new Uint32Array(ae),GPUBufferUsage.STORAGE),tn:m(new Float32Array(Q),GPUBufferUsage.STORAGE),tu:m(new Float32Array(_e),GPUBufferUsage.STORAGE),co:m(new Uint32Array(2*A),GPUBufferUsage.STORAGE)},Ue=m(new Uint32Array([a,l,c,0,A,0,0,0]),GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST),he=Math.max(64,A*2)*4,ue=e.createBuffer({size:he,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC|GPUBufferUsage.COPY_DST}),E=e.createBuffer({size:he,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ}),le=async()=>{const s=e.createCommandEncoder();s.copyBufferToBuffer(ue,0,E,0,he),e.queue.submit([s.finish()]),await E.mapAsync(GPUMapMode.READ);const U=new Uint32Array(E.getMappedRange().slice(0));return E.unmap(),U},Ge=(s,U,o,g,p)=>e.createBindGroup({layout:this.pipeline.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:d.grid}},{binding:1,resource:{buffer:Ue}},{binding:2,resource:{buffer:d.desc}},{binding:3,resource:{buffer:d.desc2}},{binding:4,resource:{buffer:d.tp}},{binding:5,resource:{buffer:d.ti}},{binding:6,resource:{buffer:d.tc}},{binding:7,resource:{buffer:s}},{binding:8,resource:{buffer:U}},{binding:9,resource:{buffer:ue}},{binding:10,resource:{buffer:d.co}},{binding:11,resource:{buffer:d.tm}},{binding:12,resource:{buffer:p}},{binding:13,resource:{buffer:d.tn}},{binding:14,resource:{buffer:d.tu}},{binding:15,resource:{buffer:o}},{binding:16,resource:{buffer:g}}]}),ce=Math.ceil(a/4),Me=Math.ceil(c/4),de=e.createBuffer({size:16,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST}),be=e.createBuffer({size:16,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST}),Z=e.createBuffer({size:16,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST}),K=e.createBuffer({size:16,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST}),ee=e.createBuffer({size:16,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST}),te=e.createBuffer({size:16,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST}),ye=()=>[de,be,Z,K,ee,te,d.grid,d.desc,d.desc2,d.tp,d.ti,d.tc,d.tm,d.tn,d.tu,d.co,Ue,ue,E].forEach(s=>s.destroy()),t=async(s,U,o,g)=>{e.queue.writeBuffer(Ue,0,new Uint32Array([a,l,c,s,A,U,o,0]));const p=e.createCommandEncoder(),r=p.beginComputePass();r.setPipeline(this.pipeline),r.setBindGroup(0,Ge(g?g[0]:de,g?g[1]:be,g?g[2]:Z,g?g[3]:K,g?g[4]:ee)),r.dispatchWorkgroups(ce,Math.ceil(o/4),Me),r.end(),e.queue.submit([p.finish()]),await e.queue.onSubmittedWorkDone()},q=()=>e.queue.writeBuffer(ue,0,new Uint32Array(A*2));q(),await t(0,0,l,null);const n=await le(),x=performance.now()-i;let w=0,O=0;for(let s=0;s<A;s++)w+=n[s*2],O+=n[s*2+1];const N=w*32+O*8;if(N>4*1024**3)throw ye(),new Error(`[GpuMeshBuilder] output ${Math.round(N/1048576)}MB exceeds the 4GB budget — batched fallback`);const ne=384*1024*1024,oe=Math.min(l,Math.max(8,N<=ne?l:Math.floor(l*ne/N))),W=[],j=async(s,U,o,g)=>{const p=e.createBuffer({size:o*4,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ}),r=e.createCommandEncoder();r.copyBufferToBuffer(s,U,p,0,o*4),e.queue.submit([r.finish()]),await p.mapAsync(GPUMapMode.READ);const h=new g(p.getMappedRange().slice(0));return p.unmap(),p.destroy(),h};let re=0,X=!0;try{for(let s=0;s<l;s+=oe){const U=Math.min(oe,l-s);let o=n;X&&U===l||(q(),await t(0,s,U,null),o=await le());const g=[],p=[];let r=0,h=0;for(let B=0;B<A;B++)g.push(r),r+=o[B*2],p.push(h),h+=o[B*2+1];if(e.queue.writeBuffer(d.co,0,new Uint32Array([...g,...p])),q(),X&&window.__gpuOracle&&(window.__gpuDebug={nSlots:A,slotBase:b,catMatCount:P,counts:Array.from(n),segV:g,segI:p}),h===0){X=!1;continue}const z=e.createBuffer({size:r*3*4,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC}),L=e.createBuffer({size:h*4,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC}),k=e.createBuffer({size:r*3*4,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC}),M=e.createBuffer({size:r*2*4,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC}),y=performance.now();await t(1,s,U,[z,L,k,M,te]),re+=performance.now()-y;const ge=await le();for(let B=0;B<v;B++){const f=G[B];let R=0,Y=0;for(let _=0;_<P[B];_++)R+=ge[(b[B]+_)*2+1],Y+=ge[(b[B]+_)*2];if(R===0)continue;const I=g[b[B]],pe=p[b[B]],J=await j(z,I*3*4,Y*3,Float32Array),S=await j(L,pe*4,R,Uint32Array),se=await j(k,I*3*4,Y*3,Float32Array),Pe=await j(M,I*2*4,Y*2,Float32Array),F=new Ie;F.setAttribute("position",new Ce(J,3)),F.setAttribute("normal",new Ce(se,3)),F.setAttribute("uv",new Ce(Pe,2)),F.setIndex(R>65535?new Ce(S,1):new Ce(Uint16Array.from(S),1));for(const _ of[F.attributes.position,F.attributes.normal,F.attributes.uv,F.index])_.onUpload(()=>{_.array=null});const Fe=V(f);for(let _=0;_<P[B];_++){const ve=ge[(b[B]+_)*2+1];ve>0&&F.addGroup(p[b[B]+_]-pe,ve,_)}F.boundingBox=new $e(new Oe(-.51,s-.51,-.51),new Oe(a-.49,s+U+.01,c-.49)),F.boundingSphere=F.boundingBox.getBoundingSphere(new qe);const Re=new Le(F,Fe);if(window.__gpuOracle){const _=window;(_.__gpuDump=_.__gpuDump||{})[f]={posArr:J,idxArr:S,groups:((fe=F.groups)==null?void 0:fe.length)??0}}Re.userData.category=f,Re.userData.gpuBuilt=!0,W.push(Re);try{const _=window;if(_.__meshHashes=_.__meshHashes||[],_.__gpuOracle){let ve=2166136261;const Ae=[];for(let me=0;me+2<R;me+=3){const ie=[];for(let Se=0;Se<3;Se++){const Te=S[me+Se];ie.push(`${Math.round(J[Te*3]*1024)},${Math.round(J[Te*3+1]*1024)},${Math.round(J[Te*3+2]*1024)}`)}ie.sort(),Ae.push(ie.join(";"))}Ae.sort();for(const me of Ae)for(let ie=0;ie<me.length;ie++)ve^=me.charCodeAt(ie),ve=ve*16777619>>>0;_.__meshHashes.push({category:f,tris:Ae.length,hash:ve.toString(16)})}}catch{}}[z,L,k,M].forEach(B=>B.destroy()),X=!1}if(window.__gpuRecords){const s=performance.now(),U=we.length/4-1,o=new Uint32Array($.length);for(let f=1;f<=U;f++){const R=Be[f*4+2];for(let Y=0;Y<we[f*4+1]/3;Y++)o[R+Y]=f}q(),await t(2,0,l,null);const g=await le(),p=[];let r=0;for(let f=0;f<A;f++)p.push(r),r+=g[f*2+1];e.queue.writeBuffer(d.co,0,new Uint32Array([...new Array(A).fill(0),...p])),q();const h=e.createBuffer({size:Math.max(r,1)*8,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC});await t(3,0,l,[de,be,Z,K,h]);const z=await le(),L=performance.now()-s,k=new Map;for(const f of window.__meshHashes??[]){const R=k.get(f.category)??[];R.push(f),k.set(f.category,R)}let M=!0,y=0,ge=0;for(let f=0;f<v;f++){let R=0;for(let S=0;S<P[f];S++)R+=z[(b[f]+S)*2+1];if(R===0)continue;y+=R,ge+=R*8;const Y=await j(h,p[b[f]]*8,R*2,Uint32Array);let I=2166136261;const pe=[];for(let S=0;S<R;S++){const se=Y[S*2],Pe=Y[S*2+1],F=se%a,Fe=se/(a*c)|0,Re=(se/a|0)%c,_=o[Pe],ve=Pe-Be[_*4+2],Ae=Be[_*4+1],me=[];for(let ie=0;ie<3;ie++){const Se=C[Ae+ve*3+ie];me.push(Math.round(Math.fround(F+H[Se*3])*1024)+","+Math.round(Math.fround(Fe+H[Se*3+1])*1024)+","+Math.round(Math.fround(Re+H[Se*3+2])*1024))}me.sort(),pe.push(me.join(";"))}pe.sort();for(const S of pe)for(let se=0;se<S.length;se++)I^=S.charCodeAt(se),I=I*16777619>>>0;const J=k.get(G[f])??[];if(J.length===1){const S=J[0].tris===pe.length&&J[0].hash===(I>>>0).toString(16);S||(M=!1),console.log(`[GpuMeshBuilder][records] ${G[f]}: ${pe.length} tris ${(I>>>0).toString(16)} vs vertex-path ${J[0].tris} ${J[0].hash} ${S?"✓ MATCH":"✗ MISMATCH"}`)}else{const S=J.reduce((Pe,F)=>Pe+F.tris,0),se=S===pe.length;se||(M=!1),console.log(`[GpuMeshBuilder][records] ${G[f]}: ${pe.length} tris (multi-slab, ${(I>>>0).toString(16)}) vs vertex-path slabs ${J.length} totaling ${S} ${se?"✓ TOTAL MATCH":"✗ MISMATCH"}`)}}h.destroy();const B=y===Math.round(O/3);B||(M=!1),console.log(`[GpuMeshBuilder][records] ${M?"★ ALL MATCH":"✗ FAILED"} — ${y.toLocaleString()} tris as ${(ge/1048576).toFixed(1)} MB of records (${L.toFixed(0)}ms count+emit+verify; count-pass total ${B?"exact":"DIFFERS"})`)}}finally{ye()}return console.log(`[GpuMeshBuilder] count=${x.toFixed(1)}ms emit=${re.toFixed(1)}ms ${W.length} meshes, ${Math.round(O/3).toLocaleString()} tris / ${w.toLocaleString()} verts (dedup ${((1-w/O)*100).toFixed(1)}%)`),W}async buildRecordMeshes(u,a,l,c,T,V,e=!0){if(T.length===0)return{meshes:[],stream:null};if(!this.device||!this.recordPipeline)throw new Error("GpuMeshBuilder not initialized");const i=this.device,G=this.recordPipeline,P=performance.now(),{catNames:b,catMatCount:A,slotBase:H,nSlots:C,tplPos:$,tplIdx:ae,tplCull:Q,tplTriMat:_e,tplNrm:Be,tplUv:we,tplPosW:v,tplNrmW:m,tplUvW:d,quadStart:Ue,desc:he,desc2:ue}=this.buildTemplateBuffers(T),E=16,le=Math.ceil(a/4),Ge=Math.ceil(c/4),{maxBufferSize:ce,maxStorageBufferBindingSize:Me,maxComputeWorkgroupsPerDimension:de}=i.limits;if(Math.max(le,Math.ceil(Math.min(l,E)/4),Ge)>de)throw new Error("[GpuMeshBuilder] Record dispatch exceeds device workgroup limit");const be=async n=>{i.pushErrorScope("out-of-memory"),i.pushErrorScope("validation");let x;try{x=n()}catch(oe){x=Promise.reject(oe)}const[w,O,N]=await Promise.all([x,i.popErrorScope(),i.popErrorScope()]),ne=O??N;if(ne)throw new Error(`[GpuMeshBuilder] WebGPU record build failed: ${ne.message}`);return w},Z=new Set,K=(n,x)=>{if(n>ce||x&GPUBufferUsage.STORAGE&&n>Me)throw new Error(`[GpuMeshBuilder] Record buffer (${n} bytes) exceeds device limits`);const w=i.createBuffer({size:n,usage:x});return Z.add(w),w},ee=n=>{n.destroy(),Z.delete(n)},te=(n,x)=>{const w=K(Math.max(4,n.byteLength),x|GPUBufferUsage.COPY_DST);return n.byteLength&&i.queue.writeBuffer(w,0,n.buffer,n.byteOffset,n.byteLength),w},ye=GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ,t=Math.max(64,C*2)*4,q=()=>{const n={grid:te(u,GPUBufferUsage.STORAGE),desc:te(new Uint32Array(he),GPUBufferUsage.STORAGE),desc2:te(new Uint32Array(ue),GPUBufferUsage.STORAGE),tc:te(new Uint32Array(Q),GPUBufferUsage.STORAGE),tm:te(new Uint32Array(_e),GPUBufferUsage.STORAGE),co:te(new Uint32Array(2*C),GPUBufferUsage.STORAGE)},x=te(new Uint32Array([a,l,c,0,C,0,0,0]),GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST),w=K(t,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC|GPUBufferUsage.COPY_DST),O=K(t,ye),N=K(16,GPUBufferUsage.STORAGE);return{bufs:n,dims:x,counters:w,countersRead:O,outRecDummy:N}};try{const[{bufs:n,dims:x,counters:w,countersRead:O,outRecDummy:N},ne]=await Promise.all([be(q),Ee(()=>import("./SchematicRenderer-a3d0b90a.js").then(r=>r.gm),[],import.meta.url)]),{buildRecordTables:oe,makeRecordMeshes:W,splitRecordMaterialRuns:j}=ne,re=async r=>{const h=await be(()=>{const z=i.createCommandEncoder(),L=r(z);return i.queue.submit([z.finish()]),L.mapAsync(GPUMapMode.READ).then(()=>L)});try{return new Uint32Array(h.getMappedRange().slice(0))}finally{h.unmap(),h!==O&&ee(h)}},X=r=>i.createBindGroup({layout:G.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:n.grid}},{binding:1,resource:{buffer:x}},{binding:2,resource:{buffer:n.desc}},{binding:3,resource:{buffer:n.desc2}},{binding:4,resource:{buffer:n.tc}},{binding:5,resource:{buffer:w}},{binding:6,resource:{buffer:n.co}},{binding:7,resource:{buffer:n.tm}},{binding:8,resource:{buffer:r}}]}),fe=(r,h,z,L,k)=>{i.queue.writeBuffer(x,0,new Uint32Array([a,l,c,h,C,L,k,0])),r.clearBuffer(w);const M=r.beginComputePass();M.setPipeline(G),M.setBindGroup(0,X(z)),M.dispatchWorkgroups(le,Math.ceil(k/4),Ge),M.end()},s=[];for(let r=0;r<l;r+=E){const h=Math.min(E,l-r),z=await re(y=>(fe(y,2,N,r,h),y.copyBufferToBuffer(w,0,O,0,t),O)),L=new Uint32Array(C*2);let k=0;for(let y=0;y<C;y++)L[C+y]=k,k+=z[y*2+1];if(k===0)continue;let M;for(let y=0;y<b.length;y++){const ge=L[C+H[y]],B=y+1<b.length?L[C+H[y+1]]:k;if(ge===B)continue;const f=await re(Y=>{M||(M=K(k*8,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC),i.queue.writeBuffer(n.co,0,L),fe(Y,3,M,r,h));const I=K((B-ge)*8,ye);return Y.copyBufferToBuffer(M,ge*8,I,0,I.size),I}),R=Array.from({length:A[y]},(Y,I)=>z[(H[y]+I)*2+1]);s.push(...j(f,R,V(b[y]),b[y],r,h))}M&&ee(M)}const U=oe($,Be,we,ae,he,ue,ue.length/4-1,v,m,d),o=(r,h)=>{const z=Ue.get(r);return z?{quad:!0,corners:z}:{quad:!1,corners:null}},g={perCategory:s,tables:U,sx:a,sy:l,sz:c},p=e?W(g,null,o):[];return console.log(`[GpuMeshBuilder][pull] ${s.reduce((r,h)=>r+h.tris,0).toLocaleString()} tris → ${p.length} pulling meshes in ${(performance.now()-P).toFixed(0)}ms (readback ${(s.reduce((r,h)=>r+h.tris*8,0)/1048576).toFixed(1)}MB)`),{meshes:p,stream:g}}finally{for(const n of Z)n.destroy()}}}export{Ke as GpuMeshBuilder};
