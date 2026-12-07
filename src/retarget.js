import * as THREE from 'three';

// Construct at bind/rest, AFTER the preview wrapper has been fitted. Coordinates
// below use anatomical left/up/forward, not a hard-coded model facing axis.
const ROLES = [
  ['hips', 'Pinggul (Hips)'], ['spine', 'Pinggang'], ['chest', 'Dada (Chest)'], ['head', 'Kepala (Head)'],
  ['upperArmL', 'Lengan Atas L'], ['forearmL', 'Lengan Bawah L'], ['handL', 'Tangan L'],
  ['upperArmR', 'Lengan Atas R'], ['forearmR', 'Lengan Bawah R'], ['handR', 'Tangan R'],
  ['thighL', 'Paha Kiri'], ['shinL', 'Betis Kiri'], ['footL', 'Kaki Kiri'],
  ['thighR', 'Paha Kanan'], ['shinR', 'Betis Kanan'], ['footR', 'Kaki Kanan']
].map(([key, label]) => Object.freeze({key, label}));
const RIGNET = {
  hips: 'root', spine: 'root_dup_1', chest: 'joint_9', head: 'joint_8',
  upperArmL: 'joint_7', forearmL: 'joint_2', handL: 'joint_3',
  upperArmR: 'joint_18', forearmR: 'joint_13', handR: 'joint_14',
  thighL: 'joint_0', shinL: 'joint_5', footL: 'joint_4',
  thighR: 'joint_11', shinR: 'joint_16', footR: 'joint_15'
};
const CENTER_NAMES = {
  hips: ['hips', 'pelvis', 'hip', 'rootbone'],
  spine: ['spine', 'spine0', 'spine00', 'spine01', 'spine1', 'lowerback'],
  chest: ['chest', 'upperchest', 'spine2', 'spine02', 'spine3', 'spine03', 'spine1', 'spine01'],
  head: ['head']
};
const LIMB_NAMES = {
  upperArm: ['arm', 'upperarm'], forearm: ['forearm', 'lowerarm'], hand: ['hand', 'wrist'],
  thigh: ['upleg', 'upperleg', 'thigh'], shin: ['leg', 'lowerleg', 'shin', 'calf'], foot: ['foot', 'ankle']
};
const CHILD_ROLE = {
  spine: 'chest', chest: 'head', upperArmL: 'forearmL', forearmL: 'handL',
  upperArmR: 'forearmR', forearmR: 'handR', thighL: 'shinL', shinL: 'footL', thighR: 'shinR', shinR: 'footR'
};
const PAIRS = [0, 4, 5, 6, 1, 2, 3, 8, 7, 10, 9, 12, 11, 14, 13, 16, 15, 18, 17, 20, 19, 22, 21, 24, 23, 26, 25, 28, 27, 30, 29, 32, 31];
const EPS = 1e-12;
const V = () => new THREE.Vector3();
const finite = value => value.toArray().every(Number.isFinite);
const unit = v => v && finite(v) && Number.isFinite(v.lengthSq()) && v.lengthSq() > EPS ? v.normalize() : null;
const direction = (a, b) => a && b ? unit(b.clone().sub(a)) : null;
const midpoint = (a, b) => a && b ? a.clone().multiplyScalar(.5).addScaledVector(b, .5) : null;
const canonicalName = name => name.split(':').pop().toLowerCase().replace(/^mixamorig\d*/, '').replace(/[\s_.-]/g, '');

function basis(left, up) {
  left = left && unit(left.clone());
  up = up && unit(up.clone());
  if (!left || !up) return null;
  const forward = unit(left.clone().cross(up));
  if (!forward) return null;
  left = up.clone().cross(forward).normalize();
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(left, up, forward)).normalize();
}

function points(raw, mirror, image = false) {
  if (!Array.isArray(raw) || raw.length < 33) return Array(33).fill(null);
  return Array.from({length: 33}, (_, i) => {
    const p = raw[mirror ? PAIRS[i] : i];
    if (!p || ![p.x, p.y, p.z].every(Number.isFinite)) return null;
    for (const key of ['visibility', 'presence']) {
      if (p[key] !== undefined && (!Number.isFinite(p[key]) || p[key] < .5)) return null;
    }
    return image ? new THREE.Vector3(mirror ? 1 - p.x : p.x, p.y, p.z)
      : new THREE.Vector3(mirror ? -p.x : p.x, -p.y, -p.z);
  });
}

/** Direction retargeting only: no IK, contact solving, root travel or finger tracking.
 * All 16 roles are required for ready; absent/ambiguous names block application.
 * restTransforms is [{object, position, quaternion, scale, matrix, matrixAutoUpdate}].
 * apply().usable is the number (0..33) of accepted world landmarks, not a quality score.
 */
