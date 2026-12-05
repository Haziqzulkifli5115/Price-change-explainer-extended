// Bundles scripts/import.ts (and everything it imports: exceljs, decimal.js, pg, drizzle)
// into one file, .output/scripts/import.mjs, so the import can run inside the production
// Docker image, which has no node_modules: `node .output/scripts/import.mjs`.
// Runs after `nuxt build` (see the "build" script in package.json).
// esbuild is already installed as a dependency of tsx.
import { build } from 'esbuild'

await build({
  entryPoints: ['scripts/import.ts'],
  outfile: '.output/scripts/import.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  // pg tries to load the optional native driver; it is never used.
  external: ['pg-native'],
  // Some bundled CommonJS packages call require(); give the ES module a require function.
  banner: { js: 'import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);' },
  legalComments: 'none',
  logLevel: 'warning',
})
console.log('import script bundled: .output/scripts/import.mjs')
