import * as THREE from 'three';

// 25-Bone Fighting-Game Secondary Spring-Inertia Physics Chains (60fps WebGL2 / Android safe).
export const PHYSICS_CHAINS = [
  { name: 'scarf_collar',  bones: ['ScarfCollar_Dyn'],                                          stiffness: 34, damping: 7.5, inertia: 0.45, maxDeg: 8  },
  { name: 'scarf_tail',    bones: ['ScarfTail_1', 'ScarfTail_2', 'ScarfTail_3', 'ScarfTail_4'], stiffness: 14, damping: 4.8, inertia: 1.35, maxDeg: 38 },
  { name: 'hood',          bones: ['Hood_1', 'Hood_2'],                                         stiffness: 22, damping: 6.2, inertia: 0.80, maxDeg: 18 },
  { name: 'drawstring_l',  bones: ['Drawstring_L_1', 'Drawstring_L_2'],                         stiffness: 18, damping: 5.5, inertia: 1.05, maxDeg: 22 },
  { name: 'drawstring_r',  bones: ['Drawstring_R_1', 'Drawstring_R_2'],                         stiffness: 18, damping: 5.5, inertia: 1.05, maxDeg: 22 },
  { name: 'jacket_hem_l',  bones: ['JacketHem_L'],                                              stiffness: 26, damping: 6.8, inertia: 0.72, maxDeg: 14 },
  { name: 'jacket_hem_r',  bones: ['JacketHem_R'],                                              stiffness: 26, damping: 6.8, inertia: 0.72, maxDeg: 14 },
  { name: 'jacket_hem_b',  bones: ['JacketHem_B'],                                              stiffness: 26, damping: 6.8, inertia: 0.72, maxDeg: 14 },
  { name: 'hair_front',    bones: ['Hair_Front'],                                               stiffness: 28, damping: 7.0, inertia: 0.65, maxDeg: 14 },
  { name: 'hair_l',        bones: ['Hair_L_1', 'Hair_L_2'],                                     stiffness: 24, damping: 6.4, inertia: 0.85, maxDeg: 18 },
  { name: 'hair_r',        bones: ['Hair_R_1', 'Hair_R_2'],                                     stiffness: 24, damping: 6.4, inertia: 0.85, maxDeg: 18 },
  { name: 'strap_l',       bones: ['Strap_L_1', 'Strap_L_2'],                                   stiffness: 16, damping: 5.2, inertia: 1.15, maxDeg: 28 },
  { name: 'strap_r',       bones: ['Strap_R_1', 'Strap_R_2'],                                   stiffness: 16, damping: 5.2, inertia: 1.15, maxDeg: 28 },
  { name: 'cargo_pocket_l',bones: ['CargoPocket_L'],                                            stiffness: 32, damping: 7.4, inertia: 0.55, maxDeg: 10 },
  { name: 'cargo_pocket_r',bones: ['CargoPocket_R'],                                            stiffness: 32, damping: 7.4, inertia: 0.55, maxDeg: 10 },
];

const _vPos = new THREE.Vector3();
const _vVel = new THREE.Vector3();
const _vAcc = new THREE.Vector3();
const _vLocal = new THREE.Vector3();
const _qParent = new THREE.Quaternion();
const _qParentInv = new THREE.Quaternion();
const _qDelta = new THREE.Quaternion();
const _euler = new THREE.Euler(0, 0, 0, 'XYZ');

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

export class SecondarySpringSolver {
  constructor(root) {
    this.nodes = [];
    this.enabled = true;
    if (!root) return;
    const boneByName = new Map();
    root.traverse(obj => {
      if (obj.isBone && !boneByName.has(obj.name)) boneByName.set(obj.name, obj);
    });
    root.updateMatrixWorld(true);
    for (const cfg of PHYSICS_CHAINS) {
      const maxRad = THREE.MathUtils.degToRad(cfg.maxDeg);
      for (let i = 0; i < cfg.bones.length; i++) {
        const bone = boneByName.get(cfg.bones[i]);
        if (!bone || !bone.parent) continue;
        const pos = bone.getWorldPosition(new THREE.Vector3());
        this.nodes.push({
          name: bone.name,
          chain: cfg.name,
          bone,
          parent: bone.parent,
          stiffness: cfg.stiffness,
          damping: cfg.damping,
          inertia: cfg.inertia * (1 + i * 0.25),
          maxRad,
          prevPos: pos.clone(),
          prevVel: new THREE.Vector3(),
          angleX: 0,
          angleZ: 0,
          velX: 0,
          velZ: 0,
          primed: false,
        });
      }
    }
  }

  get active() {
    return this.nodes.length > 0;
  }

  get count() {
    return this.nodes.length;
  }

  reset() {
    for (const n of this.nodes) {
      n.angleX = 0;
      n.angleZ = 0;
      n.velX = 0;
      n.velZ = 0;
      n.prevVel.set(0, 0, 0);
      n.primed = false;
    }
  }

  step(dt, enabled = this.enabled) {
    if (!this.nodes.length || !enabled) return false;
    const h = Number.isFinite(dt) ? clamp(dt, 0, 0.05) : 0;
    if (h <= 1e-5) return false;

    let moved = false;
    for (const n of this.nodes) {
      n.parent.updateMatrixWorld(true);
      n.bone.getWorldPosition(_vPos);
      if (!n.primed) {
        n.prevPos.copy(_vPos);
        n.prevVel.set(0, 0, 0);
        n.primed = true;
        continue;
      }

      _vVel.subVectors(_vPos, n.prevPos).divideScalar(h);
      // Cap extreme teleport/clip-switch velocity spikes so spring never explodes
      if (_vVel.lengthSq() > 144) _vVel.setLength(12);
      _vAcc.subVectors(_vVel, n.prevVel).divideScalar(h);
      if (_vAcc.lengthSq() > 900) _vAcc.setLength(30);

      n.prevPos.copy(_vPos);
      n.prevVel.copy(_vVel);

      // Transform world acceleration into parent bone local space
      n.parent.getWorldQuaternion(_qParent);
      _qParentInv.copy(_qParent).invert();
      _vLocal.copy(_vAcc).applyQuaternion(_qParentInv);

      // Damped harmonic spring driven by opposite inertia
      const driveX = clamp(-_vLocal.z * 0.055 * n.inertia, -n.maxRad * 18, n.maxRad * 18);
      const driveZ = clamp(_vLocal.x * 0.055 * n.inertia, -n.maxRad * 18, n.maxRad * 18);

      const accX = driveX - n.stiffness * n.angleX - n.damping * n.velX;
      const accZ = driveZ - n.stiffness * n.angleZ - n.damping * n.velZ;

      n.velX = clamp(n.velX + accX * h, -18, 18);
      n.velZ = clamp(n.velZ + accZ * h, -18, 18);
      n.angleX = clamp(n.angleX + n.velX * h, -n.maxRad, n.maxRad);
      n.angleZ = clamp(n.angleZ + n.velZ * h, -n.maxRad, n.maxRad);

      if (Math.abs(n.angleX) > 1e-4 || Math.abs(n.angleZ) > 1e-4) {
        _euler.set(n.angleX, 0, n.angleZ, 'XYZ');
        _qDelta.setFromEuler(_euler);
        n.bone.quaternion.multiply(_qDelta).normalize();
        moved = true;
      }
    }
    return moved;
  }
}
