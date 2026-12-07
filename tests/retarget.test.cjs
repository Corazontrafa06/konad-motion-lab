'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');
const esbuild = require('esbuild');
const threePath = require.resolve('three');
const THREE = require(threePath);
// Bundle in memory; use the already installed Three for BOTH fixtures and solver.
// No model files, downloads, temporary build files, DOM, Blender or browser.
const source = path.resolve(__dirname, '../src/retarget.js');
const compiled = esbuild.buildSync({entryPoints: [source], bundle: true, platform: 'node', format: 'cjs',
  write: false, alias: {three: threePath}, external: [threePath]}).outputFiles[0].text;
const solverModule = new Module(source, module);
solverModule.filename = source;
solverModule.paths = module.paths;
solverModule._compile(compiled, source);
const {PoseRetargeter} = solverModule.exports;

const DEFAULT_NAMES = {
  hips: 'Hips', spine: 'Spine', chest: 'Chest', head: 'Head',
  upperArmL: 'LeftArm', forearmL: 'LeftForeArm', handL: 'LeftHand',
  upperArmR: 'RightArm', forearmR: 'RightForeArm', handR: 'RightHand',
  thighL: 'LeftUpLeg', shinL: 'LeftLeg', footL: 'LeftFoot',
  thighR: 'RightUpLeg', shinR: 'RightLeg', footR: 'RightFoot'
};
const RIGNET_NAMES = {
  hips: 'root', spine: 'root_dup_1', chest: 'joint_9', head: 'joint_8',
  upperArmL: 'joint_7', forearmL: 'joint_2', handL: 'joint_3',
  upperArmR: 'joint_18', forearmR: 'joint_13', handR: 'joint_14',
  thighL: 'joint_0', shinL: 'joint_5', footL: 'joint_4',
  thighR: 'joint_11', shinR: 'joint_16', footR: 'joint_15'
};
const v = a => new THREE.Vector3(...a);
const clone = value => JSON.parse(JSON.stringify(value));
const zero = new THREE.Quaternion();

