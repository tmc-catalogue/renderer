import { defineConfig } from 'vite';
import wasm from 'vite-plugin-wasm';
import topLevelAwait from 'vite-plugin-top-level-await';
import path from 'path';
import fs from 'fs';
import { entityModels } from './scripts/entity-models-plugin.mjs';

const publicAssetsDir = path.resolve(__dirname, 'test/public');
const benchmarkDirs = new Set(['gpu-mesher', 'schematics']);

const libraryPublicAssets = () => ({
  name: 'library-public-assets',
  apply: 'build',
  writeBundle({ dir, format }) {
    // The ES and UMD bundles share one output directory.
    if (format !== 'es') return;
    fs.cpSync(publicAssetsDir, dir, {
      recursive: true,
      filter: (source) => !benchmarkDirs.has(path.relative(publicAssetsDir, source)),
    });
  },
});

// Inlines .wasm files as base64 data URLs so the library bundle is self-contained.
const wasmInlinePlugin = () => ({
  name: 'wasm-inline',
  enforce: 'pre',
  transform(_code, id) {
    const cleanId = id.split('?')[0];
    if (cleanId.endsWith('.wasm')) {
      const base64 = fs.readFileSync(cleanId).toString('base64');
      return {
        code: `export default "data:application/wasm;base64,${base64}";`,
        map: null,
      };
    }
  },
});

export default defineConfig({
  server: {
    port: 4000,
    open: false,
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'credentialless',
    },
    fs: {
      allow: ['..', '../..'],
    },
  },
  root: './test/pages',
  publicDir: publicAssetsDir,
  build: {
    outDir: '../../dist',
    copyPublicDir: false,
    lib: {
      entry: path.resolve(__dirname, 'src/index.ts'),
      name: 'SchematicRenderer',
      fileName: (format) => `schematic-renderer.${format}.js`,
      formats: ['es', 'umd'],
    },
    sourcemap: false,
    rollupOptions: {
      external: ['three', 'nucleation'],
      output: {
        globals: {
          three: 'THREE',
          nucleation: 'Nucleation',
        },
      },
    },
  },
  plugins: [
    entityModels(path.resolve(__dirname, 'src/cubane/models.json')),
    libraryPublicAssets(),
    wasmInlinePlugin(),
    // topLevelAwait(), // TEMP: plugin crashes lib build (missing field `type`) — testing without
    wasm(),
  ],
  define: {
    'process.env': {},
    'global': 'globalThis',
  },
  optimizeDeps: {
    exclude: ['nucleation', '@wasm/minecraft_schematic_utils', '@ffmpeg/ffmpeg', '@ffmpeg/util'],
  },
  worker: {
    // Vite 4 inline workers are classic scripts; ES output leaves import.meta in the WASM glue.
    format: 'iife',
    plugins: [wasmInlinePlugin()],
  },
  test: {
    root: './',
    globals: true,
    environment: 'happy-dom',
    include: ['src/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts}'],
    exclude: ['node_modules', 'dist', 'test/pages'],
    setupFiles: ['./src/test/setup.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov', 'html'],
      reportsDirectory: './coverage',
      exclude: [
        'node_modules/',
        'dist/',
        'test/',
        '**/*.d.ts',
        '**/*.test.ts',
        '**/*.spec.ts',
        '**/index.ts',
        'src/test/**',
      ],
    },
  }
});
