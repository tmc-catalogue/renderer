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
});
await viewer.load("/build.litematic");
```

## Credits

- [Schem-at](https://github.com/Schem-at/schematic-renderer): Original renderer.
- [Shulkr](https://www.shulkr.com): Design inspiration, some shader code.
- [RexxStone](https://www.youtube.com/RexxStone): [Redstone Tweaks 2.5.6](https://modrinth.com/version/A19pA3wb) resource pack under [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/).

## License

[AGPL-3.0-only](LICENSE)
