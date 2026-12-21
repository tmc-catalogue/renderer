# Schematic Renderer

TMC Catalogue's browser-based 3D viewer and rendering library for Minecraft schematics. Open Litematica (`.litematic`), Sponge schematic (`.schem`), and Java structure (`.nbt`) files to inspect blocks, view individual layers, and take screenshots.

## Static entities

The viewer loads entities automatically. It shows mobs, boats, minecarts, passengers, armor stands, item frames, paintings, dropped items, projectiles, and block, item, and text displays. Layer views include entities whose saved positions fall inside the selected range.

Models stay in a static pose. Items use flat inventory sprites. Some newer mobs use similar models or simplified geometry, and equipment, passenger placement, and text formatting are approximate. The viewer skips unsupported IDs and does not simulate AI, movement, or particles.

## Run the viewer locally

```sh
git clone https://github.com/tmc-catalogue/renderer.git
cd renderer
bun install
bun run start
```

Open [the local viewer](http://localhost:4000/viewer.html) and drop a schematic file onto the page. You can also paste a schematic URL into the viewer.

Open [the entity gallery](http://localhost:4000/entities.html) to browse 159 examples. Select **Screenshot lineup** for a 4K grid or a single-row PNG. The lineup scales each model to fit. Run `node scripts/entity-gallery.mjs` to regenerate the sample schematic and its index.

## Embed the viewer

```sh
npm install github:tmc-catalogue/renderer
```

Serve `node_modules/schematic-renderer/dist/pack.zip` at `/pack.zip` for vanilla textures. Give the viewer container a height and serve a schematic at `/build.litematic`.

```js
import { createSchematicViewer } from "schematic-renderer";

const viewer = await createSchematicViewer(document.querySelector("#viewer"), {
	vanillaPackUrl: "/pack.zip",
	entitiesVisible: true,
	rendererOptions: { enableAnimatedTextures: true },
});
await viewer.load("/build.litematic");
```

Entities are visible by default. Call `viewer.setEntitiesVisible(false)` to hide them and their hitboxes, and read `viewer.entitiesVisible` for the current setting. The example opts into texture animation, which defaults to off.

`viewer.pick(clientX, clientY)` returns the nearest visible entity or block, or `null`. Entity results include a namespaced `id`, fractional schematic `position`, and decoded `nbt`. Pass the original result to `highlightEntity` while its view is active.

```js
const hit = viewer.pick(event.clientX, event.clientY);
if (hit?.kind === "entity") viewer.highlightEntity(hit);
else viewer.highlightBlock(hit?.position ?? null);
```

Use `viewer.getMaterialList()` for the full build, including hidden entities and layers. Its `items` include placeable entities such as item frames, and its `notes` include counts for mobs and other setup requirements. For block replacement, use `viewer.getMaterials()` and `viewer.pickBlock()`.

## Credits

- [Schem-at](https://github.com/Schem-at/schematic-renderer): Original renderer.
- [Shulkr](https://www.shulkr.com): Design inspiration, some shader code.
- [RexxStone](https://www.youtube.com/RexxStone): [Redstone Tweaks 2.5.7](https://modrinth.com/version/qvYbloXf) resource pack under [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/).

## License

[AGPL-3.0-only](LICENSE)
