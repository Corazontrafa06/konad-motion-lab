import * as THREE from 'three';
import {GLTFExporter} from 'three/addons/exporters/GLTFExporter.js';
import core from './mocap-core.cjs';

const {LIMITS, validateVideoFile, validateMetadata, canvasSize, samplingPlan, clampDt,
  TimestampClock, uniqueClipName, clipRows, boneOptions, buildClipData} = core;
const IDS = ['mocapPanel', 'mocapTitle', 'vidDrop', 'vidInput', 'videoInfo', 'videoBox', 'vidEl', 'vidCanvas',
  'trimStart', 'trimEnd', 'trimInfo', 'btnLive', 'btnBake', 'btnReset', 'btnCancelBake', 'progWrap', 'progBar',
  'progText', 'aiBadge', 'status', 'selModel', 'txtClipName', 'rngSmooth', 'lblSmooth', 'rngFps', 'lblFps', 'chkMirror',
  'chkHipDrop', 'chkHipLateral', 'chkFootFloor', 'clipList', 'btnExport', 'mappingInfo', 'boneMapUI'];
const POSE_MODELS = {
  full: {label: 'Full', asset: 'vendor/mediapipe/pose_landmarker_full.task'},
  lite: {label: 'Lite', asset: 'vendor/mediapipe/pose_landmarker_lite.task'}
};
const CONNECTIONS = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24],
  [23, 25], [25, 27], [27, 31], [24, 26], [26, 28], [28, 32]];
const abortError = () => Object.assign(new Error('Pemrosesan dibatalkan.'), {name: 'AbortError'});
const isAbort = error => error?.name === 'AbortError';
const message = error => error instanceof Error ? error.message : String(error);

// Races cancellation without leaving rejected background promises unobserved.
function abortable(promise, signal) {
  if (signal.aborted) { Promise.resolve(promise).catch(() => {}); return Promise.reject(abortError()); }
  return new Promise((resolve, reject) => {
    const abort = () => { cleanup(); reject(abortError()); };
    const cleanup = () => signal.removeEventListener('abort', abort);
    signal.addEventListener('abort', abort, {once: true});
    Promise.resolve(promise).then(value => { cleanup(); resolve(value); }, error => { cleanup(); reject(error); });
  });
}

// Register BEFORE assigning src/currentTime. All event listeners and timers are
// removed on success, decode failure, timeout AND cancellation. Same-time seeks
// resolve from readyState instead of waiting for a seeked event that never fires.
function mediaWait(video, events, ready, begin, signal, timeout = 12000) {
  return new Promise((resolve, reject) => {
    let done = false, timer;
    const cleanup = () => {
      clearTimeout(timer);
      for (const event of events) video.removeEventListener(event, check);
      video.removeEventListener('error', fail);
      signal.removeEventListener('abort', abort);
    };
    const finish = error => {
      if (done) return;
      done = true; cleanup(); error ? reject(error) : resolve();
    };
    const check = () => { try { if (ready()) finish(); } catch (error) { finish(error); } };
    const fail = () => finish(new Error(`Video tidak dapat didekode${video.error?.code ? ` (kode ${video.error.code})` : ''}. Coba MP4 H.264 / WebM.`));
    const abort = () => finish(abortError());
    if (signal.aborted) { abort(); return; }
    for (const event of events) video.addEventListener(event, check);
    video.addEventListener('error', fail);
    signal.addEventListener('abort', abort, {once: true});
    timer = setTimeout(() => finish(new Error('Menunggu frame video melewati batas waktu.')), timeout);
    try { begin(); check(); } catch (error) { finish(error); }
  });
}
function seekFrame(video, time, duration, signal) {
  // Some decoders expose no frame at EXACT duration, and mobile browsers often
  // snap currentTime to the nearest frame boundary (>2ms). Wait for an actual
  // seeked event when seeking, then accept once readyState >= 2 and !seeking.
  const target = Math.min(time, Math.max(0, duration - Math.min(.001, duration / 2)));
  const alreadyThere = !video.seeking && video.readyState >= 2 && Math.abs(video.currentTime - target) <= .0005;
  if (alreadyThere) return Promise.resolve();
  let seekCompleted = false;
  return new Promise((resolve, reject) => {
    let done = false, timer;
    const cleanup = () => {
      clearTimeout(timer);
      video.removeEventListener('seeked', onSeeked);
      for (const ev of ['loadeddata', 'canplay', 'timeupdate']) video.removeEventListener(ev, check);
      video.removeEventListener('error', fail);
      signal.removeEventListener('abort', abort);
    };
    const finish = error => { if (done) return; done = true; cleanup(); error ? reject(error) : resolve(); };
    const check = () => {
      try {
        if (!video.seeking && video.readyState >= 2 && (seekCompleted || Math.abs(video.currentTime - target) <= .002)) finish();
      } catch (error) { finish(error); }
    };
    const onSeeked = () => { seekCompleted = true; check(); };
    const fail = () => finish(new Error(`Video tidak dapat didekode${video.error?.code ? ` (kode ${video.error.code})` : ''}. Coba MP4 H.264 / WebM.`));
    const abort = () => finish(abortError());
    if (signal.aborted) { abort(); return; }
    video.addEventListener('seeked', onSeeked);
    for (const ev of ['loadeddata', 'canplay', 'timeupdate']) video.addEventListener(ev, check);
    video.addEventListener('error', fail);
    signal.addEventListener('abort', abort, {once: true});
    timer = setTimeout(() => finish(new Error('Menunggu frame video melewati batas waktu.')), 12000);
    try { video.currentTime = target; check(); } catch (error) { finish(error); }
  });
}
function yieldTurn(signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(abortError()); return; }
    const abort = () => { clearTimeout(timer); signal.removeEventListener('abort', abort); reject(abortError()); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, 0);
    signal.addEventListener('abort', abort, {once: true});
  });
}
function updateSkeleton(model) {
  model.root.updateWorldMatrix(true, true);
  for (const mesh of model.skinned || []) mesh.skeleton.update();
}

