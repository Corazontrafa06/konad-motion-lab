'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../src/mocap-core.cjs');
const {LIMITS, validateVideoFile, validateMetadata, canvasSize, samplingPlan, clampDt, TimestampClock,
  coverage, uniqueClipName, clipRows, boneOptions, buildClipData} = core;
const bones = [{name: 'Hips', binding: 'hip-uuid'}, {name: 'LeftArm', binding: 'arm-uuid'}];
const pose = (q = [0, 0, 0, 1], y = 1) => ({quaternions: {Hips: [0, 0, 0, 1], LeftArm: q.slice()}, positions: {Hips: [0, y, 0]}});
const build = changes => buildClipData({times: [0, .5, 1], frames: [pose(), pose(), pose()], rest: pose(), bones, hip: 'Hips', ...changes});
test('local video identity is bounded and MIME/extension checked without changing input', () => {
  assert.deepEqual(validateVideoFile({name: '<x>.mp4', size: LIMITS.videoBytes, type: ''}), {name: '<x>.mp4', size: LIMITS.videoBytes});
  assert.equal(validateVideoFile({name: 'camera', size: 1, type: 'video/webm'}).size, 1);
  for (const f of [null, {name: 'x.mp4', size: 0}, {name: 'x.mp4', size: LIMITS.videoBytes + 1}, {name: 'x.html', size: 1, type: 'text/html'}, {name: 'x.mp4', size: NaN}]) assert.throws(() => validateVideoFile(f));
});
test('metadata finite and downscaled canvas keeps aspect and at most 640px', () => {
  assert.deepEqual(validateMetadata(2, 1920, 1080), {duration: 2, width: 1920, height: 1080});
  assert.deepEqual(canvasSize(1920, 1080), {width: 640, height: 360});
  assert.deepEqual(canvasSize(1080, 1920), {width: 360, height: 640});
  assert.deepEqual(canvasSize(1, 65535), {width: 1, height: 640});
  for (const a of [[Infinity, 1, 1], [0, 10, 10], [1, 0, 10], [1, 65536, 1], [1, 10.5, 10]]) assert.throws(() => validateMetadata(...a));
});
test('sample plan uses exact endpoints, strict float32 times and an inclusive 901-sample bound at 30fps', () => {
  const p = samplingPlan(40, 3, 33, 30); assert.equal(p.count, 901); assert.equal(p.times.at(-1), 30); assert.equal(p.mediaTimes[0], 3); assert.equal(p.mediaTimes.at(-1), 33);
  const q = samplingPlan(2, .1, .52, 12); assert.equal(q.times[0], 0); assert.ok(Math.abs(q.times.at(-1) - .42) < 1e-12);
  for (const a of [[40, 0, 31, 24], [1, 0, 2, 24], [2, 2, 1, 24], [2, -1, 1, 24], [2, 0, 1, 31], [2, 0, 1, 11], [2, 0, 1, NaN]]) assert.throws(() => samplingPlan(...a));
});
test('VIDEO timestamps strictly increase across backwards seeks, duplicate frames and resetMedia', () => {
  const clock = new TimestampClock(); const values = [0, 0, .2, .1, 10, 0].map(t => clock.next(t));
  clock.resetMedia(); values.push(clock.next(0)); assert.ok(values.every((v, i) => i === 0 || v > values[i - 1]));
  assert.throws(() => clock.next(-1)); assert.throws(() => clock.next(Infinity));
  assert.equal(clampDt(1), .25); assert.equal(clampDt(-1), 1 / 24); assert.equal(clampDt(NaN), 1 / 24);
});
test('coverage gate requires >=65 percent and at least 2 real detections', () => {
  assert.equal(coverage(20, 13).accepted, true); assert.equal(coverage(20, 12).accepted, false); assert.equal(coverage(1, 1).accepted, false);
  assert.throws(() => coverage(1, 2)); assert.throws(() => coverage(0, 0));
});
test('bone options do not silently choose duplicate or empty names', () => {
  const options = boneOptions([{name: 'Hips'}, {name: ''}, {name: 'Arm'}, {name: 'Arm'}]);
  assert.deepEqual(options.map(x => x.disabled), [false, true, true, true]);
  assert.equal(options[0].name, 'Hips'); assert.ok(options[2].label.includes('duplikat'));
});
test('clip display metadata is detached; duplicate names are unique and bounded', () => {
  const clips = [{name: 'Motion', duration: 1, tracks: [1]}];
  assert.equal(uniqueClipName('Motion', clips), 'Motion_2'); assert.equal(uniqueClipName('', clips), 'Video_Mocap');
  assert.ok(uniqueClipName('x'.repeat(500), clips).length <= 80);
  assert.deepEqual(clipRows(clips), [{index: 0, name: 'Motion', duration: 1, tracks: 1}]);
});
test('baked tracks include every actual bone and hip position, with UUID bindings and local values', () => {
  const result = build(); assert.equal(result.tracks.length, 3); assert.equal(result.duration, 1); assert.equal(result.detected, 3);
  assert.deepEqual(result.tracks.map(t => t.name), ['hip-uuid.quaternion', 'arm-uuid.quaternion', 'hip-uuid.position']);
  assert.deepEqual(result.tracks[2].values, [0, 1, 0, 0, 1, 0, 0, 1, 0]);
});
test('quaternion signs have continuity; gaps hold prior local pose without mutating captures', () => {
  const a = pose([0, 0, 0, -1], 2), b = pose([0, .70710678, 0, .70710678], 3);
  const before = JSON.stringify([a, b]);
  assert.throws(() => build({times: [0, .2, .4, .6, 1], frames: [null, a, null, b, b]}), /Bake ditolak/);
  const result = build({times: [0, .1, .2, .3, .4, .5, 1], frames: [null, a, null, b, b, b, b]});
  const q = result.tracks[1].values;
  assert.equal(q[3], 1); assert.equal(q[7], 1); assert.equal(q[11], 1);
  for (let i = 4; i < q.length; i += 4) assert.ok(q.slice(i, i + 4).reduce((s, v, k) => s + v * q[i - 4 + k], 0) >= 0);
  assert.deepEqual(result.tracks[2].values.slice(0, 9), [0, 1, 0, 0, 2, 0, 0, 2, 0]);
  assert.equal(JSON.stringify([a, b]), before);
});
test('invalid finite values, precision, missing bones and conflicting UUIDs fail before clip creation', () => {
  const invalid = pose([NaN, 0, 0, 1]); assert.throws(() => build({frames: [invalid, invalid, invalid]}));
  assert.throws(() => build({frames: [null, null, null]}), /Bake ditolak/);
  assert.throws(() => build({times: [0, .5, .5]}), /increase/);
  assert.throws(() => build({frames: [pose([0, 0, 0, 0]), pose(), pose()]}));
  assert.throws(() => build({bones: [{name: 'Hips', binding: 'same'}, {name: 'LeftArm', binding: 'same'}]}));
  assert.throws(() => build({rest: {quaternions: {}, positions: {}}}));
});
test('interior gap interpolation SLERPs quaternions and LERPs hip position smoothly', () => {
  const a = pose([0, 0, 0, 1], 2), b = pose([0, .70710678, 0, .70710678], 4);
  const res = build({times: [0, .2, .4, .6, .8, 1], frames: [a, null, b, b, b, null], interpolateGaps: true});
  // Frame 1 (t=0.2) is halfway between frame 0 (y=2) and frame 2 (y=4) -> y=3
  assert.ok(Math.abs(res.tracks[2].values[4] - 3) < 1e-6);
  // Arm quaternion at frame 1 should be halfway (45 deg around Y -> sin(22.5 deg) ~ 0.38268)
  const qMid = res.tracks[1].values.slice(4, 8);
  assert.ok(Math.abs(qMid[1] - Math.sin(Math.PI / 8)) < 1e-4);
  assert.ok(Math.abs(Math.hypot(...qMid) - 1) < 1e-6);
  // Trailing null at frame 5 holds last valid frame (y=4)
  assert.ok(Math.abs(res.tracks[2].values[16] - 4) < 1e-6);
});
