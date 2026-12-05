// Bundles the command-line scripts (and everything they import) into single files, so they can run
// inside the production Docker image, which has no node_modules of its own:
//   node .output/scripts/import.mjs                  legacy import
//   node .output/server/scripts/create-admin.mjs     first administrator
//   node .output/server/scripts/seed-demo.mjs        demo accounts (NUXT_DEMO_MODE=true only)
// The account scripts live under .output/server/ so they find @node-rs/argon2 (a native module,
// not bundled) in .output/server/node_modules, which Nitro fills for the server.
// Runs after `nuxt build` (see the "build" script in package.json).
// esbuild is already installed as a dependency of tsx.
import { build } from 'esbuild'

const common = {
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  // pg tries to load the optional native driver; it is never used. argon2 ships a native binary.
  external: ['pg-native', '@node-rs/argon2'],
  // Some bundled CommonJS packages call require(); give the ES module a require function.
  banner: { js: 'import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);' },
  legalComments: 'none',
  logLevel: 'warning',
}

await build({ ...common, entryPoints: ['scripts/import.ts'], outfile: '.output/scripts/import.mjs' })
await build({ ...common, entryPoints: ['scripts/create-admin.ts'], outfile: '.output/server/scripts/create-admin.mjs' })
await build({ ...common, entryPoints: ['scripts/seed-demo.ts'], outfile: '.output/server/scripts/seed-demo.mjs' })
console.log('scripts bundled: .output/scripts/import.mjs, .output/server/scripts/{create-admin,seed-demo}.mjs')
