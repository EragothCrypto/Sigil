import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {compileFunction} from 'node:vm';

export function loadWorkerModule(contents) {
  const requireApi = createRequire(new URL('../../artifacts/api-server/package.json', import.meta.url));
  const {buildSync} = requireApi('esbuild');
  const {outputFiles: [bundle]} = buildSync({stdin: {contents,
    resolveDir: fileURLToPath(new URL('../../artifacts/api-server/src/monitoring/jobs/', import.meta.url))},
    bundle: true, packages: 'external', format: 'cjs', platform: 'node', write: false, logLevel: 'silent'});
  const entry = {exports: {}};
  compileFunction(bundle.text, ['module', 'exports', 'require'])(entry, entry.exports, requireApi);
  return entry.exports;
}
