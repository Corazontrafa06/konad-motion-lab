'use strict';
// Build only an explicit static allowlist. Never copy the project root to hosting.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const esbuild = require('esbuild');
const base = __dirname;
const output = path.join(base, 'dist/hosted-02');
const reports = path.join(base, 'reports');
const digest = buffer => crypto.createHash('sha256').update(buffer).digest('hex');
const staticModel = path.join(base, 'assets/Konad-Fighter-SF4-66.glb');
const modularModel = path.join(base, 'assets/Konad-SF4-Modular-93.glb');
const demoModel = path.join(base, 'assets/konad-rignet-demo.glb');
const model = fs.readFileSync(staticModel), modular = fs.readFileSync(modularModel), demo = fs.readFileSync(demoModel);
if (digest(model) !== 'a9a7a9ca27fa2042616b7dd988955ed2222b9d1c101a9ed7db9f5406bd6ca816') throw new Error('Static source hash mismatch');
if (digest(demo) !== 'b2f85a725990a79efdc12313c7123ae4066dc37b43d471bcd757e359f6c51802') throw new Error('Demo source hash mismatch');
const result = esbuild.buildSync({entryPoints: [path.join(base, 'src/main.js')], bundle: true, write: false,
  platform: 'browser', format: 'iife', target: ['es2022'], minify: true, legalComments: 'inline',
  nodePaths: [path.join(base, 'node_modules')]});
const app = result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const asset = 'window.__MOTION_ASSET__=' + JSON.stringify({name: path.basename(staticModel), sha256: digest(model), data: model.toString('base64')}) + ';';
const styles = fs.readFileSync(path.join(base, 'web/style.css'), 'utf8') + '\n' + fs.readFileSync(path.join(base, 'web/mocap.css'), 'utf8');
let html = fs.readFileSync(path.join(base, 'web/index.template.html'), 'utf8');
for (const [marker, text] of [
  ['/*__STYLES__*/', styles], ['<!--__MOCAP_PANEL__-->', fs.readFileSync(path.join(base, 'web/mocap-panel.html'), 'utf8')],
  ['/*__ASSET__*/', asset], ['/*__APP__*/', app]
]) {
  if (html.split(marker).length !== 2) throw new Error('Template marker missing or duplicated: ' + marker);
  html = html.replace(marker, () => text);
}
fs.mkdirSync(output, {recursive: true}); fs.mkdirSync(reports, {recursive: true});
const files = {};
function emit(name, data) {
  if (/^\.|(^|\/)\.\.|\\|(^|\/)(auth|token|credentials|sessions)(\/|\.)/i.test(name)) throw new Error('Unsafe publish path');
  const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
  const dest = path.join(output, name); fs.mkdirSync(path.dirname(dest), {recursive: true}); fs.writeFileSync(dest, buffer);
  files[name] = {bytes: buffer.length, sha256: digest(buffer)};
}
emit('index.html', html);
emit('assets/Konad-SF4-Modular-93.glb', modular);
emit('assets/konad-rignet-demo.glb', demo);
for (const name of ['vision_bundle.mjs', 'pose_landmarker_full.task', 'pose_landmarker_lite.task', 'wasm/vision_wasm_internal.js', 'wasm/vision_wasm_internal.wasm',
  'wasm/vision_wasm_nosimd_internal.js', 'wasm/vision_wasm_nosimd_internal.wasm']) {
  emit('vendor/mediapipe/' + name, fs.readFileSync(path.join(base, 'vendor/mediapipe', name)));
}
const csp = "default-src 'none'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self' blob: data:; media-src blob:; worker-src 'self' blob:; font-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
emit('vercel.json', JSON.stringify({version: 2, framework: null, buildCommand: null, outputDirectory: '.',
  headers: [{source: '/(.*)', headers: [
    {key: 'Content-Security-Policy', value: csp}, {key: 'X-Content-Type-Options', value: 'nosniff'},
    {key: 'Referrer-Policy', value: 'no-referrer'}, {key: 'X-Frame-Options', value: 'DENY'},
    {key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()'}
  ]}, {source: '/vendor/(.*)', headers: [{key: 'Cache-Control', value: 'public, max-age=86400'}]}]}, null, 2) + '\n');
const threeLicense = fs.readFileSync(path.join(base, 'node_modules/three/LICENSE'), 'utf8');
const mpLicense = fs.readFileSync(path.join(base, 'reference/mediapipe-LICENSE.txt'), 'utf8');
emit('LICENSES.txt', 'Three.js r180 — MIT\n' + threeLicense + '\nMediaPipe Tasks Vision 0.10.32 — Apache-2.0\n' + mpLicense +
  '\nMediaPipe pose_landmarker_full model: https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task' +
  '\nMediaPipe pose_landmarker_lite model: https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task\n');
const manifest = {schema: 1, build: 'hosted-02', defaultModel: {name: path.basename(staticModel), sha256: digest(model), triangles: 30027, joints: 66, animations: 4, clips: ['CombatIdle', 'JabCross', 'RoundhouseKick', 'HookUppercut']},
  modularModel: {name: path.basename(modularModel), sha256: digest(modular), triangles: 43320, joints: 94, slots: 8, physicsBones: 25, animations: 7, clips: ['CombatIdle', 'WalkForward', 'JabCross', 'RoundhouseKick', 'Jump', 'BlockGuard', 'Roll']},
  demoModel: {sha256: digest(demo), joints: 25, clips: ['Jab', 'Cross', 'Hook', 'FrontKick']},
  localInputPolicy: 'Local GLB/video stay in-browser. Only the shipped defaults and engine assets are published.', files};
fs.writeFileSync(path.join(reports, 'build-hosted-02.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(JSON.stringify({output, files: Object.keys(files).length, bytes: Object.values(files).reduce((s, f) => s + f.bytes, 0), defaultHash: digest(model)}, null, 2));