export class PoseRetargeter {
  constructor(root) {
    if (!root?.isObject3D) throw new TypeError('PoseRetargeter requires a THREE.Object3D root');
    this.root = root;
    this.roles = ROLES.slice();
    this.bones = [];
    this.restTransforms = [];
    this._rest = new Map();
    this._byName = new Map();
    root.updateWorldMatrix(true, true); // Includes any already-scaled wrapper outside root.
    root.traverse(object => {
      this.restTransforms.push({object, position: object.position.clone(), quaternion: object.quaternion.clone(),
        scale: object.scale.clone(), matrix: object.matrix.clone(), matrixAutoUpdate: object.matrixAutoUpdate});
      if (!object.isBone) return;
      this.bones.push(object);
      const matches = this._byName.get(object.name) || [];
      matches.push(object);
      this._byName.set(object.name, matches);
      let depth = 0;
      for (let parent = object.parent; parent; parent = parent.parent) depth++;
      this._rest.set(object, {position: object.position.clone(), quaternion: object.quaternion.clone(), scale: object.scale.clone(),
        worldPosition: object.getWorldPosition(V()), worldQuaternion: object.getWorldQuaternion(new THREE.Quaternion()).normalize(), depth});
    });
    this._validRest = this.restTransforms.every(r => finite(r.position) && finite(r.quaternion) && finite(r.scale)
      && r.quaternion.lengthSq() > EPS && r.scale.toArray().every(n => Math.abs(n) > 1e-12) && finite(r.matrix));
    this._validRest = this._validRest && [...this._rest.values()].every(r => finite(r.worldPosition) && finite(r.worldQuaternion));
    this.mapping = Object.fromEntries(ROLES.map(({key}) => [key, '']));
    // The entire known signature must match; a generic skeleton's 'root' is NOT hips.
    if (this.bones.length === 25 && Object.values(RIGNET).every(name => this._byName.get(name)?.length === 1)) {
      Object.assign(this.mapping, RIGNET);
    } else {
      const used = new Set();
      for (const {key} of ROLES) {
        let names = CENTER_NAMES[key];
        if (!names) {
          const side = key.endsWith('L') ? ['left', 'l'] : ['right', 'r'];
          names = LIMB_NAMES[key.slice(0, -1)].flatMap(part => side.flatMap(s => [s + part, part + s]));
        }
        for (const name of names) {
          const matches = this.bones.filter(b => canonicalName(b.name) === name && !used.has(b));
          if (matches.length === 1 && this._byName.get(matches[0].name).length === 1) {
            this.mapping[key] = matches[0].name;
            used.add(matches[0]);
            break;
          }
        }
      }
    }
    this._rebuild();
    this._clearHistory();
  }

  _bone(role) {
    const name = this.mapping[role], matches = this._byName.get(name);
    return name && matches?.length === 1 && matches[0].name === name ? matches[0] : null;
  }

  _restPoint(role) { return this._rest.get(this._bone(role))?.worldPosition || null; }

  _rebuild() {
    const shoulders = midpoint(this._restPoint('upperArmL'), this._restPoint('upperArmR'));
    const hips = this._restPoint('hips');
    const left = direction(this._restPoint('thighR'), this._restPoint('thighL'))
      || direction(this._restPoint('upperArmR'), this._restPoint('upperArmL'));
    const up = direction(hips, shoulders) || direction(hips, this._restPoint('head'));
    this._basis = basis(left, up);
    this._torsoHeight = hips && shoulders ? hips.distanceTo(shoulders) : 0;
    const heights = [...this._rest.values()].map(r => r.worldPosition.dot(up || new THREE.Vector3(0, 1, 0)));
    this.modelHeight = heights.length ? Math.max(...heights) - Math.min(...heights) : 0;
    this._aims = new Map();
    for (const {key} of ROLES) {
      const bone = this._bone(key);
      if (!bone || key === 'hips') continue;
      let child = this._bone(CHILD_ROLE[key]);
      let parent = child?.parent;
      while (parent && parent !== bone) parent = parent.parent;
      if (parent !== bone) child = null;
      if (!child) {
        // Hands/feet aim only if a real child exists. Never create finger joints.
        const children = bone.children.filter(b => b.isBone && this._rest.has(b));
        const preferred = key.startsWith('hand') ? /index|middle/i : /toe/i;
        children.sort((a, b) => Number(preferred.test(b.name)) - Number(preferred.test(a.name)));
        child = children.find(b => direction(this._rest.get(bone).worldPosition, this._rest.get(b).worldPosition));
      }
      let dir = child && direction(this._rest.get(bone).worldPosition, this._rest.get(child).worldPosition);
      if (!dir && key === 'head') dir = up?.clone(); // Terminal head uses anatomical up, not an invented child.
      if (dir) this._aims.set(key, dir);
    }
    this._ordered = ROLES.map(({key}) => key).filter(key => this._bone(key))
      .sort((a, b) => this._rest.get(this._bone(a)).depth - this._rest.get(this._bone(b)).depth);
  }

