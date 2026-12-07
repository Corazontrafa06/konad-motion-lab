'use strict';

// No DOM, network, Three singleton, file I/O or model mutation in this module.
const LIMITS = Object.freeze({videoBytes: 200 * 1024 * 1024, trimSeconds: 30,
  minFps: 12, maxFps: 24, samples: 721, canvasSide: 640, liveFps: 12,
  maxDt: .25, coverage: .65});
const MAX_FLOAT32 = 3.4028234663852886e38;
const own = (object, key) => object != null && Object.hasOwn(object, key);

function number(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new TypeError(`${label} must be finite`);
  return value;
}
function float32(value, label) {
  number(value, label);
  if (Math.abs(value) > MAX_FLOAT32) throw new RangeError(`${label} exceeds float32`);
  return value;
}
function vector(value, size, label) {
  if (!Array.isArray(value) || value.length !== size) throw new TypeError(`${label} must have ${size} components`);
  return value.map(n => float32(n, label));
}
function quaternion(value) {
  const q = vector(value, 4, 'quaternion');
  const length = Math.hypot(...q);
  if (!Number.isFinite(length) || length < 1e-12) throw new RangeError('Invalid quaternion length');
  return q.map(n => n / length);
}

function validateVideoFile(file) {
  if (!file || typeof file.name !== 'string' || !Number.isSafeInteger(file.size)
    || file.size <= 0 || file.size > LIMITS.videoBytes) throw new RangeError('Video lokal harus berukuran 1 byte–200 MiB.');
  if (!(typeof file.type === 'string' && /^video\//i.test(file.type)) && !/\.(mp4|webm|mov|m4v|ogv|ogg)$/i.test(file.name)) {
    throw new TypeError('Pilih video lokal MP4 / WebM atau format video yang didukung browser.');
  }
  return {name: file.name, size: file.size};
}
function validateMetadata(duration, width, height) {
  number(duration, 'Video duration'); number(width, 'Video width'); number(height, 'Video height');
  if (duration <= 0 || !Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0
    || width > 65535 || height > 65535) throw new RangeError('Durasi / dimensi video tidak valid.');
  return {duration, width, height};
}
function canvasSize(width, height) {
  validateMetadata(1, width, height);
  const scale = Math.min(1, LIMITS.canvasSide / Math.max(width, height));
  return {width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale))};
}
function samplingPlan(duration, start, end, fps) {
  number(duration, 'duration'); number(start, 'trim start'); number(end, 'trim end'); number(fps, 'fps');
  if (duration <= 0 || start < 0 || end > duration || end <= start) throw new RangeError('Trim harus berada di dalam durasi video dan akhir > mulai.');
  if (end - start > LIMITS.trimSeconds) throw new RangeError('Interval trim maksimum 30 detik.');
  if (!Number.isInteger(fps) || fps < LIMITS.minFps || fps > LIMITS.maxFps) throw new RangeError('FPS bake harus 12–24.');
  const length = end - start;
  // Fixed-rate interior, exact endpoint, no cumulative floating-point addition.
  const times = [0];
  for (let i = 1; i / fps < length - 1e-6; i++) times.push(i / fps);
  times.push(length);
  if (times.length > LIMITS.samples || Math.fround(length) <= 0) throw new RangeError('Sampling melewati batas atau interval terlalu kecil.');
  const mediaTimes = times.map(t => start + t);
  for (let i = 1; i < times.length; i++) {
    if (Math.fround(times[i]) <= Math.fround(times[i - 1]) || mediaTimes[i] <= mediaTimes[i - 1]) {
      throw new RangeError('Presisi waktu video tidak cukup untuk sampling.');
    }
  }
  return {start, end, fps, duration: length, times, mediaTimes, count: times.length};
}
function clampDt(dt, fallback = 1 / 24) {
  return Number.isFinite(dt) && dt > 0 ? Math.min(LIMITS.maxDt, dt)
    : Math.min(LIMITS.maxDt, Math.max(0, Number.isFinite(fallback) ? fallback : 1 / 24));
}

