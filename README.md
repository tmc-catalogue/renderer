# Schematic Renderer

TMC Catalogue's browser-based 3D viewer and rendering library for Minecraft schematics. Open Litematica (`.litematic`), Sponge schematic (`.schem`), and Java structure (`.nbt`) files to inspect blocks, view individual layers, and take screenshots.

## Run the viewer locally

```sh
git clone https://github.com/tmc-catalogue/renderer.git
cd renderer
bun install
bun run start
```

Open [the local viewer](http://localhost:4000/viewer.html) and drop a schematic file onto the page. You can also paste a schematic URL into the viewer.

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
