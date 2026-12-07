'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const web = path.join(root, 'dist/hosted-02');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'verification/hosted-02-manifest.json'), 'utf8'));
const digest = data => crypto.createHash('sha256').update(data).digest('hex');
function files(folder, prefix = '') {
  return fs.readdirSync(folder, {withFileTypes: true}).flatMap(entry => {
    assert.ok(!entry.isSymbolicLink(), 'Release symlinks are not permitted');
    const name = prefix + entry.name;
    return entry.isDirectory() ? files(path.join(folder, entry.name), name + '/') : [name];
  }).sort();
}
assert.deepEqual(files(web), Object.keys(manifest.files).sort(), 'Release allowlist changed');
for (const [name, expected] of Object.entries(manifest.files)) {
  const bytes = fs.readFileSync(path.join(web, name));
  assert.equal(bytes.length, expected.bytes, 'Byte length differs: ' + name);
  assert.equal(digest(bytes), expected.sha256, 'SHA256 differs: ' + name);
}
for (const [name, expected] of [
  ['assets/Konad-Fighter-Static-53.glb', manifest.defaultModel.sha256],
  ['assets/konad-rignet-demo.glb', manifest.demoModel.sha256]
]) assert.equal(digest(fs.readFileSync(path.join(root, name))), expected, 'Model differs: ' + name);
console.log(JSON.stringify({status: 'passed', build: manifest.build, files: Object.keys(manifest.files).length,
  bytes: Object.values(manifest.files).reduce((sum, row) => sum + row.bytes, 0),
  scope: 'Exact bytes of the original hosted-02 release and both source models; not visual or physical-device validation.'}, null, 2));
