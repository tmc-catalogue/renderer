import { J as s } from "./index-cb108172.mjs";
import "three";
import "nucleation";
async function h(i) {
  const a = /* @__PURE__ */ new Map();
  try {
    const o = await s.loadAsync(await i.arrayBuffer());
    for (const t of Object.values(o.files)) {
      if (t.dir || !t.name.endsWith(".hex"))
        continue;
      const r = await t.async("string");
      for (const [, e, c] of r.matchAll(
        /^([0-9a-f]{4,6}):([0-9a-f]{32}|[0-9a-f]{64}|[0-9a-f]{96}|[0-9a-f]{128})\r?$/gim
      )) {
        const n = Number.parseInt(e, 16);
        n <= 1114111 && a.set(n, c);
      }
    }
  } catch {
  }
  return a;
}
export {
  h as readUnihexArchive
};
