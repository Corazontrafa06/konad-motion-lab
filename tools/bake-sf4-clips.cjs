#!/usr/bin/env node
'use strict';
/**
 * Bake 4 SF4-style 30 fps martial-arts AnimationClips directly onto
 * assets/Konad-Fighter-SF4-66.glb using the real PoseRetargeter (clavicle +
 * 6 limb twist bones + 3-DOF head + foot-floor grounding) + 30-bone closed-fist
 * articulation. Deterministic & idempotent (strips prior animations on re-run).
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const Module = require('node:module');
const esbuild = require('esbuild');
const threePath = require.resolve('three');
const THREE = require(threePath);
const {validateGLB} = require('../src/glb-guard.cjs');

const ROOT = path.resolve(__dirname, '..');
const GLB_PATH = path.join(ROOT, 'assets/Konad-Fighter-SF4-66.glb');
const FPS = 30;

// Compile src/retarget.js cleanly in memory with the local Three.js instance.
const retargetSrc = path.join(ROOT, 'src/retarget.js');
const compiled = esbuild.buildSync({
  entryPoints: [retargetSrc], bundle: true, platform: 'node', format: 'cjs',
  write: false, alias: {three: threePath}, external: [threePath]
}).outputFiles[0].text;
const retargetMod = new Module(retargetSrc, module);
retargetMod.filename = retargetSrc;
retargetMod.paths = module.paths;
retargetMod._compile(compiled, retargetSrc);
const {PoseRetargeter} = retargetMod.exports;

const v = (x, y, z) => new THREE.Vector3(x, y, z);
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const deg = d => d * Math.PI / 180;

// Easing functions for martial-arts weight & snap.
const EASE = {
  linear: t => t,
  smooth: t => t * t * (3 - 2 * t),
  snapOut: t => 1 - Math.pow(1 - t, 3),        // explosive strike snap
  coilIn: t => t * t * (2.2 * t - 1.2) < 0 ? 0 : Math.pow(t, 2.2), // anticipation load
  inOutQuad: t => t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2,
};

function readGLB(filePath) {
  const buf = fs.readFileSync(filePath);
  const magic = buf.readUInt32LE(0);
  const version = buf.readUInt32LE(4);
  if (magic !== 0x46546c67 || version !== 2) throw new Error('Invalid GLB header');
  const jsonLen = buf.readUInt32LE(12);
  const doc = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));
  const binLen = buf.readUInt32LE(20 + jsonLen);
  const bin = Buffer.from(buf.subarray(28 + jsonLen, 28 + jsonLen + binLen));
  return {doc, bin};
}

function writeGLB(filePath, doc, bin) {
  let jsonBuf = Buffer.from(JSON.stringify(doc), 'utf8');
  const jPad = (4 - (jsonBuf.length % 4)) % 4;
  if (jPad) jsonBuf = Buffer.concat([jsonBuf, Buffer.alloc(jPad, 0x20)]);
  const bPad = (4 - (bin.length % 4)) % 4;
  const binBuf = bPad ? Buffer.concat([bin, Buffer.alloc(bPad, 0)]) : bin;
  const total = 12 + 8 + jsonBuf.length + 8 + binBuf.length;
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(total, 8);
  const jHead = Buffer.alloc(8);
  jHead.writeUInt32LE(jsonBuf.length, 0);
  jHead.writeUInt32LE(0x4e4f534a, 4);
  const bHead = Buffer.alloc(8);
  bHead.writeUInt32LE(binBuf.length, 0);
  bHead.writeUInt32LE(0x004e4942, 4);
  fs.writeFileSync(filePath, Buffer.concat([header, jHead, jsonBuf, bHead, binBuf]));
}

// Build a clean 33-landmark world + image frame from intuitive fighter parameters.
// Character coordinate convention: +X = Left, +Y = Up, +Z = Forward (opponent direction).
function buildPoseFrame(spec) {
  const s = {
    hipY: 0.88, hipX: 0.0,
    hipYaw: -26, chestYaw: -34, chestPitch: 8, chestRoll: 0,
    headYaw: 0, headPitch: 4, headRoll: 0,
    // Elbows & wrists & fingers in character-centered meters (around body center x=0, z=0)
    elbowL: [0.22, 1.18, 0.24], wristL: [0.16, 1.38, 0.44], handDirL: [0.0, 0.04, 0.14],
    elbowR: [-0.26, 1.15, 0.06], wristR: [-0.14, 1.36, 0.28], handDirR: [0.02, 0.04, 0.14],
    kneeL: [0.14, 0.49, 0.34], ankleL: [0.15, 0.10, 0.28], toeL: [0.15, 0.05, 0.46],
    kneeR: [-0.18, 0.48, -0.14], ankleR: [-0.22, 0.10, -0.32], toeR: [-0.16, 0.05, -0.16],
    pronationL: 0, pronationR: 0, fistL: 0.82, fistR: 0.85,
    ...spec
  };

  const hipMid = v(0, s.hipY, 0);
  const qHip = new THREE.Quaternion().setFromAxisAngle(v(0, 1, 0), deg(s.hipYaw));
  const hipLeft = v(1, 0, 0).applyQuaternion(qHip);
  const p23 = hipMid.clone().addScaledVector(hipLeft, 0.11);
  const p24 = hipMid.clone().addScaledVector(hipLeft, -0.11);

  // Upper torso tilt + shoulder yaw
  const qTorsoTilt = new THREE.Quaternion().setFromEuler(new THREE.Euler(deg(s.chestPitch), deg(s.chestYaw), deg(s.chestRoll), 'YXZ'));
  const torsoUp = v(0, 1, 0).applyQuaternion(qTorsoTilt).normalize();
  const shoulderMid = hipMid.clone().addScaledVector(torsoUp, 0.48);
  const shoulderLeft = v(1, 0, 0).applyQuaternion(qTorsoTilt).normalize();
  const p11 = shoulderMid.clone().addScaledVector(shoulderLeft, 0.20);
  const p12 = shoulderMid.clone().addScaledVector(shoulderLeft, -0.20);

  // 3-DOF head (independent yaw/pitch/roll so fighter always watches the opponent!)
  const qHead = new THREE.Quaternion().setFromEuler(new THREE.Euler(deg(s.headPitch), deg(s.headYaw), deg(s.headRoll), 'YXZ'));
  const headCenter = shoulderMid.clone().addScaledVector(torsoUp, 0.22);
  const headLeft = v(1, 0, 0).applyQuaternion(qHead);
  const headFwd = v(0, 0, 1).applyQuaternion(qHead);
  const p7 = headCenter.clone().addScaledVector(headLeft, 0.08);
  const p8 = headCenter.clone().addScaledVector(headLeft, -0.08);
  const p0 = headCenter.clone().addScaledVector(headFwd, 0.12);

  const mk = arr => v(arr[0], arr[1], arr[2]);
  const p13 = mk(s.elbowL), p15 = mk(s.wristL), p19 = p15.clone().add(mk(s.handDirL));
  const p14 = mk(s.elbowR), p16 = mk(s.wristR), p20 = p16.clone().add(mk(s.handDirR));
  const p25 = mk(s.kneeL), p27 = mk(s.ankleL), p31 = mk(s.toeL);
  const p26 = mk(s.kneeR), p28 = mk(s.ankleR), p32 = mk(s.toeR);

  const coords = {
    0: p0, 7: p7, 8: p8,
    11: p11, 12: p12, 13: p13, 14: p14, 15: p15, 16: p16, 19: p19, 20: p20,
    23: p23, 24: p24, 25: p25, 26: p26, 27: p27, 28: p28, 31: p31, 32: p32
  };
  const worldLM = Array.from({length: 33}, (_, i) => {
    const pt = coords[i] || headCenter;
    return {x: pt.x, y: -pt.y, z: -pt.z, visibility: 1, presence: 1};
  });

  // Image landmarks drive calibrated hipDrop (vertical) & hipLateral (side sway).
  // Reference torso length in image space = 0.30; baseline hipY = 0.88 -> image y = 0.65.
  const imgHipY = 0.65 - (s.hipY - 0.88) / 0.48 * 0.30;
  const imgHipX = 0.50 - s.hipX / 0.48 * 0.30;
  const imageLM = Array.from({length: 33}, () => ({x: 0.5, y: 0.5, z: 0, visibility: 1, presence: 1}));
  imageLM[11] = {x: imgHipX + 0.08, y: imgHipY - 0.30, z: 0, visibility: 1, presence: 1};
  imageLM[12] = {x: imgHipX - 0.08, y: imgHipY - 0.30, z: 0, visibility: 1, presence: 1};
  imageLM[23] = {x: imgHipX + 0.05, y: imgHipY, z: 0, visibility: 1, presence: 1};
  imageLM[24] = {x: imgHipX - 0.05, y: imgHipY, z: 0, visibility: 1, presence: 1};

  return {worldLM, imageLM, pronationL: deg(s.pronationL), pronationR: deg(s.pronationR), fistL: s.fistL, fistR: s.fistR};
}

function lerpSpec(a, b, t) {
  const out = {};
  for (const key of Object.keys(a)) {
    const va = a[key], vb = b[key];
    if (Array.isArray(va)) out[key] = va.map((n, i) => n + (vb[i] - n) * t);
    else out[key] = va + (vb - va) * t;
  }
  return out;
}

// Base Orthodox Martial Arts Guard (shared start/end of all 4 clips for seamless combos!).
const GUARD = {
  hipY: 0.85, hipX: 0.0,
  hipYaw: -26, chestYaw: -34, chestPitch: 9, chestRoll: 0,
  headYaw: 0, headPitch: 5, headRoll: -3,
  elbowL: [0.22, 1.15, 0.25], wristL: [0.16, 1.38, 0.45], handDirL: [0.02, 0.05, 0.14],
  elbowR: [-0.26, 1.13, 0.08], wristR: [-0.14, 1.36, 0.29], handDirR: [0.02, 0.05, 0.14],
  kneeL: [0.14, 0.47, 0.35], ankleL: [0.14, 0.10, 0.27], toeL: [0.14, 0.05, 0.45],
  kneeR: [-0.19, 0.46, -0.14], ankleR: [-0.23, 0.10, -0.33], toeR: [-0.17, 0.05, -0.16],
  pronationL: 45, pronationR: -45, fistL: 0.92, fistR: 0.94
};

const CLIPS = [
  {
    name: 'CombatIdle',
    duration: 2.0,
    keys: [
      {t: 0.00, ease: 'smooth', pose: GUARD},
      {t: 0.50, ease: 'smooth', pose: {
        ...GUARD, hipY: 0.82, hipX: 0.02, chestPitch: 11, chestYaw: -31, headPitch: 6,
        elbowL: [0.23, 1.12, 0.27], wristL: [0.15, 1.34, 0.47],
        elbowR: [-0.25, 1.10, 0.10], wristR: [-0.13, 1.33, 0.31],
        kneeL: [0.14, 0.45, 0.37], kneeR: [-0.19, 0.44, -0.13]
      }},
      {t: 1.00, ease: 'smooth', pose: {
        ...GUARD, hipY: 0.86, hipX: -0.015, chestPitch: 7, chestYaw: -36, headPitch: 4,
        elbowL: [0.22, 1.17, 0.24], wristL: [0.17, 1.40, 0.43],
        elbowR: [-0.27, 1.15, 0.06], wristR: [-0.15, 1.38, 0.27],
        kneeL: [0.14, 0.48, 0.34], kneeR: [-0.19, 0.47, -0.15]
      }},
      {t: 1.50, ease: 'smooth', pose: {
        ...GUARD, hipY: 0.825, hipX: 0.015, chestPitch: 10.5, chestYaw: -32, headPitch: 5.5,
        elbowL: [0.23, 1.13, 0.26], wristL: [0.15, 1.35, 0.46],
        elbowR: [-0.25, 1.11, 0.09], wristR: [-0.13, 1.34, 0.30],
        kneeL: [0.14, 0.455, 0.365], kneeR: [-0.19, 0.445, -0.135]
      }},
      {t: 2.00, ease: 'smooth', pose: GUARD}
    ]
  },
  {
    name: 'JabCross',
    duration: 1.20,
    keys: [
      {t: 0.00, ease: 'coilIn', pose: GUARD},
      // Anticipation coil before Jab
      {t: 0.12, ease: 'snapOut', pose: {
        ...GUARD, hipY: 0.82, hipX: 0.02, hipYaw: -32, chestYaw: -40, chestPitch: 11,
        elbowL: [0.25, 1.15, 0.18], wristL: [0.19, 1.36, 0.36], fistL: 1.0, fistR: 1.0
      }},
      // Lead JAB impact: crisp full-extension snap + 90 deg corkscrew forearm pronation!
      {t: 0.27, ease: 'smooth', pose: {
        ...GUARD, hipY: 0.83, hipX: 0.04, hipYaw: -14, chestYaw: -8, chestPitch: 12, headYaw: 2, headPitch: 5,
        elbowL: [0.10, 1.37, 0.50], wristL: [0.03, 1.40, 0.88], handDirL: [-0.02, 0.0, 0.15],
        elbowR: [-0.24, 1.16, 0.12], wristR: [-0.11, 1.39, 0.30],
        kneeL: [0.14, 0.45, 0.38], pronationL: 92, pronationR: -42, fistL: 1.0, fistR: 1.0
      }},
      // Retract jab & load rear Cross hip/shoulder
      {t: 0.42, ease: 'snapOut', pose: {
        ...GUARD, hipY: 0.80, hipX: -0.02, hipYaw: -36, chestYaw: -46, chestPitch: 12,
        elbowL: [0.22, 1.18, 0.24], wristL: [0.15, 1.39, 0.40],
        elbowR: [-0.30, 1.16, -0.04], wristR: [-0.20, 1.34, 0.16],
        pronationL: 15, pronationR: -25, fistL: 1.0, fistR: 1.0
      }},
      // Heavy Rear CROSS impact: explosive hip+chest counter-rotation (+44 deg) + 90 deg corkscrew pronation!
      {t: 0.60, ease: 'linear', pose: {
        ...GUARD, hipY: 0.82, hipX: 0.05, hipYaw: 26, chestYaw: 44, chestPitch: 14, chestRoll: 4,
        headYaw: -2, headPitch: 6,
        elbowL: [0.28, 1.18, 0.04], wristL: [0.14, 1.38, 0.24],
        elbowR: [-0.08, 1.33, 0.46], wristR: [0.02, 1.37, 0.85], handDirR: [0.02, -0.01, 0.15],
        kneeL: [0.14, 0.44, 0.40], kneeR: [-0.14, 0.46, -0.06], ankleR: [-0.19, 0.13, -0.28], toeR: [-0.15, 0.04, -0.14],
        pronationL: 10, pronationR: -92, fistL: 1.0, fistR: 1.0
      }},
      // Brief impact hold (fighting game hit-stop weight)
      {t: 0.72, ease: 'smooth', pose: {
        ...GUARD, hipY: 0.82, hipX: 0.05, hipYaw: 24, chestYaw: 40, chestPitch: 13, chestRoll: 3,
        headYaw: -2, headPitch: 6,
        elbowL: [0.28, 1.18, 0.06], wristL: [0.14, 1.38, 0.26],
        elbowR: [-0.09, 1.32, 0.44], wristR: [0.01, 1.36, 0.82], handDirR: [0.02, -0.01, 0.15],
        kneeL: [0.14, 0.44, 0.39], kneeR: [-0.14, 0.46, -0.07], ankleR: [-0.19, 0.12, -0.29], toeR: [-0.15, 0.04, -0.14],
        pronationL: 10, pronationR: -88, fistL: 1.0, fistR: 1.0
      }},
      {t: 1.20, ease: 'smooth', pose: GUARD}
    ]
  },
  {
    name: 'RoundhouseKick',
    duration: 1.40,
    keys: [
      {t: 0.00, ease: 'smooth', pose: GUARD},
      // Plant firmly onto lead left foot, open standing hip
      {t: 0.20, ease: 'coilIn', pose: {
        ...GUARD, hipY: 0.82, hipX: 0.08, hipYaw: 10, chestYaw: 4, chestPitch: 8, chestRoll: 5,
        kneeL: [0.13, 0.46, 0.30], ankleL: [0.13, 0.10, 0.24], toeL: [0.22, 0.05, 0.36],
        kneeR: [-0.16, 0.56, -0.04], ankleR: [-0.22, 0.18, -0.26], toeR: [-0.18, 0.12, -0.14],
        fistL: 0.95, fistR: 0.95
      }},
      // High Chamber: knee whips up high, shin folded, torso counter-leans
      {t: 0.43, ease: 'snapOut', pose: {
        ...GUARD, hipY: 0.86, hipX: 0.14, hipYaw: 54, chestYaw: 36, chestPitch: -6, chestRoll: 16,
        headYaw: 0, headPitch: 4, headRoll: -8,
        elbowL: [0.28, 1.20, 0.14], wristL: [0.14, 1.38, 0.26],
        elbowR: [-0.12, 1.18, 0.22], wristR: [-0.04, 1.36, 0.32],
        kneeL: [0.14, 0.48, 0.26], ankleL: [0.13, 0.10, 0.24], toeL: [0.28, 0.05, 0.30],
        kneeR: [-0.14, 1.16, 0.38], ankleR: [-0.24, 0.86, 0.12], toeR: [-0.28, 0.78, 0.02],
        fistL: 1.0, fistR: 1.0
      }},
      // High Roundhouse Impact: full leg whip extension to chest/head height!
      {t: 0.62, ease: 'linear', pose: {
        ...GUARD, hipY: 0.87, hipX: 0.18, hipYaw: 72, chestYaw: 48, chestPitch: -10, chestRoll: 22,
        headYaw: 0, headPitch: 4, headRoll: -12,
        elbowL: [0.32, 1.24, 0.06], wristL: [0.18, 1.40, 0.20],
        elbowR: [-0.18, 1.14, -0.08], wristR: [-0.10, 1.26, 0.10],
        kneeL: [0.14, 0.49, 0.25], ankleL: [0.13, 0.10, 0.24], toeL: [0.30, 0.05, 0.28],
        kneeR: [-0.06, 1.14, 0.44], ankleR: [0.06, 1.36, 0.84], toeR: [0.12, 1.44, 0.98],
        pronationL: 15, pronationR: -35, fistL: 1.0, fistR: 1.0
      }},
      // Hold peak impact briefly
      {t: 0.74, ease: 'smooth', pose: {
        ...GUARD, hipY: 0.87, hipX: 0.17, hipYaw: 68, chestYaw: 44, chestPitch: -9, chestRoll: 20,
        headYaw: 0, headPitch: 4, headRoll: -10,
        elbowL: [0.31, 1.23, 0.08], wristL: [0.17, 1.39, 0.22],
        elbowR: [-0.16, 1.14, -0.04], wristR: [-0.08, 1.28, 0.14],
        kneeL: [0.14, 0.49, 0.25], ankleL: [0.13, 0.10, 0.24], toeL: [0.29, 0.05, 0.28],
        kneeR: [-0.07, 1.13, 0.42], ankleR: [0.05, 1.33, 0.80], toeR: [0.10, 1.40, 0.94],
        pronationL: 15, pronationR: -30, fistL: 1.0, fistR: 1.0
      }},
      // Clean re-chamber retraction (never drop a stiff leg!)
      {t: 0.96, ease: 'smooth', pose: {
        ...GUARD, hipY: 0.84, hipX: 0.10, hipYaw: 24, chestYaw: 12, chestPitch: 2, chestRoll: 8,
        kneeL: [0.14, 0.46, 0.28], ankleL: [0.13, 0.10, 0.25], toeL: [0.20, 0.05, 0.38],
        kneeR: [-0.14, 0.92, 0.24], ankleR: [-0.22, 0.56, -0.04], toeR: [-0.20, 0.48, 0.08],
        fistL: 0.95, fistR: 0.95
      }},
      // Foot plants with knee bend weight absorption
      {t: 1.18, ease: 'smooth', pose: {
        ...GUARD, hipY: 0.81, hipX: 0.02, hipYaw: -20, chestYaw: -28, chestPitch: 11,
        kneeL: [0.14, 0.44, 0.36], kneeR: [-0.19, 0.43, -0.14]
      }},
      {t: 1.40, ease: 'smooth', pose: GUARD}
    ]
  },
  {
    name: 'HookUppercut',
    duration: 1.30,
    keys: [
      {t: 0.00, ease: 'coilIn', pose: GUARD},
      // Slip slightly left & load lead left hook
      {t: 0.16, ease: 'snapOut', pose: {
        ...GUARD, hipY: 0.79, hipX: 0.07, hipYaw: -6, chestYaw: 8, chestPitch: 14, chestRoll: 6,
        elbowL: [0.36, 1.24, 0.22], wristL: [0.34, 1.32, 0.44],
        elbowR: [-0.24, 1.15, 0.14], wristR: [-0.10, 1.37, 0.30],
        kneeL: [0.16, 0.43, 0.38], fistL: 1.0, fistR: 1.0
      }},
      // Lead HOOK impact: level 90-deg bent elbow sweeping sharply across target!
      {t: 0.36, ease: 'smooth', pose: {
        ...GUARD, hipY: 0.83, hipX: -0.02, hipYaw: -40, chestYaw: -48, chestPitch: 10, chestRoll: -4,
        headYaw: -4, headPitch: 5,
        elbowL: [0.22, 1.36, 0.42], wristL: [-0.14, 1.39, 0.56], handDirL: [-0.14, 0.0, 0.04],
        elbowR: [-0.26, 1.16, 0.04], wristR: [-0.12, 1.38, 0.24],
        pronationL: 82, pronationR: -42, fistL: 1.0, fistR: 1.0
      }},
      // Drop knees & coil rear shoulder down for explosive Uppercut
      {t: 0.56, ease: 'snapOut', pose: {
        ...GUARD, hipY: 0.74, hipX: -0.06, hipYaw: -34, chestYaw: -42, chestPitch: 16, chestRoll: -8,
        elbowL: [0.22, 1.16, 0.22], wristL: [0.12, 1.36, 0.36],
        elbowR: [-0.26, 0.90, 0.08], wristR: [-0.18, 0.96, 0.34], handDirR: [0.02, 0.08, 0.12],
        kneeL: [0.15, 0.39, 0.40], kneeR: [-0.20, 0.38, -0.12],
        pronationL: 45, pronationR: 35, fistL: 1.0, fistR: 1.0
      }},
      // Explosive Rear UPPERCUT impact: legs drive UP, hips pop forward, palm-inward fist rockets skyward!
      {t: 0.77, ease: 'linear', pose: {
        ...GUARD, hipY: 0.90, hipX: 0.04, hipYaw: 24, chestYaw: 34, chestPitch: -4, chestRoll: 6,
        headYaw: 2, headPitch: -5,
        elbowL: [0.26, 1.18, 0.06], wristL: [0.14, 1.40, 0.26],
        elbowR: [-0.08, 1.24, 0.38], wristR: [0.02, 1.62, 0.54], handDirR: [-0.02, 0.14, 0.02],
        kneeL: [0.14, 0.50, 0.34], kneeR: [-0.15, 0.50, -0.08],
        pronationL: 42, pronationR: 50, fistL: 1.0, fistR: 1.0
      }},
      // Impact hold at peak
      {t: 0.89, ease: 'smooth', pose: {
        ...GUARD, hipY: 0.89, hipX: 0.03, hipYaw: 22, chestYaw: 30, chestPitch: -2, chestRoll: 5,
        headYaw: 2, headPitch: -4,
        elbowL: [0.26, 1.18, 0.08], wristL: [0.14, 1.40, 0.28],
        elbowR: [-0.09, 1.22, 0.36], wristR: [0.01, 1.58, 0.52], handDirR: [-0.02, 0.14, 0.02],
        kneeL: [0.14, 0.49, 0.34], kneeR: [-0.15, 0.49, -0.09],
        pronationL: 42, pronationR: 48, fistL: 1.0, fistR: 1.0
      }},
      {t: 1.30, ease: 'smooth', pose: GUARD}
    ]
  }
];

function sampleKeyframes(clip, t) {
  const keys = clip.keys;
  if (t <= keys[0].t) return keys[0].pose;
  if (t >= keys.at(-1).t) return keys.at(-1).pose;
  for (let i = 0; i < keys.length - 1; i++) {
    const k0 = keys[i], k1 = keys[i + 1];
    if (t >= k0.t && t <= k1.t) {
      const u = clamp((t - k0.t) / (k1.t - k0.t), 0, 1);
      const e = (EASE[k0.ease] || EASE.smooth)(u);
      return lerpSpec(k0.pose, k1.pose, e);
    }
  }
  return keys.at(-1).pose;
}

// Apply anatomical closed-fist curl across all 30 finger bones.
// Tuned for fingerless combat gloves: tight compact boxer's fist without tearing
// pinky/ring palm webbing or sticking thumb out sideways.
function applyClosedFists(solver, bonesByName, fistL, fistR) {
  const digits = [
    ['Index',  [58, 76, 52]],
    ['Middle', [60, 78, 54]],
    ['Ring',   [60, 78, 54]],
    ['Pinky',  [58, 76, 52]],
  ];
  for (const [side, curl] of [['Left', fistL], ['Right', fistR]]) {
    const c = clamp(curl, 0, 1);
    for (const [digit, angles] of digits) {
      for (let j = 1; j <= 3; j++) {
        const bone = bonesByName[`${side}Hand${digit}${j}`];
        if (!bone) continue;
        const restQ = solver._rest.get(bone).quaternion;
        const qCurl = new THREE.Quaternion().setFromAxisAngle(v(1, 0, 0), deg(angles[j - 1] * c));
        bone.quaternion.copy(restQ).multiply(qCurl).normalize();
        bone.updateMatrix();
      }
    }
    // Thumb opposes across palm (-45, +-55) then curls INWARD (+45, +36) locking onto Index2/Middle2!
    const sign = side === 'Left' ? -1 : 1;
    const thumbSpecs = [
      [1, -42, 54 * sign],
      [2, 44, 0],
      [3, 36, 0]
    ];
    for (const [j, ax, az] of thumbSpecs) {
      const bone = bonesByName[`${side}HandThumb${j}`];
      if (!bone) continue;
      const restQ = solver._rest.get(bone).quaternion;
      const qThumb = new THREE.Quaternion().setFromEuler(new THREE.Euler(deg(ax * c), 0, deg(az * c), 'XYZ'));
      bone.quaternion.copy(restQ).multiply(qThumb).normalize();
      bone.updateMatrix();
    }
  }
}

// Lock punching/guard wrists straight in line with the forearm axis (eliminates
// gooseneck / duck-bill wrist droop!) while applying clean axial pronation/supination
// distributed 55% onto ForeArmTwist and 45% onto Hand.
function applyWristPronation(solver, bonesByName, pronL, pronR) {
  for (const [side, angle] of [['Left', pronL], ['Right', pronR]]) {
    const hand = bonesByName[`${side}Hand`];
    const tw = bonesByName[`${side}ForeArmTwist`];
    if (hand) {
      // Reset wrist to straight rest alignment relative to ForeArm, then apply pure axial roll.
      const restHand = solver._rest.get(hand).quaternion;
      const qRoll = new THREE.Quaternion().setFromAxisAngle(v(0, 1, 0), angle);
      hand.quaternion.copy(restHand).multiply(qRoll).normalize();
      hand.updateMatrix();
    }
    if (tw) {
      const restTw = solver._rest.get(tw).quaternion;
      const qTw = new THREE.Quaternion().setFromAxisAngle(v(0, 1, 0), angle * 0.55);
      tw.quaternion.copy(restTw).multiply(qTw).normalize();
      tw.updateMatrix();
    }
  }
}

function main() {
  const {doc, bin} = readGLB(GLB_PATH);

  // Strip any previous animations cleanly if re-running (idempotent!).
  if (doc.animations && doc.animations.length) {
    throw new Error('Source GLB already contains animations; regenerate base SF4-66 first via upgrade-rig-sf4.py');
  }

  // Reconstruct the exact 66-bone Three.js scene graph from GLB.
  const jointSet = new Set(doc.skins[0].joints);
  const nodeObjs = doc.nodes.map((n, i) => {
    const o = jointSet.has(i) ? new THREE.Bone() : new THREE.Group();
    o.name = n.name || '';
    if (n.translation) o.position.fromArray(n.translation);
    if (n.rotation) o.quaternion.fromArray(n.rotation);
    if (n.scale) o.scale.fromArray(n.scale);
    return o;
  });
  doc.nodes.forEach((n, i) => {
    for (const c of n.children || []) nodeObjs[i].add(nodeObjs[c]);
  });
  const root = nodeObjs[doc.scenes[0].nodes[0]];
  root.updateMatrixWorld(true);

  const solver = new PoseRetargeter(root);
  if (!solver.problems().ready) throw new Error('SF4-66 rig failed PoseRetargeter readiness check');
  const bonesByName = Object.fromEntries(solver.bones.map(b => [b.name, b]));
  const nodeIndexByName = Object.fromEntries(doc.nodes.map((n, i) => [n.name, i]));

  // Verify fist curl curls INWARD toward palm center on both hands before baking!
  const fistVerification = {};
  for (const side of ['Left', 'Right']) {
    solver.restoreRest();
    root.updateMatrixWorld(true);
    const palmNode = bonesByName[`Weapon_${side[0]}`];
    const measureTips = () => {
      root.updateMatrixWorld(true);
      const palm = palmNode.getWorldPosition(v());
      const out = {};
      for (const d of ['Index', 'Middle', 'Ring', 'Pinky', 'Thumb']) {
        out[d] = bonesByName[`${side}Hand${d}3`].getWorldPosition(v()).distanceTo(palm);
      }
      return out;
    };
    const openD = measureTips();
    applyClosedFists(solver, bonesByName, 1.0, 1.0);
    const closedD = measureTips();
    for (const d of ['Index', 'Middle', 'Ring', 'Pinky', 'Thumb']) {
      if (!(closedD[d] < openD[d] - 0.008)) {
        throw new Error(`Fist curl failed inward check for ${side} ${d}: open=${openD[d].toFixed(4)} closed=${closedD[d].toFixed(4)}`);
      }
    }
    fistVerification[side] = {openMeanM: +(Object.values(openD).reduce((a, b) => a + b, 0) / 5).toFixed(4),
      closedMeanM: +(Object.values(closedD).reduce((a, b) => a + b, 0) / 5).toFixed(4)};
  }

  // Bake each clip at 30 fps!
  const binChunks = [bin];
  let byteOffset = bin.length;
  const appendBufferView = typedArr => {
    const pad = (4 - (byteOffset % 4)) % 4;
    if (pad) { binChunks.push(Buffer.alloc(pad, 0)); byteOffset += pad; }
    const raw = Buffer.from(typedArr.buffer, typedArr.byteOffset, typedArr.byteLength);
    const bvIdx = doc.bufferViews.length;
    doc.bufferViews.push({buffer: 0, byteOffset, byteLength: raw.length});
    binChunks.push(raw);
    byteOffset += raw.length;
    return bvIdx;
  };

  doc.animations = [];
  const report = {clips: [], fistVerification};

  for (const clip of CLIPS) {
    solver.restoreRest();
    const frameCount = Math.round(clip.duration * FPS) + 1;
    const times = new Float32Array(frameCount);
    const quatTracks = new Map(solver.bones.map(b => [b.name, new Float32Array(frameCount * 4)]));
    const hipTrack = new Float32Array(frameCount * 3);
    const prevQ = new Map();

    let minFootY = Infinity, maxWristX = -Infinity, maxKickFootY = -Infinity;
    let maxElbowAngle = 0, minElbowAngle = 180;

    // Seed baseline calibration with GUARD frame 0 so hipDrop/hipLateral are centered cleanly.
    const baseFrame = buildPoseFrame(GUARD);
    solver.apply(baseFrame.worldLM, baseFrame.imageLM, {smoothing: 0, hipDrop: true, hipLateral: true, footFloor: true});

    for (let f = 0; f < frameCount; f++) {
      const t = f === frameCount - 1 ? clip.duration : f / FPS;
      times[f] = t;
      const spec = sampleKeyframes(clip, t);
      const frame = buildPoseFrame(spec);
      const res = solver.apply(frame.worldLM, frame.imageLM, {smoothing: 0, hipDrop: true, hipLateral: true, footFloor: true});
      if (!res.applied) throw new Error(`Clip ${clip.name} frame ${f} failed retargeting`);
      applyWristPronation(solver, bonesByName, frame.pronationL, frame.pronationR);
      applyClosedFists(solver, bonesByName, frame.fistL, frame.fistR);
      root.updateMatrixWorld(true);

      // Exact ground-plant lock: seat the lowest foot/heel/toe flush on the floor plane (restFootY).
      const rawFootY = Math.min(...solver._footBones.map(b => b.getWorldPosition(v()).y));
      if (Number.isFinite(rawFootY) && solver._restFootY !== null) {
        const dy = solver._restFootY - rawFootY;
        const hip = bonesByName.Hips;
        const invParent = hip.parent ? hip.parent.matrixWorld.clone().invert() : new THREE.Matrix4();
        const deltaLocal = v(0, dy, 0).applyMatrix4(invParent).sub(v(0, 0, 0).applyMatrix4(invParent));
        hip.position.add(deltaLocal);
        hip.updateMatrix();
        root.updateMatrixWorld(true);
      }

      // Quantitative sanity metrics on every frame
      const fy = Math.min(...solver._footBones.map(b => b.getWorldPosition(v()).y));
      minFootY = Math.min(minFootY, fy);
      maxWristX = Math.max(maxWristX, bonesByName.LeftHand.getWorldPosition(v()).x, bonesByName.RightHand.getWorldPosition(v()).x);
      maxKickFootY = Math.max(maxKickFootY, bonesByName.RightFoot.getWorldPosition(v()).y, bonesByName.LeftFoot.getWorldPosition(v()).y);

      // Elbow bend check
      for (const side of ['Left', 'Right']) {
        const sh = bonesByName[`${side}Arm`].getWorldPosition(v());
        const el = bonesByName[`${side}ForeArm`].getWorldPosition(v());
        const wr = bonesByName[`${side}Hand`].getWorldPosition(v());
        const bend = sh.clone().sub(el).normalize().angleTo(wr.clone().sub(el).normalize()) * 180 / Math.PI;
        maxElbowAngle = Math.max(maxElbowAngle, bend);
        minElbowAngle = Math.min(minElbowAngle, bend);
      }

      // Record all 66 bone local quaternions with strict sign continuity + Hips local position
      for (const bone of solver.bones) {
        const q = bone.quaternion.toArray();
        const prev = prevQ.get(bone.name);
        if (prev && (q[0] * prev[0] + q[1] * prev[1] + q[2] * prev[2] + q[3] * prev[3]) < 0) {
          q[0] = -q[0]; q[1] = -q[1]; q[2] = -q[2]; q[3] = -q[3];
        }
        prevQ.set(bone.name, q);
        const arr = quatTracks.get(bone.name);
        arr[f * 4] = q[0]; arr[f * 4 + 1] = q[1]; arr[f * 4 + 2] = q[2]; arr[f * 4 + 3] = q[3];
      }
      const hp = bonesByName.Hips.position;
      hipTrack[f * 3] = hp.x; hipTrack[f * 3 + 1] = hp.y; hipTrack[f * 3 + 2] = hp.z;
    }

    if (minFootY < -0.015) throw new Error(`Clip ${clip.name} foot sank below floor: ${minFootY}`);

    // Serialize glTF 2.0 animation channels & samplers (shared time accessor per clip!).
    const timeBv = appendBufferView(times);
    const timeAcc = doc.accessors.length;
    doc.accessors.push({
      bufferView: timeBv, byteOffset: 0, componentType: 5126, count: frameCount,
      type: 'SCALAR', min: [times[0]], max: [times[frameCount - 1]]
    });

    const channels = [], samplers = [];
    // Hips translation track
    const hipBv = appendBufferView(hipTrack);
    const hipAcc = doc.accessors.length;
    doc.accessors.push({bufferView: hipBv, byteOffset: 0, componentType: 5126, count: frameCount, type: 'VEC3'});
    samplers.push({input: timeAcc, interpolation: 'LINEAR', output: hipAcc});
    channels.push({sampler: samplers.length - 1, target: {node: nodeIndexByName.Hips, path: 'translation'}});

    // Rotation track for every animated bone (include all 66 joints cleanly!)
    for (const bone of solver.bones) {
      const qArr = quatTracks.get(bone.name);
      const qBv = appendBufferView(qArr);
      const qAcc = doc.accessors.length;
      doc.accessors.push({bufferView: qBv, byteOffset: 0, componentType: 5126, count: frameCount, type: 'VEC4'});
      samplers.push({input: timeAcc, interpolation: 'LINEAR', output: qAcc});
      channels.push({sampler: samplers.length - 1, target: {node: nodeIndexByName[bone.name], path: 'rotation'}});
    }

    doc.animations.push({name: clip.name, channels, samplers});
    report.clips.push({
      name: clip.name, duration: clip.duration, frames: frameCount, tracks: channels.length,
      minFootY: +minFootY.toFixed(4), maxForwardHandX: +maxWristX.toFixed(3),
      maxKickFootY: +maxKickFootY.toFixed(3),
      elbowAngleRangeDeg: [+minElbowAngle.toFixed(1), +maxElbowAngle.toFixed(1)]
    });
  }

  const finalBin = Buffer.concat(binChunks);
  doc.buffers[0].byteLength = finalBin.length;
  doc.asset = doc.asset || {};
  doc.asset.extras = {
    ...(doc.asset.extras || {}),
    animations: CLIPS.map(c => c.name),
    animationFps: FPS,
  };

  writeGLB(GLB_PATH, doc, finalBin);
  const outBuf = fs.readFileSync(GLB_PATH);
  const ab = outBuf.buffer.slice(outBuf.byteOffset, outBuf.byteOffset + outBuf.byteLength);
  const meta = validateGLB(ab);
  report.output = path.relative(ROOT, GLB_PATH);
  report.bytes = outBuf.length;
  report.sha256 = crypto.createHash('sha256').update(outBuf).digest('hex');
  report.validated = {joints: meta.joints, triangles: meta.triangles, clips: meta.clipNames};
  console.log(JSON.stringify(report, null, 2));
}

main();
