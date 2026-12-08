import * as THREE from 'three';

const CLIP_FOR_STATE = {
  idle: 'CombatIdle',
  walk: 'WalkForward',
  punch: 'JabCross',
  kick: 'RoundhouseKick',
  jump: 'Jump',
  block: 'BlockGuard',
};

const ACTION_STATES = new Set(['punch', 'kick', 'jump']);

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
    this.facing = 1; // +1 = right (+X), -1 = left (-X)
    this.yaw = Math.PI / 2; // model rest faces -Z in glTF; +PI/2 faces +X, -PI/2 faces -X
    this.stateTime = 0;
    this.comboCount = 0;
    this.input = { moveX: 0, block: false };
    this.queuedAction = null;
    this.basePos = model?.stage ? model.stage.position.clone() : new THREE.Vector3();
    this.baseRotY = model?.stage ? model.stage.rotation.y : 0;
    this.clips = new Map();
    this.actions = new Map();
    this.currentAction = null;
    if (model?.clips && model?.mixer) {
      for (const clip of model.clips) {
        this.clips.set(clip.name, clip);
      }
    }
  }

  get playable() {
    return this.clips.has('CombatIdle') && (this.clips.has('WalkForward') || this.clips.has('JabCross') || this.clips.has('RoundhouseKick'));
  }

  availableMoves() {
    return Object.entries(CLIP_FOR_STATE)
      .filter(([, clipName]) => this.clips.has(clipName))
      .map(([state]) => state);
  }

  enter() {
    if (!this.model || !this.playable) return false;
    this.active = true;
    this.x = 0;
    this.z = 0;
    this.facing = 1;
    this.yaw = Math.PI / 2;
    this.state = 'idle';
    this.stateTime = 0;
    this.comboCount = 0;
    this.input.moveX = 0;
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
    this.input.block = false;
    this.queuedAction = null;
    if (this.model?.stage) {
      this.model.stage.position.copy(this.basePos);
      this.model.stage.rotation.y = this.baseRotY;
    }
    this.model?.mixer?.stopAllAction();
    this.currentAction = null;
  }

  setMove(dir) {
    this.input.moveX = clamp(Number(dir) || 0, -1, 1);
  }

  setBlock(holding) {
    this.input.block = Boolean(holding);
  }

  trigger(actionName) {
    if (!this.active || !ACTION_STATES.has(actionName)) return false;
    const clipName = CLIP_FOR_STATE[actionName];
    if (!this.clips.has(clipName)) return false;
    if (!ACTION_STATES.has(this.state)) {
      this._playState(actionName, 0.08);
      if (actionName === 'punch' || actionName === 'kick') this.comboCount++;
      return true;
    }
    // Queue follow-up attack near end of current attack for responsive combo feel
    this.queuedAction = actionName;
    return true;
  }

  _durationOf(stateName) {
    const clip = this.clips.get(CLIP_FOR_STATE[stateName]);
    return clip ? clip.duration : 0.8;
  }

  _playState(nextState, fadeSec = 0.1) {
    const clipName = CLIP_FOR_STATE[nextState];
    const clip = this.clips.get(clipName) || this.clips.get('CombatIdle');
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

  step(dt) {
    if (!this.active || !this.model) return false;
    const h = Number.isFinite(dt) ? clamp(dt, 0, 0.05) : 0;
    if (h <= 0) return false;

    this.stateTime += h;
    const move = this.input.moveX;
    const walkSpeed = 2.35;
    const airSpeed = 1.95;

    if (ACTION_STATES.has(this.state)) {
      const dur = this._durationOf(this.state);
      // Horizontal movement during jump or subtle combat step-in during strikes
      if (this.state === 'jump' && Math.abs(move) > 0.05) {
        this.x = clamp(this.x + move * airSpeed * h, -5.2, 5.2);
      } else if ((this.state === 'punch' || this.state === 'kick') && this.stateTime < dur * 0.45) {
        this.x = clamp(this.x + this.facing * 0.38 * h, -5.2, 5.2);
      }
      if (this.stateTime >= dur - 0.03) {
        if (this.queuedAction) {
          const next = this.queuedAction;
          this.queuedAction = null;
          this._playState(next, 0.07);
          if (next === 'punch' || next === 'kick') this.comboCount++;
        } else if (this.input.block && this.clips.has('BlockGuard')) {
          this._playState('block', 0.1);
        } else if (Math.abs(move) > 0.05 && this.clips.has('WalkForward')) {
          this._playState('walk', 0.1);
        } else {
          this._playState('idle', 0.12);
        }
      }
    } else if (this.input.block && this.clips.has('BlockGuard')) {
      if (this.state !== 'block') this._playState('block', 0.08);
    } else if (Math.abs(move) > 0.05) {
      this.facing = move > 0 ? 1 : -1;
      this.x = clamp(this.x + move * walkSpeed * h, -5.2, 5.2);
      if (this.state !== 'walk' && this.clips.has('WalkForward')) {
        this._playState('walk', 0.1);
      }
    } else if (this.state !== 'idle') {
      this._playState('idle', 0.12);
    }

    // Smooth fighter turn yaw toward facing direction
    // Rest pose faces -Z (glTF +Z = back, -Z = front); Wait: check glTF export_yup=True!
    // In Blender Konad faces -Y -> glTF export_yup maps Blender (X,Y,Z) to glTF (X,Z,-Y) => facing +Z!
    // So rotation.y = +PI/2 aims +Z toward +X (right), rotation.y = -PI/2 aims +Z toward -X (left)!
    const targetYaw = this.facing >= 0 ? Math.PI / 2 : -Math.PI / 2;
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
      facing: this.facing,
      comboCount: this.comboCount,
      moves: this.availableMoves(),
    };
  }
}
