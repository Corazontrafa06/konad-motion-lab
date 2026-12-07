'use strict';

const PREFERRED = new Map(['jab', 'cross', 'hook', 'frontkick'].map((name, i) => [name, i]));

// Return a new array, preserving source order within each rank (including unknown names).
function orderedClips(clips) {
  if (!Array.isArray(clips)) throw new TypeError('clips must be an array');
  return clips.map((clip, source) => {
    if (!clip || typeof clip.name !== 'string') throw new TypeError('clip.name must be a string');
    return { clip, source, rank: PREFERRED.get(clip.name.toLowerCase()) ?? PREFERRED.size };
  }).sort((a, b) => a.rank - b.rank || a.source - b.source).map(({ clip }) => clip);
}

function finite(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError(`${label} must be a finite number`);
  }
}

function validSpeed(value) {
  finite(value, 'speed');
  if (value < 0.25 || value > 2) throw new RangeError('speed must be between 0.25 and 2');
}

class Player {
  constructor(clips = []) {
    if (!Array.isArray(clips)) throw new TypeError('clips must be an array');
    const metadata = clips.map((clip) => {
      if (!clip || typeof clip.name !== 'string') throw new TypeError('clip.name must be a string');
      finite(clip.duration, 'clip.duration');
      if (clip.duration < 0 || clip.duration > 3600) {
        throw new RangeError('clip.duration must be between 0 and 3600 seconds');
      }
      return Object.freeze({ name: clip.name, duration: clip.duration });
    }).filter((clip) => clip.duration > 0);
    // Metadata is copied and immutable so zero-duration clips cannot appear during traversal.
    Object.defineProperty(this, 'clips', { value: Object.freeze(metadata), enumerable: true });
    this._starts = [];
    this._total = 0;
    for (const clip of metadata) {
      this._starts.push(this._total);
      this._total += clip.duration;
    }
    this.index = metadata.length ? 0 : -1;
    this.time = 0;
    this.playing = false;
    this.loop = true;
    this.sequence = false;
    this.speed = 1;
  }

  get duration() {
    return this.clips[this.index]?.duration ?? 0;
  }

  select(index, play = true) {
    if (!Number.isInteger(index) || index < 0 || index >= this.clips.length) {
      throw new RangeError('clip index is out of range');
    }
    this.index = index;
    this.time = 0;
    this.playing = Boolean(play);
  }

  toggle() {
    this.playing = this.clips.length ? !this.playing : false;
    return this.playing;
  }

  seek(time) {
    finite(time, 'time');
    this.time = Math.max(0, Math.min(this.duration, time));
    this.playing = false;
  }

  step(deltaSeconds) {
    finite(deltaSeconds, 'deltaSeconds');
    this.time = Math.max(0, Math.min(this.duration, this.time + deltaSeconds));
    this.playing = false;
  }

  restart() {
    this.time = 0;
    this.playing = false;
  }

  setSpeed(speed) {
    validSpeed(speed);
    this.speed = speed;
  }

  advance(dt) {
    finite(dt, 'dt');
    if (dt < 0) throw new RangeError('dt must not be negative');
    validSpeed(this.speed);
    if (!this.playing || dt === 0 || this.index < 0) return false;

    const oldIndex = this.index;
    const oldTime = this.time;
    const length = this.sequence ? this._total : this.duration;
    const position = this.sequence ? this._starts[this.index] + this.time : this.time;
    let elapsed = dt * this.speed;
    let target;
    if (this.loop) {
      // Halving before multiplication avoids overflow, even for subnormal durations.
      if (!Number.isFinite(elapsed)) elapsed = ((dt / 2 * this.speed) % length) * 2;
      target = (position + elapsed % length) % length;
    } else {
      target = Math.min(length, position + elapsed);
    }
    if (!this.loop && target === length) {
      if (this.sequence) this.index = this.clips.length - 1;
      this.time = this.duration;
      this.playing = false;
    } else {
      if (this.sequence) {
        let low = 0;
        let high = this.clips.length;
        while (low + 1 < high) {
          const middle = Math.floor((low + high) / 2);
          if (this._starts[middle] <= target) low = middle;
          else high = middle;
        }
        this.index = low;
        this.time = target - this._starts[low];
      } else {
        this.time = target;
      }
    }
    return this.index !== oldIndex || this.time !== oldTime;
  }

  snapshot() {
    return {
      index: this.index,
      time: this.time,
      playing: this.playing,
      loop: this.loop,
      sequence: this.sequence,
      speed: this.speed,
      duration: this.duration,
      name: this.clips[this.index]?.name ?? null
    };
  }
}

module.exports = { Player, orderedClips };