// Only public mixer/action APIs are used. Player remains paused by beforePose;
// restoring this sample does not resume playback or force main's clip mode.
function snapshotModel(model) {
  const transforms = [];
  model.root.traverse(object => transforms.push({object, position: object.position.clone(), quaternion: object.quaternion.clone(),
    scale: object.scale.clone(), matrix: object.matrix.clone(), matrixAutoUpdate: object.matrixAutoUpdate,
    matrixWorldAutoUpdate: object.matrixWorldAutoUpdate, morph: object.morphTargetInfluences?.slice()}));
  const actions = [];
  for (const clip of model.clips || []) {
    const action = model.mixer?.existingAction(clip, model.root);
    if (!action) continue;
    actions.push({action, scheduled: action.isScheduled(), time: action.time, timeScale: action.timeScale,
      weight: action.weight, enabled: action.enabled, paused: action.paused, loop: action.loop, repetitions: action.repetitions,
      clampWhenFinished: action.clampWhenFinished, zeroSlopeAtStart: action.zeroSlopeAtStart, zeroSlopeAtEnd: action.zeroSlopeAtEnd});
  }
  return {transforms, actions, time: model.mixer?.time, timeScale: model.mixer?.timeScale};
}
function restoreModel(model, snapshot) {
  model.mixer?.stopAllAction();
  model.retargeter?.restoreRest(); // Also clears smoothing/hip calibration.
  if (model.mixer) {
    model.mixer.time = snapshot.time;
    model.mixer.timeScale = snapshot.timeScale;
    for (const saved of snapshot.actions) {
      const {action, scheduled, ...properties} = saved;
      if (scheduled) action.play();
      Object.assign(action, properties);
      action.setEffectiveWeight(saved.weight);
      action.setEffectiveTimeScale(saved.timeScale);
      action.paused = saved.paused;
    }
    model.mixer.update(0); // Re-establish the captured playback sample/bindings.
  }
  // Restore EVERY local transform after mixer sampling, including unmanaged
  // nodes and explicitly managed matrices. Never change the preview stage.
  for (const saved of snapshot.transforms) {
    const object = saved.object;
    object.position.copy(saved.position); object.quaternion.copy(saved.quaternion); object.scale.copy(saved.scale);
    object.matrixAutoUpdate = saved.matrixAutoUpdate; object.matrixWorldAutoUpdate = saved.matrixWorldAutoUpdate;
    object.matrix.copy(saved.matrix); object.matrixWorldNeedsUpdate = true;
    if (saved.morph && object.morphTargetInfluences) object.morphTargetInfluences.splice(0, saved.morph.length, ...saved.morph);
  }
  updateSkeleton(model);
}

/**
 * Integration contract: getModel -> {root,stage,meshes,skinned,clips,mixer,retargeter}.
 * beforePose pauses the player, stops its mixer, restores captured rest and puts
 * main in retarget mode. setLocked(false) does NOT put main back in clip mode.
 * addClip appends atomically and returns its new index; selectClip is called
 * only AFTER unlock. No model, geometry, texture or skeleton is ever disposed.
 */