  _clearHistory() {
    this._smoothed = new Map();
    this._bodyDelta = new THREE.Quaternion();
    this._hipReference = null;
    this._hipOffset = 0;
    this._mirror = null;
  }

  _restoreTree() {
    for (const r of this.restTransforms) {
      r.object.position.copy(r.position);
      r.object.quaternion.copy(r.quaternion);
      r.object.scale.copy(r.scale);
      r.object.matrixAutoUpdate = r.matrixAutoUpdate;
      r.object.matrix.copy(r.matrix);
      r.object.matrixWorldNeedsUpdate = true;
    }
    this.root.updateWorldMatrix(true, true);
  }

  reset() { this._restoreTree(); this._clearHistory(); }
  restoreRest() { this.reset(); }

  setMapping(role, name) {
    if (!ROLES.some(r => r.key === role) || typeof name !== 'string') return false;
    if (name !== '' && (this._byName.get(name)?.length !== 1 || this._byName.get(name)[0].name !== name)) return false;
    this.mapping[role] = name;
    this.reset();
    this._rebuild(); // Uses captured bind-world positions, never the currently posed bones.
    return true;
  }

  problems() {
    const missing = ROLES.filter(r => !this._bone(r.key)).map(r => r.key);
    const counts = new Map();
    for (const bone of this.bones) counts.set(bone.name, (counts.get(bone.name) || 0) + 1);
    const duplicates = new Set([...counts].filter(([, count]) => count > 1).map(([name]) => name));
    const mapped = new Set();
    for (const {key} of ROLES) {
      const name = this.mapping[key];
      if (name && mapped.has(name)) duplicates.add(name);
      mapped.add(name);
    }
    return {missing, duplicates: [...duplicates], ready: !missing.length && !duplicates.size
      && this.bones.every(b => !!b.name) && this._validRest && !!this._basis && this.modelHeight > 1e-6};
  }

  _writeWorldQuaternion(bone, world) {
    const parentQ = bone.parent ? bone.parent.getWorldQuaternion(new THREE.Quaternion()).normalize() : new THREE.Quaternion();
    if (!finite(parentQ) || parentQ.lengthSq() < EPS) return false;
    const local = parentQ.invert().multiply(world).normalize();
    if (!finite(local)) return false;
    bone.quaternion.copy(local);
    bone.updateMatrix(); // Also supports explicitly managed bone matrices.
    bone.updateWorldMatrix(false, true);
    return true;
  }

