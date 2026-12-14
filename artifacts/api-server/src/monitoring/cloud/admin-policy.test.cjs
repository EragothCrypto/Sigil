const {test} = require('node:test');
const assert = require('node:assert/strict');
const {buildSync} = require('esbuild');
const vm = require('node:vm');

test('admin policy requires both exact MFA assurance and exact scoped operator role', () => {
  const {outputFiles: [bundle]} = buildSync({entryPoints: [`${__dirname}/admin-policy.ts`], bundle: true,
    platform: 'node', format: 'cjs', write: false});
  const module = {exports: {}};
  vm.runInNewContext(bundle.text, {module, exports: module.exports});
  const {allowsAdminStatus} = module.exports;
  const valid = {acr: '2', sigil_operator_roles: ['staging-status-reader']};
  assert.equal(allowsAdminStatus(valid), true);
  for (const denied of [{}, {...valid, acr: '1'}, {...valid, acr: 2}, {...valid, acr: '3'},
    {...valid, sigil_operator_roles: 'staging-status-reader'}, {...valid, sigil_operator_roles: ['admin']},
    {...valid, sigil_operator_roles: ['staging-status-reader', 42]}]) assert.equal(allowsAdminStatus(denied), false);
});
