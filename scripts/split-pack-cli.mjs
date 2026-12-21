#!/usr/bin/env node
// npx schematic-renderer-split-pack <pack.zip> <outDir>  (see split-pack.mjs)
import { writeSplitPack } from "./split-pack.mjs";

const [input, outDir] = process.argv.slice(2);
if (!input || !outDir) {
	console.error("usage: schematic-renderer-split-pack <pack.zip> <outDir>");
	process.exit(1);
}
const { coreBytes, files } = await writeSplitPack(input, outDir);
console.log(`core pack ${(coreBytes / 1e6).toFixed(2)} MB, ${files} files on demand`);