  apply(worldLandmarks, imageLandmarks, options = {}) {
    options = options || {};
    const mirror = options.mirror === true;
    const p = points(worldLandmarks, mirror);
    const usable = p.filter(Boolean).length;
    if (!this.problems().ready) return {applied: false, usable, reason: 'mapping-not-ready'};
    if (!usable) return {applied: false, usable, reason: 'no-confident-world-landmarks'};
    const smoothing = Number.isFinite(options.smoothing) ? THREE.MathUtils.clamp(options.smoothing, 0, 1) : .55;
    const dt = Number.isFinite(options.dt) && options.dt >= 0 ? Math.min(options.dt, 1) : 1 / 24;
    const alpha = dt === 0 ? 0 : 1 - Math.pow(smoothing, dt * 24);
    if (this._mirror !== null && this._mirror !== mirror) this._clearHistory();
    this._mirror = mirror;
    const hipMid = midpoint(p[23], p[24]), shoulderMid = midpoint(p[11], p[12]);
    const up = direction(hipMid, shoulderMid);
    const hipBasis = basis(direction(p[24], p[23]), up);
    const shoulderBasis = basis(direction(p[12], p[11]), up);
    const inModel = q => this._basis.clone().multiply(q).multiply(this._basis.clone().invert()).normalize();
    const bodyDelta = hipBasis ? inModel(hipBasis) : this._bodyDelta;
    const chestDelta = shoulderBasis ? inModel(shoulderBasis) : bodyDelta;
    const headMid = midpoint(p[7], p[8]) || midpoint(p[2], p[5]);
    const dirs = {
      spine: up, chest: direction(shoulderMid, headMid) || up, head: direction(shoulderMid, headMid),
      upperArmL: direction(p[11], p[13]), forearmL: direction(p[13], p[15]), handL: direction(p[15], p[19]),
      upperArmR: direction(p[12], p[14]), forearmR: direction(p[14], p[16]), handR: direction(p[16], p[20]),
      thighL: direction(p[23], p[25]), shinL: direction(p[25], p[27]), footL: direction(p[27], p[31]),
      thighR: direction(p[24], p[26]), shinR: direction(p[26], p[28]), footR: direction(p[28], p[32])
    };
    const targets = new Map();
    for (const key of this._ordered) {
      const bone = this._bone(key), rest = this._rest.get(bone);
      let target;
      if (key === 'hips') {
        if (hipBasis) target = bodyDelta.clone().multiply(rest.worldQuaternion);
      } else if (dirs[key] && this._aims.has(key)) {
        const frame = key === 'chest' || key === 'head' ? chestDelta
          : key === 'spine' ? bodyDelta.clone().slerp(chestDelta, .5) : bodyDelta;
        const restDir = this._aims.get(key).clone().applyQuaternion(frame);
        const targetDir = dirs[key].clone().applyQuaternion(this._basis).normalize();
        target = new THREE.Quaternion().setFromUnitVectors(restDir, targetDir).multiply(frame).multiply(rest.worldQuaternion);
      }
      if (target && finite(target) && target.lengthSq() > EPS) targets.set(bone, target.normalize());
    }
    if (!targets.size) return {applied: false, usable, reason: 'degenerate-or-missing-segments'};
    if (hipBasis) this._bodyDelta.copy(bodyDelta);
    this._restoreTree(); // Positions/scales and unmanaged joints remain exactly bind-rest.
    let applied = false;
    for (const key of this._ordered) {
      const bone = this._bone(key), target = targets.get(bone);
      const previous = this._smoothed.get(bone);
      const q = target ? (previous ? previous.clone().slerp(target, alpha) : target.clone()) : previous;
      // A missing segment keeps its previous absolute orientation; before its first
      // reliable observation it safely inherits its parent's rest-local transform.
      if (q && this._writeWorldQuaternion(bone, q)) {
        if (target) { this._smoothed.set(bone, q.clone()); applied = true; }
      }
    }
    if (options.hipDrop === false) {
      this._hipReference = null;
      this._hipOffset = 0;
    } else {
      const im = points(imageLandmarks, mirror, true);
      const h = midpoint(im[23], im[24]), s = midpoint(im[11], im[12]);
      const torso = h && s ? h.distanceTo(s) : 0;
      if (hipBasis && h && s && Number.isFinite(torso) && torso > 1e-4 && this._torsoHeight > 1e-6) {
        if (!this._hipReference) this._hipReference = {y: h.y, torso};
        const drop = THREE.MathUtils.clamp(-(h.y - this._hipReference.y) / this._hipReference.torso * this._torsoHeight,
          -this.modelHeight * .5, this.modelHeight * .25);
        this._hipOffset += (drop - this._hipOffset) * alpha;
      }
    }
    const hip = this._bone('hips');
    if (hip && this._hipOffset !== 0) {
      // Translate WORLD vertical into parent-local units, including wrapper scale
      // and rotation. Adding this to last frame's local position would drift.
      const inverse = hip.parent ? hip.parent.matrixWorld.clone() : new THREE.Matrix4();
      if (finite(inverse) && Math.abs(inverse.determinant()) > 1e-18) {
        inverse.invert();
        const delta = new THREE.Vector3(0, this._hipOffset, 0).applyMatrix4(inverse).sub(V().applyMatrix4(inverse));
        if (finite(delta)) hip.position.copy(this._rest.get(hip).position).add(delta);
      }
      hip.updateMatrix();
    }
    this.root.updateWorldMatrix(true, true);
    return {applied, usable};
  }

  capture() {
    const names = this.bones.map(b => b.name);
    if (names.some(n => !n) || new Set(names).size !== names.length) throw new Error('Capture requires unique, nonempty bone names');
    if (this.bones.some(b => !finite(b.quaternion) || !finite(b.position))) throw new Error('Cannot capture non-finite bone transforms');
    const hip = this._bone('hips');
    return {quaternions: Object.fromEntries(this.bones.map(b => [b.name, b.quaternion.toArray()])),
      positions: hip ? Object.fromEntries([[hip.name, hip.position.toArray()]]) : {}};
  }
}

export default PoseRetargeter;