function close(actual, expected, tolerance = 1e-7) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} != ${expected} (+/- ${tolerance})`);
}
function vectorClose(actual, expected, tolerance = 1e-7) {
  close(actual.distanceTo(expected), 0, tolerance);
}
function quaternionClose(a, b, tolerance = 1e-6) { close(a.angleTo(b), 0, tolerance); }
function worldDirection(a, b) {
  a.updateWorldMatrix(true, true);
  return b.getWorldPosition(new THREE.Vector3()).sub(a.getWorldPosition(new THREE.Vector3())).normalize();
}
function worldQuaternion(bone) { return bone.getWorldQuaternion(new THREE.Quaternion()).normalize(); }

// A synthetic tree, not an asset proxy. World-model rest coordinates stay the
// same even when the individual bones have non-identity rest-local rotations.
function rig(options = {}) {
  const wrapper = new THREE.Group();
  wrapper.position.set(3, -.7, 2);
  wrapper.scale.setScalar(options.scale ?? 1);
  wrapper.rotation.set(...(options.wrapperRotation || [0, 0, 0]));
  const root = new THREE.Group();
  root.name = 'syntheticModel';
  root.rotation.y = options.facing ?? 0;
  root.position.set(.1, .2, -.1);
  wrapper.add(root);
  wrapper.updateMatrixWorld(true);
  const names = options.names || DEFAULT_NAMES;
  const bones = {};
  const add = (key, parent, position, name = names[key]) => {
    const bone = new THREE.Bone();
    bone.name = name;
    parent.add(bone);
    root.updateWorldMatrix(true, true);
    const desiredWorld = root.localToWorld(v(position));
    bone.position.copy(parent.worldToLocal(desiredWorld));
    if (options.restRotations && names[key]) bone.rotation.set(.11, -.07, .04);
    bone.updateMatrix();
    root.updateWorldMatrix(true, true);
    bones[key] = bone;
    return bone;
  };
  const hips = add('hips', root, [0, 1, 0]);
  const spine = add('spine', hips, [0, 1.25, 0]);
  const chest = add('chest', spine, [0, 1.55, 0]);
  const head = add('head', chest, [0, 1.95, 0]);
  if (options.children !== false) add('headEnd', head, [0, 2.1, 0], 'Head_end');
  for (const [suffix, sign, side] of [['L', 1, 'Left'], ['R', -1, 'Right']]) {
    const arm = add('upperArm' + suffix, chest, [.35 * sign, 1.7, 0]);
    const forearm = add('forearm' + suffix, arm, [.8 * sign, 1.7, 0]);
    const hand = add('hand' + suffix, forearm, [1.2 * sign, 1.7, 0]);
    const thigh = add('thigh' + suffix, hips, [.18 * sign, 1, 0]);
    const shin = add('shin' + suffix, thigh, [.18 * sign, .55, 0]);
    const foot = add('foot' + suffix, shin, [.18 * sign, .1, 0]);
    if (options.children !== false) {
      add('finger' + suffix, hand, [1.35 * sign, 1.7, 0], side + 'HandIndex1');
      add('toe' + suffix, foot, [.18 * sign, .1, .2], side + 'ToeBase');
    }
  }
  for (let i = Object.keys(bones).length; i < (options.count || 21); i++) {
    add('extra' + i, bones.handL, [1.2 + (i + 1) * .002, 1.7, .01], 'unmapped_' + i);
  }
  root.updateWorldMatrix(true, true);
  return {wrapper, root, bones, solver: new PoseRetargeter(root)};
}

const CANONICAL = {
  7: [.08, 2, 0], 8: [-.08, 2, 0],
  11: [.35, 1.7, 0], 12: [-.35, 1.7, 0],
  13: [.8, 1.7, 0], 14: [-.8, 1.7, 0],
  15: [1.2, 1.7, 0], 16: [-1.2, 1.7, 0],
  19: [1.35, 1.7, 0], 20: [-1.35, 1.7, 0],
  23: [.18, 1, 0], 24: [-.18, 1, 0],
  25: [.18, .55, 0], 26: [-.18, .55, 0],
  27: [.18, .1, 0], 28: [-.18, .1, 0],
  31: [.18, .1, .2], 32: [-.18, .1, .2]
};
function landmarks(changes = {}, yaw = 0) {
  const coords = {...CANONICAL, ...changes};
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
  return Array.from({length: 33}, (_, i) => {
    const p = v(coords[i] || [0, 2, 0]).applyQuaternion(q);
    return {x: p.x, y: -p.y, z: -p.z, visibility: 1, presence: 1};
  });
}
function image(hipY = .65, shoulderY = .35) {
  const points = Array.from({length: 33}, () => ({x: .5, y: .5, z: 0, visibility: 1, presence: 1}));
  for (const i of [11, 12]) Object.assign(points[i], {x: i === 11 ? .6 : .4, y: shoulderY});
  for (const i of [23, 24]) Object.assign(points[i], {x: i === 23 ? .55 : .45, y: hipY});
  return points;
}
function apply(solver, points = landmarks(), im = null, options = {}) {
  return solver.apply(points, im, {smoothing: 0, hipDrop: false, ...options});
}
function modelDirection(solver, a, b) {
  return v(b).sub(v(a)).normalize().applyQuaternion(solver._basis);
}
function finiteCapture(solver) {
  const capture = solver.capture();
  for (const q of Object.values(capture.quaternions)) {
    assert.ok(q.every(Number.isFinite));
    close(Math.hypot(...q), 1);
  }
  for (const p of Object.values(capture.positions)) assert.ok(p.every(Number.isFinite));
}

// Mapping and export schema.
test('named 53-bone human / case and Mixamo colon prefixes map all 16 exact roles, never fingers', () => {
  const names = Object.fromEntries(Object.entries(DEFAULT_NAMES).map(([key, name]) => [key, 'miXamorig:' + name.toUpperCase()]));
  names.chest = 'mixamorig:Spine2';
  const {solver, bones, root} = rig({count: 53, names});
  assert.equal(solver.bones.length, 53);
  assert.deepEqual(solver.mapping, names);
  assert.deepEqual(solver.problems(), {missing: [], duplicates: [], ready: true});
  assert.equal(solver.roles.length, 16);
  assert.ok(solver.roles.every(r => r.key && r.label));
  assert.ok(solver.bones.every(b => b.isBone));
  assert.equal(solver.restTransforms.length, 54);
  assert.equal(solver.restTransforms[0].object, root);
  assert.equal(solver.mapping.handL, bones.handL.name);
  assert.notEqual(solver.mapping.handL, bones.fingerL.name);
  const capture = solver.capture();
  assert.equal(Object.keys(capture.quaternions).length, 53);
  assert.deepEqual(Object.keys(capture.positions), [names.hips]);
  capture.quaternions[names.hips][0] = 100;
  assert.equal(bones.hips.quaternion.x, 0);
});

test('RigNet exact 25-bone signature maps, but root or an incomplete signature does not', () => {
  const {solver} = rig({count: 25, names: RIGNET_NAMES});
  assert.deepEqual(solver.mapping, RIGNET_NAMES);
  assert.equal(solver.problems().ready, true);
  const names = {...RIGNET_NAMES, chest: 'not_the_signature'};
  const incomplete = rig({count: 25, names}).solver;
  assert.equal(incomplete.mapping.hips, '');
  assert.equal(incomplete.mapping.upperArmL, '');
  assert.equal(incomplete.problems().ready, false);
  const root = new THREE.Group(), bone = new THREE.Bone();
  bone.name = 'root'; root.add(bone);
  assert.equal(new PoseRetargeter(root).mapping.hips, '');
});

test('mapping edits reject invalid names and report missing/duplicate roles without mutating the model', () => {
  const {solver, bones} = rig();
  const mapping = {...solver.mapping};
  const capture = solver.capture();
  assert.equal(solver.setMapping('hips', 'does-not-exist'), false);
  assert.equal(solver.setMapping('fakeRole', bones.hips.name), false);
  assert.equal(solver.setMapping('head', null), false);
  assert.deepEqual(solver.mapping, mapping);
  assert.deepEqual(solver.capture(), capture);
  assert.equal(solver.setMapping('head', ''), true);
  assert.deepEqual(solver.problems().missing, ['head']);
  assert.equal(apply(solver).applied, false);
  assert.equal(solver.setMapping('head', bones.hips.name), true);
  assert.deepEqual(solver.problems().duplicates, [bones.hips.name]);
  assert.equal(solver.problems().ready, false);
  assert.equal(solver.setMapping('head', bones.head.name), true);
  assert.equal(solver.problems().ready, true);
  assert.equal(apply(solver).applied, true);
  solver.setMapping('head', bones.head.name); // Recomputes from REST, not the posed model.
  assert.equal(solver.problems().ready, true);
  assert.deepEqual(solver.capture(), capture);
});

test('duplicate bone names anywhere, including unmapped bones, prevent ambiguous export', () => {
  const {root, bones} = rig();
  bones.fingerR.name = bones.fingerL.name;
  const solver = new PoseRetargeter(root);
  assert.equal(solver.problems().ready, false);
  assert.ok(solver.problems().duplicates.includes(bones.fingerL.name));
  assert.equal(solver.setMapping('handL', bones.fingerL.name), false);
  assert.equal(apply(solver).reason, 'mapping-not-ready');
  assert.throws(() => solver.capture(), /unique/);
});

// Rest-based aim, parent conversion and finite frame handling.
test('rest-world aiming works for a +X-facing model, scaled/rotated parents and nonidentity rest quaternions', () => {
  const {solver, bones} = rig({facing: Math.PI / 2, scale: .023, wrapperRotation: [.2, -.4, .1], restRotations: true});
  const pose = landmarks({13: [.5, 1.95, .35], 15: [.7, 1.6, .65], 25: [.3, .65, .4]}, .47);
  assert.deepEqual(apply(solver, pose), {applied: true, usable: 33});
  for (const [role, child, from, to] of [
    ['upperArmL', 'forearmL', 11, 13], ['forearmL', 'handL', 13, 15],
    ['thighL', 'shinL', 23, 25], ['shinL', 'footL', 25, 27], ['footL', 'toeL', 27, 31], ['handL', 'fingerL', 15, 19]
  ]) {
    const a = pose[from], b = pose[to];
    const expected = new THREE.Vector3(b.x - a.x, a.y - b.y, a.z - b.z).normalize().applyQuaternion(solver._basis);
    vectorClose(worldDirection(bones[role], bones[child]), expected, 1e-6);
  }
  finiteCapture(solver);
});

test('hip yaw is retained through spine/chest rather than cancelled by vertical aim', () => {
  const {solver, bones} = rig();
  const yaw = .8;
  apply(solver, landmarks({}, yaw));
  const expected = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
  for (const role of ['hips', 'spine', 'chest', 'head']) quaternionClose(worldQuaternion(bones[role]), expected);
});

test('no cumulative quaternion/position drift; frames are absolute when smoothing is zero', () => {
  const {solver, bones} = rig({facing: Math.PI / 2, restRotations: true});
  const pose = landmarks({13: [.4, 2, .2], 15: [.5, 1.8, .6]});
  apply(solver, pose);
  const first = solver.capture();
  for (let i = 0; i < 100; i++) apply(solver, pose);
  for (const [name, quat] of Object.entries(first.quaternions)) {
    quaternionClose(new THREE.Quaternion(...solver.capture().quaternions[name]), new THREE.Quaternion(...quat));
  }
  for (const rest of solver.restTransforms) vectorClose(rest.object.position, rest.position);
  apply(solver, landmarks({13: [.2, 1.2, -.2], 15: [.7, 1, -.4]}));
  apply(solver, pose);
  for (const [name, quat] of Object.entries(first.quaternions)) {
    quaternionClose(new THREE.Quaternion(...solver.capture().quaternions[name]), new THREE.Quaternion(...quat));
  }
  assert.ok(bones.hips.scale.equals(new THREE.Vector3(1, 1, 1)));
});

test('invalid/low-confidence points never introduce NaN; unobserved limbs hold their prior orientation', () => {
  const {solver, bones} = rig();
  apply(solver, landmarks({13: [.5, 2, .2], 15: [.6, 1.8, .5]}));
  const previous = worldQuaternion(bones.forearmL);
  const pose = landmarks({14: [-.5, 1.4, .3]});
  pose[13].visibility = .1;
  pose[15].x = NaN;
  pose[19].presence = Infinity;
  pose[27].z = -Infinity;
  assert.equal(apply(solver, pose).usable, 29);
  quaternionClose(worldQuaternion(bones.forearmL), previous);
  finiteCapture(solver);
  const before = solver.capture();
  for (const invalid of [null, [], Array(32).fill({x: 0, y: 0, z: 0}), Array(33).fill(null), Array(33).fill({x: 0, y: 0, z: 0, visibility: 0})]) {
    assert.equal(apply(solver, invalid).applied, false);
    assert.deepEqual(solver.capture(), before);
  }
  const flat = Array.from({length: 33}, () => ({x: 0, y: 0, z: 0}));
  assert.equal(apply(solver, flat).applied, false);
  assert.deepEqual(solver.capture(), before);
  const huge = Array.from({length: 33}, (_, i) => ({x: i % 2 ? 1e308 : -1e308, y: 1e308, z: 0}));
  apply(solver, huge);
  finiteCapture(solver);
});

test('partly observed first frame is safe, missing optional hand/foot children do not fabricate motion', () => {
  const {solver, bones} = rig({children: false, count: 16});
  const rest = solver.capture();
  const pose = landmarks();
  pose[13].visibility = 0; pose[15].visibility = 0;
  assert.equal(apply(solver, pose).applied, true);
  assert.deepEqual(bones.forearmL.quaternion.toArray(), rest.quaternions[bones.forearmL.name]);
  assert.deepEqual(bones.handL.quaternion.toArray(), rest.quaternions[bones.handL.name]);
  assert.deepEqual(bones.footR.quaternion.toArray(), rest.quaternions[bones.footR.name]);
  finiteCapture(solver);
});

test('mirror swaps left/right landmark identities AND reflects spatial x (also with depth/yaw)', () => {
  const {solver, bones} = rig({facing: Math.PI / 2});
  const changes = {13: [.45, 2, .2], 15: [.55, 2.3, .5]};
  const pose = landmarks(changes, .3);
  apply(solver, pose, null, {mirror: true});
  const mirrored = solver.capture();
  const pairs = [0, 4, 5, 6, 1, 2, 3, 8, 7, 10, 9, 12, 11, 14, 13, 16, 15, 18, 17, 20, 19, 22, 21, 24, 23, 26, 25, 28, 27, 30, 29, 32, 31];
  const explicit = pairs.map(i => ({...pose[i], x: -pose[i].x}));
  solver.reset();
  apply(solver, explicit);
  assert.deepEqual(solver.capture(), mirrored);
  solver.reset();
  apply(solver, landmarks(changes), null, {mirror: true});
  const rightExpected = modelDirection(solver, [-.35, 1.7, 0], [-.45, 2, .2]);
  vectorClose(worldDirection(bones.upperArmR, bones.forearmR), rightExpected);
  vectorClose(worldDirection(bones.upperArmL, bones.forearmL), modelDirection(solver, [.35, 1.7, 0], [.8, 1.7, 0]));
});

test('smoothing retention is dt-aware at 24 vs 48 Hz and bad options stay finite', () => {
  const a = rig(), b = rig();
  apply(a.solver); apply(b.solver);
  const target = landmarks({13: [.4, 2, .3], 15: [.6, 2.2, .5]});
  for (let i = 0; i < 12; i++) apply(a.solver, target, null, {smoothing: .55, dt: 1 / 24});
  for (let i = 0; i < 24; i++) apply(b.solver, target, null, {smoothing: .55, dt: 1 / 48});
  quaternionClose(worldQuaternion(a.bones.upperArmL), worldQuaternion(b.bones.upperArmL));
  quaternionClose(worldQuaternion(a.bones.forearmL), worldQuaternion(b.bones.forearmL));
  apply(a.solver, target, null, {smoothing: NaN, dt: Infinity});
  a.solver.apply(target, null, null);
  finiteCapture(a.solver);
});

test('hip drop is calibrated, world-vertical only, bounded and converted through scaled/rotated parents', () => {
  const {solver, bones} = rig({scale: .12, wrapperRotation: [.3, -.2, .5], facing: Math.PI / 2});
  const restPositions = new Map(solver.bones.map(b => [b, b.position.clone()]));
  apply(solver, landmarks(), image(), {hipDrop: true});
  const baseline = bones.hips.getWorldPosition(new THREE.Vector3());
  apply(solver, landmarks(), image(.8), {hipDrop: true});
  const moved = bones.hips.getWorldPosition(new THREE.Vector3());
  vectorClose(moved.clone().sub(baseline), new THREE.Vector3(0, -.5 * solver._torsoHeight, 0));
  const once = bones.hips.position.clone();
  for (let i = 0; i < 30; i++) apply(solver, landmarks(), image(.8), {hipDrop: true});
  vectorClose(bones.hips.position, once);
  for (const [bone, pos] of restPositions) if (bone !== bones.hips) vectorClose(bone.position, pos);
  apply(solver, landmarks(), image(1e5), {hipDrop: true});
  const bounded = bones.hips.getWorldPosition(new THREE.Vector3()).sub(baseline);
  vectorClose(bounded, new THREE.Vector3(0, -solver.modelHeight * .5, 0));
  const invalidImage = image(); invalidImage[23].presence = 0;
  apply(solver, landmarks(), invalidImage, {hipDrop: true});
  vectorClose(bones.hips.getWorldPosition(new THREE.Vector3()).sub(baseline), bounded);
  apply(solver, landmarks(), image(.8), {hipDrop: false});
  vectorClose(bones.hips.getWorldPosition(new THREE.Vector3()), baseline);
  assert.deepEqual(solver.capture().positions[bones.hips.name], restPositions.get(bones.hips).toArray());
});

test('reset restores every tree node local p/q/s and root matrices, and clears smoothing/calibration', () => {
  const {solver, root, bones} = rig({scale: .1, restRotations: true});
  const restCapture = solver.capture(), restMatrix = root.matrixWorld.clone();
  apply(solver, landmarks(), image(), {hipDrop: true});
  apply(solver, landmarks({13: [.4, 2, .3]}), image(.8), {hipDrop: true});
  root.position.addScalar(10); root.scale.setScalar(3); root.rotation.x = .7;
  bones.fingerL.position.set(4, 5, 6); bones.head.scale.set(3, 4, 5);
  root.updateMatrixWorld(true);
  solver.reset();
  assert.deepEqual(solver.capture(), restCapture);
  assert.deepEqual(root.matrixWorld.elements, restMatrix.elements);
  for (const rest of solver.restTransforms) {
    vectorClose(rest.object.position, rest.position);
    quaternionClose(rest.object.quaternion, rest.quaternion);
    vectorClose(rest.object.scale, rest.scale);
  }
  apply(solver, landmarks(), image(.9), {hipDrop: true, smoothing: .9});
  vectorClose(bones.hips.position, solver.restTransforms.find(r => r.object === bones.hips).position);
  solver.restoreRest();
  assert.deepEqual(solver.capture(), restCapture);
  assert.throws(() => new PoseRetargeter(null), /Object3D/);
  quaternionClose(zero, new THREE.Quaternion());
});

test('3-DOF head orientation follows nose+ears yaw while chest stays aligned to torso', () => {
  const {solver, bones} = rig();
  // Head turned 45 deg left: ears rotated, nose forward-left
  const headYaw = Math.PI / 4;
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), headYaw);
  const earL = v([.08, 0, 0]).applyQuaternion(q).add(v([0, 2, 0]));
  const earR = v([-.08, 0, 0]).applyQuaternion(q).add(v([0, 2, 0]));
  const nose = v([0, 0, .12]).applyQuaternion(q).add(v([0, 2, 0]));
  const pose = landmarks({0: nose.toArray(), 7: earL.toArray(), 8: earR.toArray()});
  assert.equal(apply(solver, pose).applied, true);
  quaternionClose(worldQuaternion(bones.head), q, 1e-4);
  // Chest should NOT tilt or yaw with the head
  quaternionClose(worldQuaternion(bones.chest), zero, 1e-4);
});

test('pole-vector twist keeps limb direction exact and 180-deg flip stays finite', () => {
  const {solver, bones} = rig();
  // Bent left elbow pointing forward + opposite right arm (180 deg from T-pose +X -> -X)
  const pose = landmarks({
    13: [.8, 1.7, 0], 15: [.8, 1.7, .45], // 90 deg elbow bend forward
    14: [.05, 1.7, 0], 16: [.45, 1.7, 0]  // right upper arm reversed across chest
  });
  assert.equal(apply(solver, pose).applied, true);
  vectorClose(worldDirection(bones.upperArmL, bones.forearmL), v([1, 0, 0]), 1e-5);
  vectorClose(worldDirection(bones.forearmL, bones.handL), v([0, 0, 1]), 1e-5);
  finiteCapture(solver);
});

test('adaptive smoothing tracks fast motion sharper than fixed smoothing', () => {
  const fixed = rig(), adapt = rig();
  apply(fixed.solver); apply(adapt.solver);
  const bigJump = landmarks({13: [.35, 2.15, .1], 15: [.35, 2.55, .2]});
  apply(fixed.solver, bigJump, null, {smoothing: .75, dt: 1 / 24, adaptiveSmoothing: false});
  apply(adapt.solver, bigJump, null, {smoothing: .75, dt: 1 / 24, adaptiveSmoothing: true});
  const targetDir = modelDirection(fixed.solver, [.35, 1.7, 0], [.35, 2.15, .1]);
  const errFixed = worldDirection(fixed.bones.upperArmL, fixed.bones.forearmL).angleTo(targetDir);
  const errAdapt = worldDirection(adapt.bones.upperArmL, adapt.bones.forearmL).angleTo(targetDir);
  assert.ok(errAdapt < errFixed, `expected adaptive (${errAdapt}) < fixed (${errFixed})`);
});

test('hipLateral tracks sideways shift and footFloor prevents feet sinking below rest plane', () => {
  const {solver, bones} = rig();
  apply(solver, landmarks(), image(.65, .35), {hipDrop: true, hipLateral: true, footFloor: true});
  const restFootY = bones.footL.getWorldPosition(new THREE.Vector3()).y;
  const baseX = bones.hips.getWorldPosition(new THREE.Vector3()).x;
  // Shift image hips left and far down (which would sink feet below restFootY without footFloor)
  const shifted = image(.95, .65);
  for (const i of [23, 24]) shifted[i].x -= .1;
  apply(solver, landmarks(), shifted, {hipDrop: true, hipLateral: true, footFloor: true});
  assert.ok(Math.abs(bones.hips.getWorldPosition(new THREE.Vector3()).x - baseX) > .05);
  const minFootY = Math.min(bones.footL.getWorldPosition(new THREE.Vector3()).y, bones.footR.getWorldPosition(new THREE.Vector3()).y);
  assert.ok(minFootY >= restFootY - 1e-4, `foot sank: ${minFootY} < ${restFootY}`);
});

test('SF4-66 real GLB passes validateGLB and drives 2 clavicles + 6 twist bones cleanly', () => {
  const fs = require('node:fs');
  const {validateGLB} = require('../src/glb-guard.cjs');
  const glbPath = path.resolve(__dirname, '../assets/Konad-Fighter-SF4-66.glb');
  const buf = fs.readFileSync(glbPath);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const meta = validateGLB(ab);
  assert.equal(meta.joints, 66);
  assert.equal(meta.triangles, 30027);
  assert.deepEqual(meta.clipNames, ['CombatIdle', 'JabCross', 'RoundhouseKick', 'HookUppercut']);
  assert.ok(meta.document.materials[0].occlusionTexture, 'ORM occlusionTexture must be wired');

  // Reconstruct the real 66-bone Three.js hierarchy from the GLB document.
  const doc = meta.document;
  const jointSet = new Set(doc.skins[0].joints);
  const objs = doc.nodes.map((n, i) => {
    const o = jointSet.has(i) ? new THREE.Bone() : new THREE.Group();
    o.name = n.name || '';
    if (n.translation) o.position.fromArray(n.translation);
    if (n.rotation) o.quaternion.fromArray(n.rotation);
    if (n.scale) o.scale.fromArray(n.scale);
    return o;
  });
  doc.nodes.forEach((n, i) => {
    for (const c of n.children || []) objs[i].add(objs[c]);
  });
  const root = objs[doc.scenes[0].nodes[0]];
  root.updateMatrixWorld(true);

  const solver = new PoseRetargeter(root);
  assert.equal(solver.bones.length, 66);
  assert.deepEqual(solver.problems(), {missing: [], duplicates: [], ready: true});
  assert.equal(solver._clavicles.length, 2);
  assert.equal(solver._twistBones.length, 6);

  // High punch + bent elbow + raised knee kick pose
  const punchPose = landmarks({
    13: [.45, 2.05, .35], 15: [.55, 2.15, .75], 19: [.58, 2.22, .88],
    25: [.25, .95, .42], 27: [.25, .55, .65]
  }, .25);
  assert.equal(apply(solver, punchPose, image(.65, .35), {hipDrop: true, hipLateral: true, footFloor: true}).applied, true);

  // LeftShoulder clavicle should rotate gently from rest when arm raises overhead
  const leftClav = solver._clavicles.find(c => c.side === 'L').bone;
  const restClavQ = solver._rest.get(leftClav).quaternion;
  assert.ok(leftClav.quaternion.angleTo(restClavQ) > 0.02, 'clavicle should engage on high arm raise');
  assert.ok(leftClav.quaternion.angleTo(restClavQ) < 0.45, 'clavicle rotation should remain bounded');

  // At least one twist bone should actively counter-twist on the posed arm/thigh
  const movedTwists = solver._twistBones.filter(({bone}) => bone.quaternion.angleTo(solver._rest.get(bone).quaternion) > 0.01);
  assert.ok(movedTwists.length >= 2, `expected active twist bones, got ${movedTwists.length}`);

  // All 66 bone captures remain finite unit quaternions
  const cap = solver.capture();
  assert.equal(Object.keys(cap.quaternions).length, 66);
  finiteCapture(solver);

  // clampWrist prevents extreme duck-bill wrist droop from noisy hand landmarks
  const noisyHand = landmarks({19: [1.2, 1.45, 0]}); // 90 deg downward wrist bend
  apply(solver, noisyHand, null, {clampWrist: true});
  const handBone = solver._bone('handL');
  const wristAngle = solver._rest.get(handBone).quaternion.angleTo(handBone.quaternion);
  assert.ok(wristAngle <= 0.46, `wrist bend exceeded clamp: ${wristAngle}`);
});