// A VIDEO graph's input timestamps must increase over its ENTIRE lifetime,
// including backwards seeks, repeated bakes and source replacements.
class TimestampClock {
  constructor() { this.last = -1; this.media = null; }
  resetMedia() { this.media = null; } // Deliberately does NOT reset last.
  next(mediaSeconds) {
    number(mediaSeconds, 'media timestamp');
    if (mediaSeconds < 0) throw new RangeError('Negative media timestamp');
    const delta = this.media === null ? 1 : (mediaSeconds - this.media) * 1000;
    const step = Number.isFinite(delta) && delta > 0 ? Math.max(1, Math.min(60000, Math.round(delta))) : 1;
    if (this.last > Number.MAX_SAFE_INTEGER - step) throw new RangeError('Timestamp clock exhausted');
    this.last = this.last < 0 ? 0 : this.last + step;
    this.media = mediaSeconds;
    return this.last;
  }
}
function coverage(total, detected) {
  if (!Number.isInteger(total) || !Number.isInteger(detected) || total < 1 || detected < 0 || detected > total) {
    throw new RangeError('Invalid frame counts');
  }
  return {total, detected, ratio: detected / total, accepted: detected >= 2 && detected / total >= LIMITS.coverage};
}
function uniqueClipName(value, clips) {
  const base = (typeof value === 'string' ? value.trim() : '').slice(0, 80) || 'Video_Mocap';
  const used = new Set(clips.map(clip => String(clip.name)));
  let name = base, n = 2;
  while (used.has(name)) name = `${base.slice(0, 68)}_${n++}`;
  return name;
}
function clipRows(clips) {
  return clips.map((clip, index) => ({index, name: String(clip.name || `Klip ${index + 1}`),
    duration: Number.isFinite(clip.duration) && clip.duration >= 0 ? clip.duration : 0,
    tracks: Array.isArray(clip.tracks) ? clip.tracks.length : 0}));
}
function boneOptions(bones) {
  const counts = new Map();
  for (const bone of bones) counts.set(bone.name, (counts.get(bone.name) || 0) + 1);
  return bones.map((bone, index) => ({name: bone.name, index,
    disabled: !bone.name || counts.get(bone.name) > 1,
    label: bone.name ? `${bone.name}${counts.get(bone.name) > 1 ? ' (duplikat)' : ''}` : `(tanpa nama #${index + 1})`}));
}

/** Frames are captures of LOCAL rest-based transforms, NOT world quaternions.
 * Null frames hold the last pose; initial gaps use captured rest, not a future
 * observation. UUID bindings avoid reserved characters AND non-bone name clashes.
 * Calling code constructs Three tracks; every actual bone gets a quaternion track.
 */
function buildClipData({times, frames, rest, bones, hip}) {
  if (!Array.isArray(times) || times.length < 2 || times.length > LIMITS.samples
    || !Array.isArray(frames) || frames.length !== times.length) throw new RangeError('Invalid sample arrays');
  const outputTimes = times.map(t => float32(t, 'sample time'));
  if (outputTimes[0] !== 0 || outputTimes.at(-1) <= 0 || outputTimes.at(-1) > LIMITS.trimSeconds) throw new RangeError('Invalid clip duration');
  for (let i = 1; i < outputTimes.length; i++) {
    if (Math.fround(outputTimes[i]) <= Math.fround(outputTimes[i - 1])) throw new RangeError('Sample times must strictly increase in float32');
  }
  if (!Array.isArray(bones) || !bones.length || !bones.some(b => b.name === hip)) throw new TypeError('All bones and the mapped hip are required');
  const names = new Set(), bindings = new Set();
  for (const bone of bones) {
    if (!bone || typeof bone.name !== 'string' || !bone.name || names.has(bone.name)
      || typeof bone.binding !== 'string' || !/^[\w-]+$/.test(bone.binding) || bindings.has(bone.binding)) {
      throw new TypeError('Bone names and UUID bindings must be unique and unambiguous');
    }
    names.add(bone.name); bindings.add(bone.binding);
  }
  const validate = pose => {
    if (!pose || typeof pose !== 'object') throw new TypeError('Missing capture');
    const qs = new Map();
    for (const {name} of bones) {
      if (!own(pose.quaternions, name)) throw new TypeError('Capture is missing a bone');
      qs.set(name, quaternion(pose.quaternions[name]));
    }
    if (!own(pose.positions, hip)) throw new TypeError('Capture is missing hip position');
    return {qs, hip: vector(pose.positions[hip], 3, 'hip position')};
  };
  let previous = validate(rest);
  const rows = bones.map(b => ({name: `${b.binding}.quaternion`, type: 'quaternion', times: outputTimes.slice(), values: []}));
  const hipBinding = bones.find(b => b.name === hip).binding;
  const position = {name: `${hipBinding}.position`, type: 'vector', times: outputTimes.slice(), values: []};
  let detected = 0;
  for (const frame of frames) {
    const current = frame == null ? previous : validate(frame);
    if (frame != null) detected++;
    bones.forEach(({name}, index) => {
      const q = current.qs.get(name).slice(), prior = previous.qs.get(name);
      if (q.reduce((sum, n, k) => sum + n * prior[k], 0) < 0) for (let k = 0; k < 4; k++) q[k] = -q[k];
      current.qs.set(name, q);
      rows[index].values.push(...q);
    });
    position.values.push(...current.hip);
    previous = current;
  }
  const quality = coverage(frames.length, detected);
  if (!quality.accepted) throw new RangeError(`Bake ditolak: ${detected}/${frames.length} frame berhasil; perlu ≥65% dan minimal 2.`);
  return {duration: outputTimes.at(-1), tracks: [...rows, position], ...quality};
}

module.exports = {LIMITS, validateVideoFile, validateMetadata, canvasSize, samplingPlan, clampDt,
  TimestampClock, coverage, uniqueClipName, clipRows, boneOptions, buildClipData};