export function createMocap({getModel, setLocked, addClip, removeClip, selectClip, invalidate, beforePose, afterPose, download, notice}) {
  for (const [name, callback] of Object.entries({getModel, setLocked, addClip, selectClip, invalidate, beforePose, afterPose, download, notice})) {
    if (typeof callback !== 'function') throw new TypeError(`createMocap requires ${name}()`);
  }
  const ui = Object.fromEntries(IDS.map(id => {
    const element = document.getElementById(id);
    if (!element) throw new Error(`Mocap panel is missing #${id}`);
    return [id, element];
  }));
  const inference = document.createElement('canvas');
  let inferenceContext = null, overlayContext = null;
  let source = null, operation = null, epoch = 0, locked = false, engine = null, engineModel = null, engineWork = null;
  let engineState = 'idle', clock = new TimestampClock(), lastError = null, lastBake = null, lastLive = null, selected = -1;
  let videoEventsOff = () => {};
  const mappingSelects = new Map();
  const status = text => { ui.status.textContent = text; };
  const feedback = error => {
    if (isAbort(error)) return;
    lastError = message(error);
    status(lastError); notice(lastError);
  };
  // Event handlers never leak rejected promises, including media.play failures.
  const run = handler => event => { Promise.resolve().then(() => handler(event)).catch(feedback); };
  const model = () => getModel();
  const problems = () => model()?.retargeter?.problems() || {missing: [], duplicates: [], ready: false};
  function plan() {
    if (!source) throw new Error('Pilih video lokal terlebih dahulu.');
    return samplingPlan(source.duration, Number(ui.trimStart.value), Number(ui.trimEnd.value), Number(ui.rngFps.value));
  }
  function isCurrent(op) {
    return operation === op && epoch === op.id && !op.controller.signal.aborted
      && (op.kind === 'load' || model() === op.model);
  }
  function check(op) { if (!isCurrent(op)) throw abortError(); }
  const selectedModelKey = () => Object.hasOwn(POSE_MODELS, ui.selModel.value) ? ui.selModel.value : 'full';
  function badge() {
    const labels = {idle: 'belum diinisialisasi', loading: 'memuat aset lokal…', ready: 'siap', error: 'gagal; coba lagi', stopped: 'dihentikan'};
    const tier = POSE_MODELS[engineModel || selectedModelKey()].label;
    ui.aiBadge.textContent = `AI Pose (${tier}): ${labels[engineState]} · CPU · aset situs ini`;
    ui.aiBadge.dataset.state = engineState;
  }
  function refresh() {
    const active = !!operation, ready = !!model()?.skinned?.length && problems().ready;
    let valid = false;
    try {
      const p = plan(); valid = true;
      ui.trimInfo.textContent = `${p.duration.toFixed(2)} s · ${p.count} sampel @ ${p.fps} fps · maksimum 30 s / ${LIMITS.samples} sampel.`;
    } catch (error) { ui.trimInfo.textContent = source ? message(error) : `Pilih interval maksimum 30 detik; bake ${LIMITS.minFps}–${LIMITS.maxFps} fps.`; }
    const isLive = operation?.kind === 'live';
    ui.vidDrop.disabled = ui.vidInput.disabled = active;
    ui.trimStart.disabled = ui.trimEnd.disabled = active || !source;
    for (const key of ['selModel', 'txtClipName', 'rngFps']) ui[key].disabled = active;
    for (const key of ['rngSmooth', 'chkMirror', 'chkHipDrop', 'chkHipLateral', 'chkFootFloor']) ui[key].disabled = active && !isLive;
    for (const select of mappingSelects.values()) select.disabled = active;
    for (const button of ui.clipList.querySelectorAll('button')) button.disabled = active;
    ui.btnLive.disabled = operation?.kind === 'live' ? false : active || !ready || !valid;
    ui.btnLive.textContent = operation?.kind === 'live' ? 'Hentikan live' : 'Live mocap';
    ui.btnLive.setAttribute('aria-pressed', String(operation?.kind === 'live'));
    ui.btnBake.disabled = active || !ready || !valid;
    ui.btnReset.disabled = active || !ready;
    ui.btnExport.disabled = active || !model()?.root;
    ui.btnCancelBake.hidden = !active;
    ui.btnCancelBake.textContent = operation?.kind === 'bake' ? 'Batalkan bake' : operation?.kind === 'export' ? 'Batalkan export'
      : operation?.kind === 'load' ? 'Batalkan pemuatan' : 'Hentikan live';
    const videoLocked = active && operation.kind !== 'live';
    ui.vidEl.controls = !videoLocked;
    ui.videoBox.setAttribute('aria-busy', String(videoLocked));
    ui.lblSmooth.textContent = Number(ui.rngSmooth.value).toFixed(2);
    ui.lblFps.textContent = `${ui.rngFps.value} fps`;
    badge();
  }
  function renderClips() {
    ui.clipList.replaceChildren();
    const rows = clipRows(model()?.clips || []);
    if (!rows.length) {
      const note = document.createElement('p'); note.className = 'small-note';
      note.textContent = 'Belum ada klip animasi. Model statis / rig tanpa animasi tetap valid.';
      ui.clipList.append(note);
    }
    for (const row of rows) {
      const wrapRow = document.createElement('div'); wrapRow.className = 'mocap-clip-row';
      const button = document.createElement('button'); button.type = 'button'; button.className = 'mocap-clip';
      button.dataset.clip = String(row.index); button.setAttribute('aria-pressed', String(row.index === selected));
      const name = document.createElement('strong'); name.className = 'mocap-clip-name'; name.textContent = row.name;
      const detail = document.createElement('span'); detail.className = 'mocap-clip-time'; detail.textContent = `${row.duration.toFixed(2)} s · ${row.tracks} track`;
      button.append(name, detail); wrapRow.append(button);
      if (typeof removeClip === 'function') {
        const del = document.createElement('button'); del.type = 'button'; del.className = 'mocap-clip-del';
        del.dataset.deleteClip = String(row.index); del.setAttribute('aria-label', `Hapus klip ${row.name}`);
        del.title = 'Hapus klip'; del.textContent = '×';
        wrapRow.append(del);
      }
      ui.clipList.append(wrapRow);
    }
  }
  function renderMapping() {
    mappingSelects.clear(); ui.boneMapUI.replaceChildren();
    const retargeter = model()?.retargeter;
    if (!retargeter) { ui.mappingInfo.textContent = 'Muat GLB berkulit (skinned) untuk melihat mapping.'; return; }
    const options = boneOptions(retargeter.bones);
    for (const role of retargeter.roles) {
      const row = document.createElement('label'); row.className = 'mocap-map-row';
      const label = document.createElement('span'); label.textContent = role.label;
      const select = document.createElement('select'); select.setAttribute('aria-label', `Mapping ${role.label}`);
      select.dataset.role = role.key;
      const empty = document.createElement('option'); empty.value = ''; empty.textContent = '— belum dipetakan —'; select.append(empty);
      for (const bone of options) {
        const option = document.createElement('option'); option.value = bone.name; option.textContent = bone.label; option.disabled = bone.disabled;
        select.append(option);
      }
      select.value = retargeter.mapping[role.key] || '';
      row.append(label, select); ui.boneMapUI.append(row); mappingSelects.set(role.key, select);
    }
    mappingInfo();
  }
  function mappingInfo() {
    const retargeter = model()?.retargeter;
    if (!retargeter) return;
    const p = retargeter.problems(), details = [];
    if (p.missing.length) details.push(`Belum dipetakan: ${p.missing.join(', ')}`);
    if (p.duplicates.length) details.push(`Nama / peran duplikat: ${p.duplicates.join(', ')}`);
    if (!p.ready && !details.length) details.push('Rest/basis rig tidak valid, ada tulang tanpa nama, atau rig bukan humanoid yang didukung.');
    ui.mappingInfo.textContent = p.ready ? `${retargeter.bones.length} tulang aktual · 16 peran siap. Track lokal untuk semua tulang; tanpa rig jari / IK / foot lock.` : details.join('. ');
  }
  function clearOverlay() { overlayContext?.clearRect(0, 0, ui.vidCanvas.width, ui.vidCanvas.height); }
  function configureCanvas(metadata) {
    const size = canvasSize(metadata.width, metadata.height);
    inference.width = ui.vidCanvas.width = size.width; inference.height = ui.vidCanvas.height = size.height;
    inferenceContext = inference.getContext('2d', {willReadFrequently: true});
    overlayContext = ui.vidCanvas.getContext('2d');
    if (!inferenceContext || !overlayContext) throw new Error('Kanvas 2D tidak tersedia untuk deteksi pose.');
    ui.videoBox.style.aspectRatio = `${metadata.width} / ${metadata.height}`;
  }
  function overlay(points) {
    clearOverlay();
    if (!Array.isArray(points)) return;
    const ctx = overlayContext, w = ui.vidCanvas.width, h = ui.vidCanvas.height;
    const visible = p => p && Number.isFinite(p.x) && Number.isFinite(p.y) && Math.abs(p.x) < 4 && Math.abs(p.y) < 4
      && (p.visibility === undefined || p.visibility >= .5) && (p.presence === undefined || p.presence >= .5);
    ctx.strokeStyle = '#69e9ce'; ctx.fillStyle = '#ffb178'; ctx.lineWidth = 2;
    ctx.beginPath();
    for (const [a, b] of CONNECTIONS) if (visible(points[a]) && visible(points[b])) {
      ctx.moveTo(points[a].x * w, points[a].y * h); ctx.lineTo(points[b].x * w, points[b].y * h);
    }
    ctx.stroke();
    for (const p of points) if (visible(p)) { ctx.beginPath(); ctx.arc(p.x * w, p.y * h, 2.5, 0, Math.PI * 2); ctx.fill(); }
  }
  function progress(done, total, detected) {
    const percent = Math.min(100, Math.max(0, done / total * 100));
    ui.progWrap.hidden = false; ui.progBar.style.width = `${percent}%`;
    ui.progBar.parentElement.setAttribute('aria-valuenow', String(Math.round(percent)));
    ui.progText.textContent = `${done}/${total} frame · ${detected} berhasil (${done ? Math.round(detected / done * 100) : 0}%)`;
  }
  function closeEngine() {
    const previous = engine; engine = null; engineModel = null;
    if (previous) { try { previous.close(); } catch (_) { /* Closing never disposes the user's model. */ } }
    if (engineState !== 'error' && (previous || engineWork || engineState !== 'idle')) engineState = engineWork ? 'loading' : 'stopped';
    badge();
  }
  function begin(kind) {
    if (operation) throw new Error('Tunggu pemrosesan aktif atau batalkan dahulu.');
    const m = model();
    const op = {id: ++epoch, kind, model: m, controller: new AbortController(), raf: null,
      snapshot: kind !== 'load' && m ? snapshotModel(m) : null, source, video: ui.vidEl,
      videoTime: ui.vidEl.currentTime, phase: 'starting', resetLive: false};
    operation = op; lastError = null; locked = true; notice('');
    try {
      setLocked(true); ui.vidEl.pause();
      if (kind !== 'load') { op.previousMode = beforePose(); m.mixer?.stopAllAction(); m.retargeter?.restoreRest(); updateSkeleton(m); invalidate(); }
      if (kind !== 'bake') ui.progWrap.hidden = true;
      refresh(); return op;
    } catch (error) { finish(op); throw error; }
  }
  function finish(op, {restore = op.kind !== 'live'} = {}) {
    if (operation !== op) return;
    ++epoch; op.controller.abort();
    if (op.raf !== null) cancelAnimationFrame(op.raf);
    if (op.videoFrame !== undefined) op.video.cancelVideoFrameCallback?.(op.videoFrame);
    ui.vidEl.pause();
    try {
      if (restore && op.snapshot && model() === op.model) { restoreModel(op.model, op.snapshot); afterPose(op.previousMode || 'rest'); }
    } catch (error) { feedback(new Error(`Pose belum dapat dipulihkan: ${message(error)}`)); }
    // Restore the source playhead, but NEVER auto-resume its video/player.
    if (op.kind === 'bake' && source === op.source && Number.isFinite(op.videoTime)) {
      try { ui.vidEl.currentTime = op.videoTime; } catch (_) { /* Source remains usable at its last decoded frame. */ }
    }
    clearOverlay(); operation = null; locked = false;
    try { setLocked(false); } finally { refresh(); invalidate(); }
  }
  function stop() {
    const op = operation;
    if (op) {
      if (op.kind === 'bake' && lastBake) lastBake = {...lastBake, state: 'cancelled'};
      finish(op); status('Pemrosesan dihentikan. Klip lama tetap utuh; video lokal masih dapat digunakan.');
    } else { ++epoch; ui.vidEl.pause(); clearOverlay(); }
    closeEngine();
  }
  function hostedAsset(relative) {
    const url = new URL(relative, document.baseURI);
    if (!/^https?:$/.test(url.protocol) || url.origin !== window.location.origin) {
      throw new Error('Jalankan lewat server HTTP(S) same-origin; aset AI lokal tidak didukung dari file:// atau CDN.');
    }
    return url.href;
  }
  async function ensureEngine(op) {
    const wanted = selectedModelKey();
    if (engine && engineModel !== wanted) closeEngine();
    if (engineWork) await abortable(engineWork.then(() => {}, () => {}), op.controller.signal);
    check(op);
    if (engine && engineModel === wanted) return engine;
    engineState = 'loading'; badge();
    const spec = POSE_MODELS[wanted];
    const work = (async () => {
      let candidate;
      try {
        // Runtime URL is intentional: esbuild must NOT inline/resolve this import.
        const bundleURL = hostedAsset(new URL('vendor/mediapipe/vision_bundle.mjs', document.baseURI).href);
        const vision = await import(/* @vite-ignore */ bundleURL);
        check(op);
        const wasmURL = hostedAsset(new URL('vendor/mediapipe/wasm', document.baseURI).href);
        const files = await vision.FilesetResolver.forVisionTasks(wasmURL);
        check(op);
        for (const key of ['wasmLoaderPath', 'wasmBinaryPath']) if (files[key]) hostedAsset(files[key]);
        candidate = await vision.PoseLandmarker.createFromOptions(files, {
          baseOptions: {modelAssetPath: hostedAsset(new URL(spec.asset, document.baseURI).href), delegate: 'CPU'},
          runningMode: 'VIDEO', numPoses: 1, minPoseDetectionConfidence: .45, minPosePresenceConfidence: .45,
          minTrackingConfidence: .45, outputSegmentationMasks: false
        });
        check(op);
        engine = candidate; engineModel = wanted; candidate = null; clock = new TimestampClock(); engineState = 'ready'; badge();
        return engine;
      } catch (error) {
        if (!isAbort(error)) engineState = 'error';
        throw isAbort(error) ? error : new Error(`AI Pose lokal gagal: ${message(error)}. Pastikan bundle, WASM dan ${spec.asset} disajikan server ini; tidak ada fallback CDN.`);
      } finally { if (candidate) { try { candidate.close(); } catch (_) {} } }
    })();
    engineWork = work;
    work.then(() => { if (engineWork === work) { engineWork = null; badge(); } }, () => {
      if (engineWork === work) { engineWork = null; if (!engine && engineState === 'loading') engineState = 'stopped'; badge(); }
    });
    return abortable(work, op.controller.signal);
  }
  function settings() {
    const smoothing = Number(ui.rngSmooth.value);
    return {smoothing: Number.isFinite(smoothing) ? THREE.MathUtils.clamp(smoothing, 0, .9) : .45,
      mirror: ui.chkMirror.checked, hipDrop: ui.chkHipDrop.checked,
      hipLateral: ui.chkHipLateral.checked, footFloor: ui.chkFootFloor.checked,
      adaptiveSmoothing: true, minConfidence: .4, clampWrist: true};
  }
  function detect(op, mediaTime, dt, options) {
    check(op);
    if (!engine || !inferenceContext || ui.vidEl.readyState < 2 || ui.vidEl.seeking) throw new Error('Frame video belum siap untuk AI Pose.');
    inferenceContext.drawImage(ui.vidEl, 0, 0, inference.width, inference.height);
    const result = engine.detectForVideo(inference, clock.next(mediaTime));
    try {
      const world = result.worldLandmarks?.[0], image = result.landmarks?.[0];
      overlay(image);
      const confident = (p, min = .4) => p && [p.x, p.y, p.z].every(Number.isFinite)
        && (p.visibility === undefined || p.visibility >= min) && (p.presence === undefined || p.presence >= min);
      const torso = [11, 12, 23, 24], body = [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];
      if (!torso.every(i => confident(world?.[i], .45)) || body.filter(i => confident(world?.[i], .4)).length < 6) return false;
      const applied = op.model.retargeter.apply(world, image, {...options, dt: clampDt(dt)});
      if (applied.applied && op.model.physics?.active && op.model.physics.enabled) {
        op.model.physics.step(clampDt(dt), true);
      }
      updateSkeleton(op.model);
      return applied.applied === true;
    } finally { for (const mask of result.segmentationMasks || []) mask.close(); }
  }
  function requireRig() {
    const m = model();
    if (!m?.root || !m.skinned?.length || !m.retargeter || !m.retargeter.problems().ready) throw new Error('Mapping rig belum siap. Periksa semua peran tulang dan rest pose.');
    return m;
  }
  async function startLive() {
    if (operation?.kind === 'live') { stop(); return; }
    requireRig(); const interval = plan(); const options = settings();
    const op = begin('live');
    try {
      status('Menginisialisasi AI Pose lokal untuk live…');
      await ensureEngine(op); check(op);
      if (ui.vidEl.currentTime < interval.start || ui.vidEl.currentTime >= interval.end || ui.vidEl.ended) {
        await seekFrame(ui.vidEl, interval.start, source.duration, op.controller.signal); check(op);
      }
      op.phase = 'running'; op.lastWall = -Infinity; op.lastMedia = null;
      op.decodedTime = null;
      // Prefer actual decoded frame timestamps where available. The RAF clock
      // throttles CPU work, while this observer prevents inferring the same
      // source frame repeatedly when currentTime advances between decode frames.
      if (typeof op.video.requestVideoFrameCallback === 'function') {
        const observed = (_now, metadata) => {
          if (!isCurrent(op)) return;
          op.decodedTime = metadata.mediaTime;
          op.videoFrame = op.video.requestVideoFrameCallback(observed);
        };
        op.videoFrame = op.video.requestVideoFrameCallback(observed);
      }
      lastLive = {frames: 0, detected: 0, maxFps: LIMITS.liveFps};
      status(`Live aktif ≤${LIMITS.liveFps} fps. Smoothing & opsi bisa diubah langsung saat live.`); refresh();
      // Muted local video only. No getUserMedia, camera permissions or uploads.
      try { await abortable(ui.vidEl.play(), op.controller.signal); }
      catch (error) { if (isAbort(error)) throw error; status('Live siap. Tekan putar pada video untuk mulai; autoplay browser ditolak.'); }
      check(op);
      const tick = now => {
        if (!isCurrent(op)) return;
        try {
          if (now - op.lastWall >= 1000 / LIMITS.liveFps) {
            op.lastWall = now;
            const playhead = ui.vidEl.currentTime;
            if (!Number.isFinite(playhead)) throw new Error('Timestamp video tidak valid.');
            if (ui.vidEl.ended || playhead >= interval.end || playhead < interval.start - .002) {
              finish(op); status('Live selesai pada batas trim. Pose terakhir ditahan; klip sumber tidak diubah.'); return;
            }
            const time = op.videoFrame === undefined ? playhead : op.decodedTime;
            if (!ui.vidEl.seeking && ui.vidEl.readyState >= 2 && Number.isFinite(time)
              && (op.lastMedia === null || Math.abs(time - op.lastMedia) > .000001)) {
              const reset = op.resetLive || (op.lastMedia !== null && (time < op.lastMedia || time - op.lastMedia > .5));
              if (reset) { op.model.retargeter.reset(); clock.resetMedia(); op.resetLive = false; }
              const dt = reset || op.lastMedia === null ? 1 / LIMITS.liveFps : time - op.lastMedia;
              const applied = detect(op, time, dt, settings()); op.lastMedia = time;
              lastLive.frames++; if (applied) lastLive.detected++;
              lastLive.timestamp = clock.last; invalidate();
            }
          }
          op.raf = requestAnimationFrame(tick);
        } catch (error) { finish(op); closeEngine(); feedback(error); }
      };
      op.raf = requestAnimationFrame(tick);
    } catch (error) {
      if (operation === op) { finish(op); if (!isAbort(error)) { closeEngine(); feedback(error); } }
    }
  }
  async function bake() {
    requireRig(); const samples = plan(), options = settings();
    const op = begin('bake');
    const clipName = uniqueClipName(ui.txtClipName.value, op.model.clips);
    lastBake = {state: 'running', samples: samples.count, done: 0, detected: 0, fps: samples.fps, duration: samples.duration};
    try {
      progress(0, samples.count, 0); status('Menginisialisasi AI Pose lokal untuk bake…');
      await ensureEngine(op); check(op);
      const retargeter = op.model.retargeter;
      retargeter.restoreRest(); clock.resetMedia();
      const rest = retargeter.capture(), frames = [];
      const bones = retargeter.bones.map(bone => {
        // UUIDs bind exactly even with dots/brackets/colons in original names or
        // a mesh/group sharing a bone name. Do not sanitize/rename source bones.
        const binding = `${bone.uuid}.quaternion`;
        const parsed = THREE.PropertyBinding.parseTrackName(binding);
        if (THREE.PropertyBinding.findNode(op.model.root, parsed.nodeName) !== bone) throw new Error('Binding UUID tulang tidak dapat ditemukan di root model.');
        return {name: bone.name, binding: bone.uuid};
      });
      let detected = 0;
      for (let index = 0; index < samples.count; index++) {
        check(op);
        await seekFrame(ui.vidEl, samples.mediaTimes[index], source.duration, op.controller.signal); check(op);
        const dt = index ? samples.times[index] - samples.times[index - 1] : 1 / samples.fps;
        const success = detect(op, samples.mediaTimes[index], dt, options);
        frames.push(success ? retargeter.capture() : null);
        if (success) detected++;
        lastBake = {...lastBake, done: index + 1, detected};
        progress(index + 1, samples.count, detected);
        if (index % 4 === 0 || index + 1 === samples.count) invalidate();
        await yieldTurn(op.controller.signal);
      }
      check(op);
      const data = buildClipData({times: samples.times, frames, rest, bones, hip: retargeter.mapping.hips, interpolateGaps: true});
      const tracks = data.tracks.map(track => track.type === 'quaternion'
        ? new THREE.QuaternionKeyframeTrack(track.name, track.times, track.values)
        : new THREE.VectorKeyframeTrack(track.name, track.times, track.values));
      const clip = new THREE.AnimationClip(clipName, data.duration, tracks);
      if (!clip.validate() || tracks.some(track => ![...track.times, ...track.values].every(Number.isFinite))) throw new Error('Track bake tidak valid; klip tidak ditambahkan.');
      check(op);
      // This is the ONLY commit point. No previous clip/track array is mutated.
      const returnedIndex = addClip(clip);
      const index = Number.isInteger(returnedIndex) ? returnedIndex : op.model.clips.indexOf(clip);
      lastBake = {...lastBake, state: 'complete', coverage: data.ratio, clip: clip.name, tracks: tracks.length};
      finish(op);
      renderClips(); refresh();
      if (index >= 0 && model() === op.model) { selectClip(index, false); selected = index; renderClips(); refresh(); }
      status(`Bake ditambahkan: ${clip.name} · ${data.detected}/${data.total} frame (${Math.round(data.ratio * 100)}%). Klip lama tetap utuh; tanpa IK / foot lock / animasi jari.`);
    } catch (error) {
      if (operation === op) {
        lastBake = {...lastBake, state: isAbort(error) ? 'cancelled' : 'failed'};
        finish(op); if (!isAbort(error)) feedback(error);
      } else if (!isAbort(error) && lastBake?.state === 'complete' && model() === op.model) {
        feedback(new Error(`Klip telah ditambahkan, tetapi pemilihan klip gagal: ${message(error)}`));
      }
    }
  }
  async function exportGLB() {
    if (!model()?.root) throw new Error('Muat model sebelum export.');
    const op = begin('export');
    try {
      status('Menyiapkan GLB pada rest pose; semua klip lama + baru disertakan…');
      // Root only: stage is a preview normalizer, NOT part of the asset.
      const binary = await abortable(new GLTFExporter().parseAsync(op.model.root,
        {binary: true, animations: op.model.clips, onlyVisible: true}), op.controller.signal);
      check(op);
      if (!(binary instanceof ArrayBuffer) || binary.byteLength < 20) throw new Error('Exporter tidak menghasilkan GLB biner.');
      const blob = new Blob([binary], {type: 'model/gltf-binary'});
      finish(op); // Restore pose/mixer sample/skeleton even if download throws.
      const clipSlug = (op.model.clips[selected]?.name || op.model.clips.at(-1)?.name || 'Motion-Lab')
        .replace(/[^a-z0-9_-]+/gi, '-').replace(/^-|-$/g, '').slice(0, 60) || 'Motion-Lab';
      download(blob, `Konad-${clipSlug}.glb`);
      status(`GLB siap: ${op.model.clips.length} klip (Konad-${clipSlug}.glb). Stage pratinjau tidak diekspor; pose pratinjau dipulihkan.`);
    } catch (error) { if (operation === op) finish(op); if (!isAbort(error)) feedback(error); }
  }
  function attachVideoEvents(video) {
    const seeking = () => {
      clearOverlay();
      if (operation?.kind === 'live') { operation.resetLive = true; operation.decodedTime = null; }
    };
    const failed = () => {
      if (source && video === ui.vidEl && !operation) feedback(new Error('Video lokal gagal didekode. Pilih codec yang didukung browser.'));
    };
    video.addEventListener('seeking', seeking); video.addEventListener('error', failed);
    return () => { video.removeEventListener('seeking', seeking); video.removeEventListener('error', failed); };
  }
  function releaseVideo(video, url) {
    try { video.pause(); video.removeAttribute('src'); video.load(); } catch (_) {}
    if (url) URL.revokeObjectURL(url);
  }
  async function loadVideo(file) {
    if (operation || !file) return;
    const identity = validateVideoFile(file); // Reject BEFORE touching the old source.
    if (typeof File !== 'undefined' && !(file instanceof File)) throw new TypeError('Sumber harus File lokal dari pemilih / drop.');
    const op = begin('load');
    const candidate = document.createElement('video'); let url;
    try {
      candidate.id = 'vidEl'; candidate.controls = true; candidate.muted = true; candidate.playsInline = true; candidate.preload = 'auto';
      candidate.setAttribute('aria-label', 'Pratinjau video sumber lokal');
      url = URL.createObjectURL(file);
      status('Memvalidasi metadata dan frame video lokal…');
      // Decode into a detached candidate, keeping the previous video and its URL
      // completely intact on rejection. Swap only AFTER successful validation.
      await mediaWait(candidate, ['loadedmetadata', 'loadeddata', 'canplay'], () => candidate.readyState >= 2,
        () => { candidate.src = url; candidate.load(); }, op.controller.signal, 15000);
      check(op);
      const metadata = validateMetadata(candidate.duration, candidate.videoWidth, candidate.videoHeight);
      configureCanvas(metadata);
      const previous = source, previousVideo = ui.vidEl;
      videoEventsOff(); previousVideo.replaceWith(candidate); ui.vidEl = candidate;
      source = {...identity, ...metadata, url}; url = null;
      videoEventsOff = attachVideoEvents(candidate);
      releaseVideo(previousVideo, previous?.url);
      ui.videoBox.hidden = false;
      ui.videoInfo.textContent = `${source.name} · ${(source.size / 1024 / 1024).toFixed(1)} MiB · ${source.duration.toFixed(2)} s · ${source.width}×${source.height} · lokal, tanpa upload`;
      ui.trimStart.max = ui.trimEnd.max = String(source.duration);
      ui.trimStart.value = '0'; ui.trimEnd.value = String(Math.min(source.duration, LIMITS.trimSeconds));
      finish(op); refresh();
      status('Video lokal siap. AI hanya diinisialisasi saat Live / Bake; tidak ada kamera atau upload.');
    } catch (error) {
      if (operation === op) { finish(op); if (!isAbort(error)) feedback(new Error(`${message(error)} Video sebelumnya tetap tersedia.`)); }
    } finally { if (url) releaseVideo(candidate, url); }
  }
  function modelChanged() {
    stop(); selected = -1; renderMapping(); renderClips(); refresh();
    status(model()?.root ? problems().ready ? 'Rig siap. Pilih video / trim lalu Live atau Bake. Tanpa rig jari, IK atau foot lock.'
      : 'Model dimuat. Lengkapi mapping humanoid untuk mocap; klip lama dan export tetap tersedia.' : 'Muat rig dan video untuk mulai. AI hanya diinisialisasi saat Live / Bake.');
  }
  function inspect() {
    let trim = null, trimError = null;
    try { const {start, end, fps, count, duration} = plan(); trim = {start, end, fps, samples: count, duration}; } catch (error) { trimError = message(error); }
    const p = problems();
    return {mode: operation?.kind || 'idle', locked, ready: !!model()?.skinned?.length && p.ready, live: operation?.kind === 'live',
      baking: operation?.kind === 'bake', epoch, engine: {state: engineState, delegate: 'CPU', timestamp: clock.last},
      video: source ? {name: source.name, size: source.size, duration: source.duration, width: source.width, height: source.height} : null,
      trim, trimError, mapping: {ready: p.ready, missing: p.missing.slice(), duplicates: p.duplicates.slice(), roles: {...model()?.retargeter?.mapping}},
      clips: clipRows(model()?.clips || []), lastBake: lastBake ? {...lastBake} : null, lastLive: lastLive ? {...lastLive} : null,
      canvas: {width: inference.width, height: inference.height}, limits: {...LIMITS}, error: lastError};
  }

  ui.vidDrop.addEventListener('click', run(() => { if (!operation) ui.vidInput.click(); }));
  ui.vidInput.addEventListener('change', run(() => {
    const files = Array.from(ui.vidInput.files || []); ui.vidInput.value = '';
    if (files.length > 1) throw new Error('Pilih satu video per percobaan.');
    return loadVideo(files[0]);
  }));
  for (const eventName of ['dragenter', 'dragover']) ui.vidDrop.addEventListener(eventName, event => {
    event.preventDefault(); event.stopPropagation(); if (!operation) ui.vidDrop.classList.add('drag');
  });
  ui.vidDrop.addEventListener('dragleave', () => ui.vidDrop.classList.remove('drag'));
  ui.vidDrop.addEventListener('drop', run(event => {
    // Run the propagation guard synchronously below as well: main has a GLB drop handler.
    ui.vidDrop.classList.remove('drag');
    if (operation) return;
    const files = Array.from(event.dataTransfer?.files || []);
    if (files.length !== 1) throw new Error('Drop tepat satu file video lokal.');
    return loadVideo(files[0]);
  }));
  ui.vidDrop.addEventListener('drop', event => { event.preventDefault(); event.stopPropagation(); });
  ui.btnLive.addEventListener('click', run(startLive));
  ui.btnBake.addEventListener('click', run(bake));
  ui.btnCancelBake.addEventListener('click', run(stop));
  ui.btnReset.addEventListener('click', run(() => {
    if (operation) return;
    const m = requireRig(); beforePose('rest'); m.retargeter.reset(); updateSkeleton(m); clearOverlay(); invalidate();
    status('Rest pose dipulihkan. Klip animasi tidak berubah.');
  }));
  ui.btnExport.addEventListener('click', run(exportGLB));
  ui.clipList.addEventListener('click', run(event => {
    if (operation) return;
    const delBtn = event.target.closest('button[data-delete-clip]');
    if (delBtn && typeof removeClip === 'function') {
      const index = Number(delBtn.dataset.deleteClip);
      if (!Number.isInteger(index) || !model()?.clips[index]) return;
      const removedName = model().clips[index].name;
      removeClip(index);
      selected = selected === index ? -1 : selected > index ? selected - 1 : selected;
      renderClips(); refresh();
      status(`Klip "${removedName}" dihapus dari sesi ini.`);
      return;
    }
    const button = event.target.closest('button[data-clip]');
    if (!button) return;
    const index = Number(button.dataset.clip);
    if (!Number.isInteger(index) || !model()?.clips[index]) return;
    selectClip(index, true); selected = index; renderClips(); refresh();
  }));
  ui.boneMapUI.addEventListener('change', run(event => {
    if (operation || !event.target.dataset.role) return;
    const m = model(); if (!m?.retargeter) return;
    beforePose('rest');
    if (!m.retargeter.setMapping(event.target.dataset.role, event.target.value)) throw new Error('Pilihan tulang tidak valid / ambigu.');
    mappingInfo(); refresh(); updateSkeleton(m); invalidate();
  }));
  for (const id of ['trimStart', 'trimEnd', 'rngFps', 'rngSmooth', 'selModel']) ui[id].addEventListener('input', run(refresh));
  ui.selModel.addEventListener('change', run(() => { if (!operation) { closeEngine(); refresh(); } }));
  document.addEventListener('visibilitychange', run(() => { if (document.hidden) stop(); }));
  window.addEventListener('pagehide', run(() => {
    stop(); videoEventsOff(); releaseVideo(ui.vidEl, source?.url); source = null;
    ui.videoBox.hidden = true; ui.videoInfo.textContent = 'Belum ada video lokal.'; refresh();
  }));
  videoEventsOff = attachVideoEvents(ui.vidEl);
  // Browser canvas defaults are 300×150, already within the inference cap.
  renderMapping(); renderClips(); refresh();
  return {modelChanged, stop, inspect};
}
