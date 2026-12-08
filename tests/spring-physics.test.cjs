'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const THREE = require('three');
const { validateGLB } = require('../src/glb-guard.cjs');

async function loadSpringModule() {
  return import('../src/spring-physics.js');
}
async function loadFighterModule() {
  return import('../src/fighter-controller.js');
}

test('Konad-SF4-Modular-93.glb passes validateGLB with 94 joints (incl. Jaw), 8 modular meshes, morphs, and 6 playable clips with facial weights', () => {
  const glbPath = path.join(__dirname, '..', 'assets', 'Konad-SF4-Modular-93.glb');
  const buf = fs.readFileSync(glbPath);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const meta = validateGLB(ab);
  assert.equal(meta.joints, 94);
  assert.equal(meta.document.skins.length, 1);
  assert.deepEqual(meta.clipNames.slice().sort(), [
    'BlockGuard',
    'CombatIdle',
    'JabCross',
    'Jump',
    'Roll',
    'RoundhouseKick',
    'WalkForward',
  ]);
  for (const anim of meta.document.animations) {
    const weightChannels = anim.channels.filter(c => c.target.path === 'weights').length;
    assert.equal(weightChannels, 1, `Clip ${anim.name} must carry merged facial morph weights`);
  }
  for (const mat of meta.document.materials || []) {
    const pbr = mat.pbrMetallicRoughness || {};
    assert.equal(mat.doubleSided, true, `Material ${mat.name} must be doubleSided for mobile WebGL`);
    assert.ok(pbr.baseColorTexture || pbr.baseColorFactor, `Material ${mat.name} must export explicit glTF base color (no white procedural fallback)`);
  }
  const meshNames = meta.document.meshes.map(m => m.name).sort();
  assert.deepEqual(meshNames, [
    'SF4_Body_Head_Mesh',
    'SF4_Boots_Mesh',
    'SF4_Cap_Mesh',
    'SF4_Gloves_Mesh',
    'SF4_Hair_Mesh',
    'SF4_Hoodie_Mesh',
    'SF4_Pants_Cargo_Mesh',
    'SF4_Scarf_Mesh',
  ]);
  const hairMesh = meta.document.meshes.find(m => m.name === 'SF4_Hair_Mesh');
  assert.ok(hairMesh.extras.targetNames.includes('Cap_Tuck_Compress'));
  const headMesh = meta.document.meshes.find(m => m.name === 'SF4_Body_Head_Mesh');
  for (const expr of ['Expr_Blink', 'Expr_FocusBrow', 'Expr_GritTeeth', 'Expr_BattleShout', 'Expr_Angry', 'Expr_Smile']) {
    assert.ok(headMesh.extras.targetNames.includes(expr), `Missing morph ${expr}`);
  }
});

test('SecondarySpringSolver binds all 25 physics bones, swings boundedly under impulse, and resets cleanly', async () => {
  const { SecondarySpringSolver, PHYSICS_CHAINS } = await loadSpringModule();
  const root = new THREE.Group();
  const anchor = new THREE.Bone();
  anchor.name = 'Chest';
  root.add(anchor);

  let expectedCount = 0;
  for (const chain of PHYSICS_CHAINS) {
    let parent = anchor;
    for (const bn of chain.bones) {
      const b = new THREE.Bone();
      b.name = bn;
      b.position.set(0, -0.08, 0);
      parent.add(b);
      parent = b;
      expectedCount++;
    }
  }
  assert.equal(expectedCount, 25);

  const solver = new SecondarySpringSolver(root);
  assert.equal(solver.active, true);
  assert.equal(solver.count, 25);

  solver.step(1 / 60, true);
  anchor.position.set(0.35, 0.1, -0.25);
  const moved = solver.step(0.5, true);
  assert.equal(moved, true);

  for (const n of solver.nodes) {
    assert.ok(Number.isFinite(n.angleX) && Number.isFinite(n.angleZ), `Non-finite angle on ${n.name}`);
    assert.ok(Math.abs(n.angleX) <= n.maxRad + 1e-6, `AngleX exceeded limit on ${n.name}`);
    assert.ok(Math.abs(n.angleZ) <= n.maxRad + 1e-6, `AngleZ exceeded limit on ${n.name}`);
    assert.ok(Number.isFinite(n.bone.quaternion.w), `Non-finite quaternion on ${n.name}`);
  }

  solver.reset();
  for (const n of solver.nodes) {
    assert.equal(n.angleX, 0);
    assert.equal(n.angleZ, 0);
    assert.equal(n.primed, false);
  }
});

