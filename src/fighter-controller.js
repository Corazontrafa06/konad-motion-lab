import * as THREE from 'three';

const CLIP_FOR_STATE = {
  idle: 'CombatIdle',
  walk: 'WalkForward',
  punch: 'JabCross',
  kick: 'RoundhouseKick',
  jump: 'Jump',
  block: 'BlockGuard',
  roll: 'Roll',
};

const ACTION_STATES = new Set(['punch', 'kick', 'jump', 'roll']);

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

export class FighterController {
  constructor(model) {
    this.model = model;
    this.active = false;
    this.state = 'idle';
    this.x = 0;
    this.z = 0;
    this.facing = 1; // +1 right / -1 left (legacy indicator)
    this.yaw = 0; // glTF +Z faces camera at yaw = 0!
    this.cameraYaw = 0;
    this.stateTime = 0;
    this.comboCount = 0;
    this.input = { moveX: 0, moveZ: 0, block: false };
    this.queuedAction = null;
    this.basePos = model?.stage ? model.stage.position.clone() : new THREE.Vector3();
    this.baseRotY = model?.stage ? model.stage.rotation.y : 0;
    this.clips = new Map();
    this.stateClips = new Map();
    this.actions = new Map();
    this.currentAction = null;
    if (model?.clips && model?.mixer) {
      for (const clip of model.clips) {
        this.clips.set(clip.name, clip);
      }
    }
    for (const [st, clipName] of Object.entries(CLIP_FOR_STATE)) {
      if (this.clips.has(clipName)) this.stateClips.set(st, this.clips.get(clipName));
    }
  }

  get playable() {
    return this.stateClips.has('idle') && (this.stateClips.has('walk') || this.stateClips.has('punch') || this.stateClips.has('kick'));
  }

  availableMoves() {
    return Object.keys(CLIP_FOR_STATE).filter(st => this.stateClips.has(st));
  }

  bindMove(stateName, clip) {
    if (!Object.hasOwn(CLIP_FOR_STATE, stateName) || !clip) return false;
    this.clips.set(clip.name, clip);
    this.stateClips.set(stateName, clip);
    this.actions.delete(clip.name);
    return true;
  }

  enter() {
    if (!this.model || !this.playable) return false;
    this.active = true;
    this.x = 0;
    this.z = 0;
    this.facing = 1;
    this.yaw = 0; // Face forward (+Z) cleanly toward 3/4 camera on start!
    this.cameraYaw = 0;
    this.state = 'idle';
    this.stateTime = 0;
    this.comboCount = 0;
    this.input.moveX = 0;
    this.input.moveZ = 0;
    this.input.block = false;
    this.queuedAction = null;
    this.model.mixer.stopAllAction();
    this.actions.clear();
    this.currentAction = null;
    this._playState('idle', 0);
    this._syncTransform();
    return true;
  }

  exit() {
    this.active = false;
    this.input.moveX = 0;
    this.input.moveZ = 0;
    this.input.block = false;
    this.queuedAction = null;
    if (this.model?.stage) {
      this.model.stage.position.copy(this.basePos);
      this.model.stage.rotation.y = this.baseRotY;
    }
    this.model?.mixer?.stopAllAction();
    this.currentAction = null;
  }

  // moveX: -1 left .. +1 right (screen space); moveZ: -1 up/forward .. +1 down/back (screen space)
  setMove(x, z = 0) {
    this.input.moveX = clamp(Number(x) || 0, -1, 1);
    this.input.moveZ = clamp(Number(z) || 0, -1, 1);
  }

  // Camera azimuth yaw in radians (atan2(camPos.x - target.x, camPos.z - target.z))
  setCameraYaw(rad) {
    this.cameraYaw = Number.isFinite(rad) ? rad : 0;
  }

  setBlock(holding) {
    this.input.block = Boolean(holding);
  }

  trigger(actionName) {
    if (!this.active || !ACTION_STATES.has(actionName)) return false;
    if (!this.stateClips.has(actionName)) return false;
    if (!ACTION_STATES.has(this.state)) {
      this._playState(actionName, 0.08);
      if (actionName === 'punch' || actionName === 'kick') this.comboCount++;
      return true;
    }
    this.queuedAction = actionName;
    return true;
  }

  _durationOf(stateName) {
    const clip = this.stateClips.get(stateName);
    return clip ? clip.duration : 0.8;
  }

