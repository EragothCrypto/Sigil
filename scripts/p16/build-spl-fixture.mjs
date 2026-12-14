import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
const api = new URL('../../artifacts/api-server/', import.meta.url);
const {build}=createRequire(new URL('package.json',api))('esbuild');
await build({
  entryPoints:[fileURLToPath(new URL('./spl-litesvm-fixture.mjs',import.meta.url))],
  outfile:fileURLToPath(new URL('../../tmp/p16-tools/verify-spl.cjs',import.meta.url)),
  bundle:true,platform:'node',format:'cjs',target:'node24',external:['litesvm'],
  nodePaths:[fileURLToPath(new URL('node_modules/',api))],
});