test('SecondarySpringSolver is a safe no-op on rigs without secondary physics bones', async () => {
  const { SecondarySpringSolver } = await loadSpringModule();
  const root = new THREE.Group();
  const hips = new THREE.Bone();
  hips.name = 'Hips';
  root.add(hips);
  const solver = new SecondarySpringSolver(root);
  assert.equal(solver.active, false);
  assert.equal(solver.count, 0);
  assert.equal(solver.step(1 / 60, true), false);
});

test('FighterController handles walk, facing turn, punch->kick combo queue, jump, block, bounds, and clean exit', async () => {
  const { FighterController } = await loadFighterModule();
  const root = new THREE.Group();
  const stage = new THREE.Group();
  stage.position.set(0, 0, 0);
  stage.add(root);
  const makeClip = (name, dur) => new THREE.AnimationClip(name, dur, [
    new THREE.VectorKeyframeTrack('.position', [0, dur], [0, 0, 0, 0, 0, 0]),
  ]);
  const clips = [
    makeClip('CombatIdle', 2.0),
    makeClip('WalkForward', 1.0),
    makeClip('JabCross', 0.9),
    makeClip('RoundhouseKick', 1.2),
    makeClip('Jump', 0.8),
    makeClip('BlockGuard', 0.7),
  ];
  const mixer = new THREE.AnimationMixer(root);
  const ctrl = new FighterController({ root, stage, clips, mixer });
  assert.equal(ctrl.playable, true);
  assert.equal(ctrl.enter(), true);
  assert.equal(ctrl.state, 'idle');

  // Walk 3D diagonally forward-right (+X, -Z)
  ctrl.setMove(1, -1);
  for (let i = 0; i < 15; i++) ctrl.step(1 / 30);
  assert.equal(ctrl.state, 'walk');
  assert.ok(ctrl.x > 0.35, 'Expected Konad to walk +X');
  assert.ok(ctrl.z < -0.35, 'Expected Konad to walk -Z in 3D space');
  assert.equal(ctrl.facing, 1);

  // Trigger punch and queue kick combo
  ctrl.setMove(0, 0);
  assert.equal(ctrl.trigger('punch'), true);
  assert.equal(ctrl.state, 'punch');
  assert.equal(ctrl.trigger('kick'), true);
  for (let i = 0; i < 32; i++) ctrl.step(1 / 30);
  assert.equal(ctrl.state, 'kick', 'Queued kick should fire automatically after punch');
  assert.equal(ctrl.comboCount, 2);

  // Finish kick -> return idle -> jump while moving left
  for (let i = 0; i < 40; i++) ctrl.step(1 / 30);
  assert.equal(ctrl.state, 'idle');
  ctrl.setMove(-1);
  assert.equal(ctrl.trigger('jump'), true);
  assert.equal(ctrl.state, 'jump');
  const xBefore = ctrl.x;
  for (let i = 0; i < 10; i++) ctrl.step(1 / 30);
  assert.ok(ctrl.x < xBefore, 'Air drift left should move X negatively');

  // Finish jump -> hold block
  ctrl.setMove(0);
  ctrl.setBlock(true);
  for (let i = 0; i < 25; i++) ctrl.step(1 / 30);
  assert.equal(ctrl.state, 'block');

  // Custom video-baked clip binding to Arena button
  const customVideoClip = makeClip('Video_Silat_Punch', 0.75);
  assert.equal(ctrl.bindMove('punch', customVideoClip), true);
  ctrl.setBlock(false);
  ctrl.step(1 / 30);
  assert.equal(ctrl.trigger('punch'), true);
  assert.equal(ctrl.currentAction?.getClip()?.name, 'Video_Silat_Punch');

  // Clean exit restores stage transform
  ctrl.exit();
  assert.equal(ctrl.active, false);
  assert.equal(stage.position.x, 0);
  assert.equal(stage.rotation.y, 0);
});