  _playState(nextState, fadeSec = 0.1) {
    const clip = this.stateClips.get(nextState) || this.stateClips.get('idle');
    this.state = nextState;
    this.stateTime = 0;
    if (!clip || !this.model?.mixer) return;
    let action = this.actions.get(clip.name);
    if (!action) {
      action = this.model.mixer.clipAction(clip);
      this.actions.set(clip.name, action);
    }
    const looping = nextState === 'idle' || nextState === 'walk' || nextState === 'block';
    action.reset();
    action.setLoop(looping ? THREE.LoopRepeat : THREE.LoopOnce, looping ? Infinity : 1);
    action.clampWhenFinished = !looping;
    action.setEffectiveTimeScale(1);
    action.setEffectiveWeight(1);
    action.play();
    if (this.currentAction && this.currentAction !== action && fadeSec > 0) {
      this.currentAction.crossFadeTo(action, fadeSec, false);
    } else if (this.currentAction && this.currentAction !== action) {
      this.currentAction.stop();
    }
    this.currentAction = action;
  }

  _syncTransform() {
    if (!this.model?.stage) return;
    this.model.stage.position.set(this.basePos.x + this.x, this.basePos.y, this.basePos.z + this.z);
    this.model.stage.rotation.y = this.yaw;
  }

  _worldMoveVec() {
    let sx = this.input.moveX;
    let sz = this.input.moveZ;
    const mag = Math.hypot(sx, sz);
    if (mag < 0.05) return { dx: 0, dz: 0, mag: 0 };
    if (mag > 1) { sx /= mag; sz /= mag; }
    // Rotate screen-space input (sx=right, sz=toward camera) by cameraYaw into world XZ
    const c = Math.cos(this.cameraYaw);
    const s = Math.sin(this.cameraYaw);
    return {
      dx: sx * c + sz * s,
      dz: -sx * s + sz * c,
      mag: Math.min(1, mag),
    };
  }

  step(dt) {
    if (!this.active || !this.model) return false;
    const h = Number.isFinite(dt) ? clamp(dt, 0, 0.05) : 0;
    if (h <= 0) return false;

    this.stateTime += h;
    const { dx, dz, mag } = this._worldMoveVec();
    const walkSpeed = 3.15; // Stride-matched to CC0 Jog_Fwd_Loop (zero foot drag!)
    const airSpeed = 2.25;
    const rollSpeed = 3.85;
    const bound = 6.5;

    let targetYaw = this.yaw;
    if (ACTION_STATES.has(this.state)) {
      const dur = this._durationOf(this.state);
      if (this.state === 'jump' && mag > 0.05) {
        this.x = clamp(this.x + dx * airSpeed * h, -bound, bound);
        this.z = clamp(this.z + dz * airSpeed * h, -bound, bound);
        targetYaw = Math.atan2(dx, dz);
      } else if (this.state === 'roll' && this.stateTime < dur * 0.78) {
        this.x = clamp(this.x + Math.sin(this.yaw) * rollSpeed * h, -bound, bound);
        this.z = clamp(this.z + Math.cos(this.yaw) * rollSpeed * h, -bound, bound);
      } else if ((this.state === 'punch' || this.state === 'kick') && this.stateTime < dur * 0.45) {
        this.x = clamp(this.x + Math.sin(this.yaw) * 0.36 * h, -bound, bound);
        this.z = clamp(this.z + Math.cos(this.yaw) * 0.36 * h, -bound, bound);
      }
      if (this.stateTime >= dur - 0.03) {
        if (this.queuedAction) {
          const next = this.queuedAction;
          this.queuedAction = null;
          this._playState(next, 0.07);
          if (next === 'punch' || next === 'kick') this.comboCount++;
        } else if (this.input.block && this.stateClips.has('block')) {
          this._playState('block', 0.1);
        } else if (mag > 0.05 && this.stateClips.has('walk')) {
          this._playState('walk', 0.1);
        } else {
          this._playState('idle', 0.12);
        }
      }
    } else if (this.input.block && this.stateClips.has('block')) {
      if (this.state !== 'block') this._playState('block', 0.08);
    } else if (mag > 0.05) {
      this.x = clamp(this.x + dx * walkSpeed * h, -bound, bound);
      this.z = clamp(this.z + dz * walkSpeed * h, -bound, bound);
      targetYaw = Math.atan2(dx, dz);
      if (Math.abs(dx) > 0.1) this.facing = dx >= 0 ? 1 : -1;
      if (this.state !== 'walk' && this.stateClips.has('walk')) {
        this._playState('walk', 0.1);
      }
    } else if (this.state !== 'idle') {
      this._playState('idle', 0.12);
    }

    // Smooth 360-degree turn toward heading
    let diff = targetYaw - this.yaw;
    while (diff > Math.PI) diff -= 2 * Math.PI;
    while (diff < -Math.PI) diff += 2 * Math.PI;
    this.yaw += diff * Math.min(1, h * 14);

    this.model.mixer.update(h);
    this._syncTransform();
    return true;
  }

  snapshot() {
    return {
      active: this.active,
      state: this.state,
      x: Number(this.x.toFixed(3)),
      z: Number(this.z.toFixed(3)),
      yaw: Number(this.yaw.toFixed(3)),
      facing: this.facing,
      comboCount: this.comboCount,
      moves: this.availableMoves(),
    };
  }
}
