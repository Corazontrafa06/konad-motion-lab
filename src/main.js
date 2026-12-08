import * as THREE from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import playerCore from './player.cjs';
import glbGuard from './glb-guard.cjs';
import {PoseRetargeter} from './retarget.js';
import {createMocap} from './mocap.js';
import {SecondarySpringSolver} from './spring-physics.js';
import {FighterController} from './fighter-controller.js';

const {Player, orderedClips} = playerCore;
const {validateGLB} = glbGuard;
const $ = id => document.getElementById(id);
const wrap = $('canvas-wrap');
const descriptions = {
  CombatIdle: 'Kuda-kuda & napas siaga (loop)',
  WalkForward: 'Langkah maju gaya fighter (loop)',
  JabCross: 'Kombo jab + cross (1-2 tinju)',
  RoundhouseKick: 'Tendangan memutar tinggi',
  Jump: 'Lompat tuck udara (CMU 135)',
  BlockGuard: 'Tangkis rendah (CMU 135)',
  Roll: 'Guling hindar / dodge (CC0)',
  HookUppercut: 'Kombo hook + uppercut',
  Jab: 'Pukulan depan', Cross: 'Pukulan silang', Hook: 'Pukulan kait', FrontKick: 'Tendangan depan'
};
const ARENA_STATE_LABELS = {
  idle: 'SIAGA', walk: 'LARI', punch: 'PUKUL 1-2', kick: 'TENDANG', jump: 'LOMPAT', block: 'TANGKIS', roll: 'GULING'
};
const heldKeys = new Set();
const touchMove = {left: false, right: false, up: false, down: false};
const formatInt = value => new Intl.NumberFormat('id-ID').format(value);
const state = {ready: false, busy: false, locked: false, poseMode: 'rest', fatal: false, error: null, source: 'default', model: null, player: null, dirty: true, rendered: 0, preset: 'threeq', downloads: 0, physicsEnabled: true, expression: 'none'};
const MODULAR_SLOT_META = [
  {key: 'SF4_Cap', label: "Topi 'R' (auto-tuck rambut)"},
  {key: 'SF4_Hair', label: 'Rambut Wolf-Cut'},
  {key: 'SF4_Scarf', label: 'Syal Rajut Merah'},
  {key: 'SF4_Hoodie', label: 'Jaket Hoodie Navy'},
  {key: 'SF4_Pants_Cargo', label: 'Celana Cargo + Strap'},
  {key: 'SF4_Gloves', label: 'Sarung Tangan MMA'},
  {key: 'SF4_Boots', label: 'Sepatu Boots Tempur'},
];
const EXPR_MORPHS = ['Expr_FocusBrow', 'Expr_GritTeeth', 'Expr_BattleShout', 'Expr_Angry', 'Expr_Smile', 'Expr_Blink'];
let mocap;
let renderer, scene, camera, controls, ground, grid, contact, activeAction, activeIndex = -1;
let lastTick = 0, lastDraw = 0;
const presets = {threeq: [4.2, .8, -4], front: [5, .45, 0], side: [0, .45, -5], back: [-5, .45, 0]};
const presetsZ = {threeq: [2.8, .9, 4.2], front: [0, .5, 5], side: [5, .5, 0], back: [0, .5, -5]};
const playableIds = ['play', 'restart', 'prev-frame', 'next-frame', 'speed', 'timeline', 'sequence', 'loop', 'clip-select'];
const limitBytes = 50 * 1024 * 1024;
let resizeObserver;

function notice(message) {
  $('notice').textContent = message;
  $('notice').hidden = !message;
}
function setBusy(busy) {
  state.busy = busy;
  $('open-file').disabled = busy || state.locked || state.fatal;
  $('file-input').disabled = busy || state.locked || state.fatal;
  $('load-default').disabled = busy || state.locked || state.fatal;
  $('load-modular').disabled = busy || state.locked || state.fatal;
  $('load-demo').disabled = busy || state.locked || state.fatal;
  $('play-mode-btn').disabled = busy || state.locked || state.fatal;
  $('loading').hidden = !busy;
  updateUI();
}
function fail(error) {
  state.fatal = true;
  state.error = error instanceof Error ? error.message : String(error);
  if (state.player) state.player.playing = false;
  mocap?.stop();
  $('loading').hidden = true;
  $('fatal').hidden = false;
  $('fatal-text').textContent = state.error;
  $('asset-status').textContent = 'Tidak tersedia';
  $('open-file').disabled = $('load-default').disabled = true;
  updateUI();
}
function updateUI() {
  const p = state.player, enabled = !!p && !state.busy && !state.locked && !state.fatal;
  for (const id of ['open-file', 'file-input', 'load-default', 'load-modular', 'load-demo', 'play-mode-btn']) $(id).disabled = state.busy || state.locked || state.fatal;
  const inArena = state.poseMode === 'arena';
  $('play-mode-btn').textContent = inArena ? '✕ Keluar Arena' : '🎮 Mainkan Konad';
  $('arena-hud').hidden = !inArena;
  $('stage-hint').hidden = inArena;
  if (inArena && state.model?.fighter) {
    const snap = state.model.fighter.snapshot();
    $('arena-state-badge').textContent = `${ARENA_STATE_LABELS[snap.state] || snap.state.toUpperCase()}${snap.comboCount ? ` · ${snap.comboCount} AKSI` : ''}`;
  }
  for (const id of playableIds) $(id).disabled = !enabled;
  $('wireframe').disabled = !state.model || state.fatal || state.busy;
  $('skeleton').disabled = !state.model?.skinned.length || state.fatal || state.busy;
  $('screenshot').disabled = !state.ready || state.fatal || state.busy;
  $('grid').disabled = state.fatal;
  $('fit-camera').disabled = !state.ready || state.fatal;
  for (const button of document.querySelectorAll('[data-camera]')) button.disabled = !state.ready || state.fatal;
  $('render-state').textContent = state.fatal ? 'Tidak tersedia' : state.busy ? 'Memuat' : state.locked ? 'Mocap / export' : state.poseMode === 'arena' ? 'Mode Arena' : p?.playing ? 'Berjalan' : state.poseMode === 'retarget' ? 'Pose video' : p ? 'Dijeda' : 'Statis';
  $('play-symbol').textContent = p?.playing ? 'Ⅱ' : '▶';
  $('play-label').textContent = p?.playing ? 'Jeda' : 'Putar';
  $('play').setAttribute('aria-label', p?.playing ? 'Jeda animasi' : 'Putar animasi');
  $('play').setAttribute('aria-pressed', String(!!p?.playing));
  if (p) {
    const clip = state.model.clips[p.index];
    $('timeline').max = String(clip.duration);
    $('timeline').value = String(p.time);
    $('timeline').setAttribute('aria-valuetext', `${p.time.toFixed(2)} dari ${clip.duration.toFixed(2)} detik`);
    $('time-readout').value = `${p.time.toFixed(2)} / ${clip.duration.toFixed(2)} s`;
    $('active-clip').textContent = state.poseMode === 'retarget' ? 'Pose video · pilih klip untuk kembali' : `${clip.name}${p.sequence ? ` · urutan ${p.index + 1}/${state.model.clips.length}` : ''}`;
    $('clip-select').value = String(p.index);
    $('speed').value = String(p.speed);
    $('loop').checked = p.loop;
    $('sequence').checked = p.sequence;
    for (const button of $('clip-grid').querySelectorAll('button')) {
      const selected = state.poseMode === 'clip' && Number(button.dataset.clip) === p.index;
      button.classList.toggle('selected', selected);
      button.disabled = !enabled;
      button.setAttribute('aria-pressed', String(selected));
    }
  } else {
    $('time-readout').value = '0.00 / 0.00 s';
    $('timeline').value = '0';
    $('active-clip').textContent = state.model ? 'Model statis · tanpa animasi' : 'Menyiapkan animasi';
  }
}
function changed() { state.dirty = true; updateUI(); }
function beforePose(mode = 'retarget') {
  if (!state.model) return 'rest';
  const previousMode = state.poseMode;
  if (state.poseMode === 'arena') exitArena();
  if (state.player) state.player.playing = false;
  state.model.mixer.stopAllAction();
  state.model.retargeter.restoreRest();
  activeAction = null; activeIndex = -1;
  state.poseMode = mode === 'rest' ? 'rest' : 'retarget';
  changed();
  return previousMode;
}
function preparePlayback() {
  if (!state.player || state.busy || state.locked || state.fatal) return false;
  if (state.poseMode === 'arena') exitArena();
  if (state.poseMode !== 'clip') {
    state.model.mixer.stopAllAction();
    state.model.retargeter.restoreRest();
    activeAction = null; activeIndex = -1;
  }
  state.poseMode = 'clip';
  return true;
}
function addClip(clip) {
  const model = state.model;
  if (!model || !(clip instanceof THREE.AnimationClip) || !clip.tracks.length || !(clip.duration > 0) || model.clips.length >= 128) throw new Error('Klip tidak valid atau batas 128 klip tercapai.');
  const previous = state.player;
  model.clips.push(clip);
  state.player = new Player(model.clips.map(c => ({name: c.name, duration: c.duration})));
  if (previous) { state.player.speed = previous.speed; state.player.loop = previous.loop; state.player.sequence = previous.sequence; }
  activeAction = null; activeIndex = -1;
  buildClipUI();
  $('clip-count').textContent = `${model.clips.length} clip`;
  $('model-subtitle').textContent = `${model.metadata.joints} tulang · ${model.clips.length} klip di sesi ini · file sumber tetap utuh`;
  if (state.source === 'default') $('asset-note').textContent = 'Basis rig53 semula statis. Klip hasil video ditambahkan hanya di sesi ini; export untuk menyimpan. Mocap badan saja, bukan jari, IK, atau foot lock. Mutu deformasi belum tervalidasi.';
  changed();
  return model.clips.length - 1;
}
function removeClip(index) {
  const model = state.model;
  if (!model || !Number.isInteger(index) || index < 0 || index >= model.clips.length) return false;
  const previous = state.player;
  model.mixer.stopAllAction();
  model.clips.splice(index, 1);
  activeAction = null; activeIndex = -1;
  if (model.clips.length) {
    state.player = new Player(model.clips.map(c => ({name: c.name, duration: c.duration})));
    if (previous) {
      state.player.speed = previous.speed; state.player.loop = previous.loop; state.player.sequence = previous.sequence;
      state.player.select(Math.min(previous.index, model.clips.length - 1), false);
    }
    state.poseMode = 'clip';
    samplePose();
  } else {
    state.player = null;
    state.poseMode = 'rest';
    model.retargeter.restoreRest();
    model.root.updateMatrixWorld(true);
    for (const mesh of model.skinned) mesh.skeleton.update();
  }
  buildClipUI();
  $('clip-count').textContent = `${model.clips.length} clip`;
  $('model-subtitle').textContent = `${model.metadata.joints} tulang · ${model.clips.length} klip di sesi ini · file sumber tetap utuh`;
  changed();
  return true;
}
function samplePose(dt = 0) {
  const m = state.model, p = state.player;
  if (!m) return;
  if (state.poseMode === 'arena' && m.fighter?.active) {
    const prevX = m.fighter.x, prevZ = m.fighter.z;
    // Camera-relative 3D movement: pushing UP moves forward along current camera view direction!
    const camYaw = Math.atan2(camera.position.x - controls.target.x, camera.position.z - controls.target.z);
    m.fighter.setCameraYaw(camYaw);
    m.fighter.step(dt);
    const moveDX = m.fighter.x - prevX, moveDZ = m.fighter.z - prevZ;
    if (contact) { contact.position.x = m.fighter.x; contact.position.z = m.fighter.z; }
    if (m.physics?.active && state.physicsEnabled && dt > 0) m.physics.step(dt, true);
    m.root.updateMatrixWorld(true);
    for (const mesh of m.skinned) mesh.skeleton.update();
    // Free 360-degree Orbit Camera! Translates smoothly with Konad while respecting user drag/zoom!
    controls.target.x += moveDX;
    controls.target.z += moveDZ;
    camera.position.x += moveDX;
    camera.position.z += moveDZ;
    controls.update();
    return;
  }
  if (p && state.poseMode === 'clip') {
    if (activeIndex !== p.index) {
      m.mixer.stopAllAction(); // Restore bind properties before any different clip.
      activeIndex = p.index;
      activeAction = m.mixer.clipAction(m.clips[p.index]);
      m.physics?.reset();
    }
    activeAction.reset();
    activeAction.setEffectiveWeight(1);
    activeAction.setEffectiveTimeScale(1);
    activeAction.setLoop(THREE.LoopOnce, 1);
    activeAction.clampWhenFinished = true;
    activeAction.play();
    m.mixer.setTime(p.time); // Deterministic absolute sample, including seek after an endpoint.
  }
  if (m.physics?.active && state.physicsEnabled && dt > 0) {
    m.physics.step(dt, true);
  }
  m.root.updateMatrixWorld(true);
  for (const mesh of m.skinned) mesh.skeleton.update();
}
function selectClip(index, play = true) {
  if (!preparePlayback()) return;
  state.player.select(Number(index), play);
  samplePose();
  changed();
}
function updateSize() {
  if (!renderer) return;
  const width = Math.max(1, wrap.clientWidth), height = Math.max(1, wrap.clientHeight);
  const dpr = Math.min(window.devicePixelRatio || 1, 1.5, Math.sqrt(1100000 / (width * height)));
  renderer.setPixelRatio(dpr);
  renderer.setSize(width, height, false);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  state.dirty = true;
}
function fitCamera(preset = state.preset) {
  if (!state.model || state.fatal) return;
  const activePresets = state.source === 'modular' ? presetsZ : presets;
  state.preset = Object.hasOwn(activePresets, preset) ? preset : 'threeq';
  const direction = new THREE.Vector3(...activePresets[state.preset]).normalize();
  const target = new THREE.Vector3(0, 1.02, 0);
  const forward = direction.clone().negate();
  const right = forward.clone().cross(camera.up).normalize();
  const up = right.clone().cross(forward).normalize();
  const box = state.model.box;
  const tanV = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)), tanH = tanV * camera.aspect;
  let distance = 4.05;
  for (let k = 0; k < 8; k++) {
    const v = new THREE.Vector3(k & 1 ? box.max.x : box.min.x, k & 2 ? box.max.y : box.min.y, k & 4 ? box.max.z : box.min.z).sub(target);
    distance = Math.max(distance, v.dot(direction) + Math.abs(v.dot(right)) * 1.3 / tanH, v.dot(direction) + Math.abs(v.dot(up)) * 1.18 / tanV);
  }
  camera.position.copy(target).addScaledVector(direction, distance);
  controls.target.copy(target);
  controls.update();
  controls.saveState();
  for (const button of document.querySelectorAll('[data-camera]')) button.classList.toggle('selected', button.dataset.camera === state.preset);
  changed();
}
function disposeRoot(root) {
  if (!root) return;
  const geometries = new Set(), materials = new Set(), textures = new Set(), images = new Set(), skeletons = new Set();
  root.traverse(object => {
    if (object.geometry) geometries.add(object.geometry);
    for (const material of (Array.isArray(object.material) ? object.material : [object.material])) if (material) materials.add(material);
    if (object.skeleton) skeletons.add(object.skeleton);
  });
  for (const material of materials) for (const value of Object.values(material)) if (value?.isTexture) textures.add(value);
  for (const value of textures) {
    if (value.source?.data) images.add(value.source.data);
    value.dispose();
  }
  for (const value of geometries) value.dispose();
  for (const value of materials) value.dispose();
  for (const value of skeletons) value.dispose();
  for (const value of images) if (typeof value.close === 'function') value.close();
}
function unloadModel(model) {
  if (!model) return;
  model.mixer.stopAllAction();
  model.mixer.uncacheRoot(model.root);
  scene.remove(model.stage);
  scene.remove(model.helper);
  model.helper?.dispose();
  disposeRoot(model.root);
}
function parseModel(buffer) {
  const manager = new THREE.LoadingManager();
  manager.setURLModifier(url => {
    if (url.startsWith('blob:') || /^data:image\//i.test(url)) return url;
    throw new Error('Resource eksternal ditolak. Pilih GLB dengan tekstur tertanam.');
  });
  const loader = new GLTFLoader(manager);
  return new Promise((resolve, reject) => {
    let finished = false;
    const timer = setTimeout(() => { finished = true; reject(new Error('Pemuatan melewati 30 detik. Coba GLB yang lebih ringan.')); }, 30000);
    const success = gltf => {
      if (finished) { disposeRoot(gltf.scene); return; }
      finished = true; clearTimeout(timer); resolve(gltf);
    };
    const failure = error => {
      if (finished) return;
      finished = true; clearTimeout(timer);
      reject(new Error(error?.message || 'GLB tidak dapat dibaca.'));
    };
    try { loader.parse(buffer, '', success, failure); } catch (error) { failure(error); }
  });
}
async function loadBuffer(buffer, name, source) {
  if (state.busy || state.locked || state.fatal) return false;
  const wasPlaying = !!state.player?.playing;
  if (state.player) state.player.playing = false;
  setBusy(true); notice('');
  let gltf, candidate;
  try {
    const metadata = validateGLB(buffer);
    $('loading-text').textContent = 'Membaca model dan tekstur…';
    await new Promise(resolve => setTimeout(resolve, 0));
    gltf = await parseModel(buffer);
    if (state.fatal) throw new Error('Konteks 3D tidak tersedia; muat ulang halaman.');
    const root = gltf.scene;
    root.updateMatrixWorld(true);
    const meshes = [], skinned = [];
    root.traverse(object => {
      if (!object.isMesh) return;
      meshes.push(object); object.frustumCulled = false;
      if (object.isSkinnedMesh) { skinned.push(object); object.skeleton.update(); }
      if (source === 'modular') {
        for (const mat of (Array.isArray(object.material) ? object.material : [object.material])) {
          if (mat && 'side' in mat) mat.side = THREE.DoubleSide;
        }
      }
    });
    if (!meshes.length) throw new Error('GLB ini tidak memiliki mesh yang dapat ditampilkan.');
    const bounds = new THREE.Box3().setFromObject(root, true);
    const size = bounds.getSize(new THREE.Vector3());
    if (bounds.isEmpty() || ![...bounds.min, ...bounds.max].every(Number.isFinite) || size.y < 1e-5 || size.y > 10000 || size.length() > size.y * 100) throw new Error('Ukuran atau koordinat model tidak valid.');
    const clips = orderedClips(gltf.animations.filter(clip => clip.duration > 0 && clip.tracks.length));
    const player = clips.length ? new Player(clips.map(clip => ({name: clip.name, duration: clip.duration}))) : null;
    const stage = new THREE.Group();
    const scale = 2 / size.y;
    const center = bounds.getCenter(new THREE.Vector3());
    stage.scale.setScalar(scale);
    stage.position.set(-center.x * scale, -bounds.min.y * scale, -center.z * scale);
    stage.add(root); stage.updateMatrixWorld(true);
    const box = new THREE.Box3(bounds.min.clone().multiplyScalar(scale).add(stage.position), bounds.max.clone().multiplyScalar(scale).add(stage.position));
    const helper = new THREE.SkeletonHelper(root);
    helper.material.depthTest = false; helper.material.transparent = true; helper.material.opacity = .9;
    helper.visible = false; helper.renderOrder = 10;
    const retargeter = new PoseRetargeter(root);
    const physics = new SecondarySpringSolver(root);
    const slots = new Map();
    const headMorphMeshes = [], hairMorphMeshes = [];
    for (const mesh of meshes) {
      const n = mesh.name || '';
      const pn = mesh.parent?.name || '';
      for (const meta of MODULAR_SLOT_META) {
        if (n.startsWith(meta.key) || pn.startsWith(meta.key)) {
          if (!slots.has(meta.key)) slots.set(meta.key, []);
          slots.get(meta.key).push(mesh);
        }
      }
      if (mesh.morphTargetDictionary && mesh.morphTargetInfluences) {
        if (Object.hasOwn(mesh.morphTargetDictionary, 'Cap_Tuck_Compress')) hairMorphMeshes.push(mesh);
        if (EXPR_MORPHS.some(k => Object.hasOwn(mesh.morphTargetDictionary, k))) headMorphMeshes.push(mesh);
      }
    }
    const candidateBase = {root, stage, helper, box, meshes, skinned, clips, mixer: new THREE.AnimationMixer(root), metadata, name, retargeter, physics, slots, headMorphMeshes, hairMorphMeshes};
    candidateBase.fighter = new FighterController(candidateBase);
    candidate = candidateBase;
    // Commit only after full validation/parse. Failed imports leave the previous model usable.
    const previous = state.model;
    scene.add(stage, helper);
    state.model = candidate; state.player = player;
    state.poseMode = player ? 'clip' : 'rest';
    state.expression = 'none';
    activeAction = null; activeIndex = -1;
    state.source = source; state.error = null; state.ready = true;
    unloadModel(previous);
    $('model-name').textContent = name;
    $('model-subtitle').textContent = source === 'default' ? `Rig SF4-66 · 66 tulang · 30.027 triangle · ${clips.length} klip` : source === 'modular' ? `Rig SF4-94 Modular · ${slots.size + 1} slot · ${physics.count} tulang fisika · ${clips.length} gerakan` : source === 'demo' ? 'Demo rig25 · Jab → Cross → Hook → FrontKick' : 'GLB lokal · tanpa upload';
    $('triangle-count').textContent = formatInt(metadata.triangles);
    $('bone-count').textContent = formatInt(metadata.joints);
    $('clip-count').textContent = `${clips.length} clip`;
    $('asset-status').textContent = 'Siap';
    $('asset-note').textContent = source === 'default' ? 'Rig SF4-66 (23 badan + 30 jari kepalan + 6 twist lengan/paha + 4 weapon socket + 3 kontak/aim, PBR AO aktif) dengan 4 klip contoh gerak 30 fps (CombatIdle, JabCross, RoundhouseKick, HookUppercut). Video mocap tetap bisa ditambah dan diekspor.' : source === 'modular' ? 'Rig SF4-93 Modular Pro (8 slot baju/aksesoris lepas-pasang, 25 tulang fisika goyangan real-time, auto-tuck topi, 6 ekspresi wajah, Foot-Lock IK 0 mm). Coba lepas-pasang di panel Karakter Modular.' : source === 'demo' ? 'Contoh lama RigNet: 25 tulang dan empat klip. Ini model terpisah, bukan gerakan yang sudah dipindahkan ke rig66.' : 'Model pilihan lo, diproses hanya di browser. Studio tidak mengubah atau menyimpan file sumber.';
    $('load-default').hidden = source === 'default';
    $('skeleton').checked = $('wireframe').checked = false;
    buildClipUI();
    buildModularUI();
    mocap?.modelChanged();
    if ((source === 'default' || source === 'modular') && state.player) state.player.playing = true;
    samplePose();
    fitCamera();
    return true;
  } catch (error) {
    if (candidate && candidate !== state.model) unloadModel(candidate);
    else if (gltf && gltf.scene !== state.model?.root) disposeRoot(gltf.scene);
    state.error = error?.message || String(error);
    if (state.player && !state.fatal && !document.hidden) state.player.playing = wasPlaying;
    if (!state.model) fail(new Error(state.error));
    else notice(`GLB belum dibuka: ${state.error} Model sebelumnya tetap aktif.`);
    return false;
  } finally { setBusy(false); changed(); }
}
function decodeDefault() {
  const base64 = window.__MOTION_ASSET__.data;
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}
function loadDefault() {
  if (state.busy || state.locked || state.fatal) return Promise.resolve(false);
  return loadBuffer(decodeDefault(), 'Konad · Fighter SF4-66', 'default');
}
async function loadModular() {
  if (state.busy || state.locked || state.fatal) return false;
  if (location.protocol === 'file:') { notice('Model SF4 Modular 93-tulang tersedia lewat server lokal atau situs web.'); return false; }
  setBusy(true); notice('');
  let buffer;
  try {
    const response = await fetch(new URL('assets/Konad-SF4-Modular-93.glb', document.baseURI), {signal: AbortSignal.timeout(30000), credentials: 'omit', redirect: 'error'});
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    if (Number(response.headers.get('Content-Length')) > limitBytes) throw new Error('File modular melewati batas ukuran.');
    buffer = await response.arrayBuffer();
    if (buffer.byteLength > limitBytes) throw new Error('File modular melewati batas ukuran.');
  } catch (error) { notice(`Model modular belum terbuka: ${error?.message || error}`); return false; }
  finally { setBusy(false); }
  return loadBuffer(buffer, 'Konad · SF4 Modular 94-Bone', 'modular');
}
function syncArenaInput() {
  const f = state.model?.fighter;
  if (!f || !f.active) return;
  const left = touchMove.left || heldKeys.has('KeyA') || heldKeys.has('ArrowLeft');
  const right = touchMove.right || heldKeys.has('KeyD') || heldKeys.has('ArrowRight');
  const up = touchMove.up || heldKeys.has('KeyW') || heldKeys.has('ArrowUp');
  const down = touchMove.down || heldKeys.has('KeyS') || heldKeys.has('ArrowDown');
  f.setMove((right ? 1 : 0) - (left ? 1 : 0), (down ? 1 : 0) - (up ? 1 : 0));
  const blk = heldKeys.has('KeyL') || heldKeys.has('ShiftLeft') || heldKeys.has('ShiftRight') || $('btn-block').classList.contains('pressed');
  f.setBlock(blk);
}
async function enterArena() {
  if (state.busy || state.locked || state.fatal) return false;
  if (!state.model?.fighter?.playable) {
    const ok = await loadModular();
    if (!ok || !state.model?.fighter?.playable) return false;
  }
  if (state.player) state.player.playing = false;
  activeAction = null; activeIndex = -1;
  state.model.physics?.reset();
  if (!state.model.fighter.enter()) return false;
  state.poseMode = 'arena';
  controls.target.set(0, 1.02, 0);
  camera.position.set(1.85, 1.55, 4.45); // Crisp front-3/4 view showing face, red scarf & full body!
  controls.update();
  notice('');
  changed();
  return true;
}
function exitArena() {
  if (state.poseMode !== 'arena') return;
  heldKeys.clear();
  touchMove.left = touchMove.right = touchMove.up = touchMove.down = false;
  for (const id of ['btn-up', 'btn-down', 'btn-left', 'btn-right', 'btn-block', 'btn-jump', 'btn-punch', 'btn-kick', 'btn-roll']) $(id)?.classList.remove('pressed');
  state.model?.fighter?.exit();
  if (contact) { contact.position.x = 0; contact.position.z = 0; }
  state.poseMode = state.player ? 'clip' : 'rest';
  activeAction = null; activeIndex = -1;
  if (state.player) state.player.playing = true;
  fitCamera();
  changed();
}
function syncCapTuck() {
  const m = state.model;
  if (!m) return;
  const capMeshes = m.slots.get('SF4_Cap') || [];
  const capVisible = capMeshes.some(mesh => mesh.visible);
  for (const mesh of m.hairMorphMeshes) {
    const idx = mesh.morphTargetDictionary.Cap_Tuck_Compress;
    if (idx !== undefined) mesh.morphTargetInfluences[idx] = capVisible ? 1 : 0;
  }
}
function applyExpression(name) {
  const m = state.model;
  state.expression = name || 'none';
  if (!m) return;
  for (const mesh of m.headMorphMeshes) {
    for (const key of EXPR_MORPHS) {
      const idx = mesh.morphTargetDictionary[key];
      if (idx !== undefined) mesh.morphTargetInfluences[idx] = key === state.expression ? 1 : 0;
    }
  }
  changed();
}
function buildModularUI() {
  const m = state.model, panel = $('modular-panel'), container = $('modular-slots');
  container.replaceChildren();
  const hasSlots = m && m.slots.size > 0;
  const hasPhys = m && m.physics?.active;
  const hasExpr = m && m.headMorphMeshes.length > 0;
  panel.hidden = !(hasSlots || hasPhys || hasExpr);
  if (panel.hidden) return;
  $('modular-badge').textContent = hasSlots ? `${m.slots.size + 1} slot · ${m.physics.count} phys` : `${m.physics.count} tulang fisika`;
  for (const meta of MODULAR_SLOT_META) {
    const list = m.slots.get(meta.key);
    if (!list?.length) continue;
    const row = document.createElement('label');
    row.className = 'toggle-row';
    const span = document.createElement('span');
    span.textContent = meta.label;
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = list.some(mesh => mesh.visible);
    input.addEventListener('change', () => {
      for (const mesh of list) mesh.visible = input.checked;
      if (meta.key === 'SF4_Cap') syncCapTuck();
      changed();
    });
    const sw = document.createElement('span');
    sw.className = 'switch';
    sw.setAttribute('aria-hidden', 'true');
    row.append(span, input, sw);
    container.append(row);
  }
  $('physics-row').hidden = !hasPhys;
  $('physics-toggle').checked = state.physicsEnabled;
  $('expr-wrap').hidden = !hasExpr;
  $('expr-select').value = state.expression;
  syncCapTuck();
}
async function loadDemo() {
  if (state.busy || state.locked || state.fatal) return false;
  if (location.protocol === 'file:') { notice('Demo tambahan tersedia dari situs atau server lokal. Model rig53 bawaan tetap bisa dibuka offline.'); return false; }
  setBusy(true); notice('');
  let buffer;
  try {
    const response = await fetch(new URL('assets/konad-rignet-demo.glb', document.baseURI), {signal: AbortSignal.timeout(30000), credentials: 'omit', redirect: 'error'});
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    if (Number(response.headers.get('Content-Length')) > limitBytes) throw new Error('File demo melewati batas ukuran.');
    buffer = await response.arrayBuffer();
    if (buffer.byteLength > limitBytes) throw new Error('File demo melewati batas ukuran.');
  } catch (error) { notice(`Demo belum terbuka: ${error?.message || error}`); return false; }
  finally { setBusy(false); }
  return loadBuffer(buffer, 'Konad · demo RigNet 25', 'demo');
}
async function loadFile(file) {
  if (!file || state.busy || state.locked || state.fatal) return false;
  if (!/\.glb$/i.test(file.name) || file.size > limitBytes || file.size < 28) {
    notice('Pilih file .glb mandiri berukuran maksimum 50 MB.');
    return false;
  }
  try { return await loadBuffer(await file.arrayBuffer(), file.name, 'local'); }
  catch (error) { notice(`File tidak dapat dibaca: ${error?.message || error}`); return false; }
}
function buildClipUI() {
  const clips = state.model.clips, select = $('clip-select'), group = $('clip-grid');
  select.replaceChildren(); group.replaceChildren();
  $('empty-clips').hidden = clips.length > 0;
  if (!clips.length) {
    const option = document.createElement('option'); option.textContent = 'Tidak ada AnimationClip'; select.append(option); return;
  }
  clips.forEach((clip, index) => {
    const option = document.createElement('option'); option.value = String(index); option.textContent = `${clip.name} · ${clip.duration.toFixed(2)} s`; select.append(option);
    if (index >= 12) return; // More clips remain accessible in the select without a huge mobile panel.
    const button = document.createElement('button'); button.className = 'clip-card'; button.dataset.clip = String(index);
    const title = document.createElement('strong'); title.textContent = clip.name;
    const description = document.createElement('span'); description.textContent = descriptions[clip.name] || `${clip.duration.toFixed(2)} detik`;
    button.append(title, description); button.addEventListener('click', () => selectClip(index)); group.append(button);
  });
}
function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob), link = document.createElement('a');
  link.href = url; link.download = name; document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
function screenshot() {
  if (!state.ready || state.busy || state.fatal) return;
  samplePose(); renderer.render(scene, camera);
  renderer.domElement.toBlob(blob => {
    if (!blob) { notice('Gambar belum dapat disimpan.'); return; }
    const clip = state.model.clips[state.player?.index || 0]?.name || 'static';
    const safe = clip.replace(/[^a-z0-9_-]/gi, '-').slice(0, 60);
    downloadBlob(blob, `Konad-${safe}-${(state.player?.time || 0).toFixed(2)}s.png`);
    state.downloads++;
  }, 'image/png');
}
function inspect() {
  const m = state.model;
  const probes = [], bones = [];
  if (m) {
    m.root.updateMatrixWorld(true);
    for (const mesh of m.skinned) mesh.skeleton.update();
    for (const mesh of m.meshes.slice(0, 2)) {
      const count = mesh.geometry.attributes.position.count;
      for (let j = 0; j < 16; j++) {
        const v = mesh.getVertexPosition(Math.floor(j * (count - 1) / 15), new THREE.Vector3()).applyMatrix4(mesh.matrixWorld);
        probes.push(...v.toArray());
      }
    }
    m.root.traverse(object => { if (object.isBone) bones.push({name: object.name, position: object.getWorldPosition(new THREE.Vector3()).toArray()}); });
  }
  return {ready: state.ready, busy: state.busy, locked: state.locked, poseMode: state.poseMode, mocap: mocap?.inspect(), fatal: state.fatal, error: state.error, source: state.source,
    name: m?.name, clips: m?.clips.map(clip => ({name: clip.name, duration: clip.duration})) || [],
    player: state.player ? {...state.player.snapshot()} : null,
    triangles: m?.metadata.triangles, joints: m?.metadata.joints, skinnedMeshes: m?.skinned.length || 0,
    rendered: state.rendered, renderCalls: renderer?.info.render.calls || 0, contextLost: renderer?.getContext().isContextLost() || false,
    camera: camera ? {position: camera.position.toArray(), target: controls.target.toArray(), preset: state.preset} : null,
    debug: {grid: grid?.visible, skeleton: m?.helper.visible, wireframe: $('wireframe').checked},
    probes, bones, downloads: state.downloads, threeRevision: THREE.REVISION,
    assetHash: state.source === 'default' ? window.__MOTION_ASSET__.sha256 : null};
}
function attachEvents() {
  $('play').addEventListener('click', () => { if (preparePlayback()) { state.player.toggle(); changed(); } });
  $('restart').addEventListener('click', () => { if (preparePlayback()) { state.player.restart(); samplePose(); changed(); } });
  $('prev-frame').addEventListener('click', () => { if (preparePlayback()) { state.player.step(-1 / 24); samplePose(); changed(); } });
  $('next-frame').addEventListener('click', () => { if (preparePlayback()) { state.player.step(1 / 24); samplePose(); changed(); } });
  $('timeline').addEventListener('input', () => { if (preparePlayback()) { state.player.seek(Number($('timeline').value)); samplePose(); changed(); } });
  $('clip-select').addEventListener('change', () => selectClip(Number($('clip-select').value)));
  $('speed').addEventListener('change', () => { if (state.player) { state.player.setSpeed(Number($('speed').value)); changed(); } });
  $('loop').addEventListener('change', () => { if (state.player) { state.player.loop = $('loop').checked; changed(); } });
  $('sequence').addEventListener('change', () => { if (state.player) { state.player.sequence = $('sequence').checked; changed(); } });
  $('grid').addEventListener('change', () => { grid.visible = $('grid').checked; changed(); });
  $('skeleton').addEventListener('change', () => { if (state.model) { state.model.helper.visible = $('skeleton').checked; changed(); } });
  $('wireframe').addEventListener('change', () => {
    for (const mesh of state.model?.meshes || []) for (const material of (Array.isArray(mesh.material) ? mesh.material : [mesh.material])) {
      if ('wireframe' in material) material.wireframe = $('wireframe').checked;
    }
    changed();
  });
  for (const button of document.querySelectorAll('[data-camera]')) button.addEventListener('click', () => fitCamera(button.dataset.camera));
  $('fit-camera').addEventListener('click', () => fitCamera());
  $('open-file').addEventListener('click', () => $('file-input').click());
  $('file-input').addEventListener('change', () => { const file = $('file-input').files[0]; $('file-input').value = ''; void loadFile(file); });
  $('load-default').addEventListener('click', () => { void loadDefault(); });
  $('load-modular').addEventListener('click', () => { void loadModular(); });
  $('load-demo').addEventListener('click', () => { void loadDemo(); });
  $('play-mode-btn').addEventListener('click', () => {
    if (state.poseMode === 'arena') exitArena();
    else void enterArena();
  });
  function bindHold(id, onState) {
    const el = $(id);
    const down = e => { e.preventDefault(); el.setPointerCapture?.(e.pointerId); el.classList.add('pressed'); onState(true); syncArenaInput(); state.dirty = true; };
    const up = e => { e.preventDefault(); el.classList.remove('pressed'); onState(false); syncArenaInput(); state.dirty = true; };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('lostpointercapture', up);
  }
  function bindTap(id, actionName) {
    const el = $(id);
    el.addEventListener('pointerdown', e => {
      e.preventDefault(); el.classList.add('pressed');
      state.model?.fighter?.trigger(actionName);
      state.dirty = true; updateUI();
    });
    const rel = () => el.classList.remove('pressed');
    el.addEventListener('pointerup', rel);
    el.addEventListener('pointercancel', rel);
    el.addEventListener('pointerleave', rel);
  }
  bindHold('btn-up', on => { touchMove.up = on; });
  bindHold('btn-down', on => { touchMove.down = on; });
  bindHold('btn-left', on => { touchMove.left = on; });
  bindHold('btn-right', on => { touchMove.right = on; });
  bindHold('btn-block', () => {});
  bindTap('btn-punch', 'punch');
  bindTap('btn-kick', 'kick');
  bindTap('btn-jump', 'jump');
  bindTap('btn-roll', 'roll');
  $('physics-toggle').addEventListener('change', () => {
    state.physicsEnabled = $('physics-toggle').checked;
    if (state.model?.physics) state.model.physics.enabled = state.physicsEnabled;
    if (!state.physicsEnabled) state.model?.physics?.reset();
    samplePose(0);
    changed();
  });
  $('btnBindArena')?.addEventListener('click', () => {
    const m = state.model, p = state.player;
    if (!m?.fighter || !p || !m.clips.length) { notice('Pilih atau bake klip animasi dulu sebelum dipasang ke Arena.'); return; }
    const slot = $('arenaBindSlot').value;
    const clip = m.clips[p.index];
    if (m.fighter.bindMove(slot, clip)) {
      notice(`Klip "${clip.name}" dipasang ke tombol ${ARENA_STATE_LABELS[slot] || slot} di Arena 3D!`);
      changed();
    }
  });
  $('expr-select').addEventListener('change', () => applyExpression($('expr-select').value));
  document.addEventListener('dragover', event => { if (event.dataTransfer?.types.includes('Files')) event.preventDefault(); });
  document.addEventListener('drop', event => {
    if (!event.dataTransfer?.files.length || event.defaultPrevented || event.target.closest?.('#mocapPanel')) return;
    event.preventDefault();
    if (event.dataTransfer.files.length !== 1) { notice('Buka satu file GLB per percobaan.'); return; }
    void loadFile(event.dataTransfer.files[0]);
  });
  $('screenshot').addEventListener('click', screenshot);
  $('reload').addEventListener('click', () => location.reload());
  $('fullscreen').addEventListener('click', async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else if ($('fullscreen').closest('.viewer').requestFullscreen) await $('fullscreen').closest('.viewer').requestFullscreen();
      else notice('Layar penuh tidak didukung browser ini.');
    } catch (_) { notice('Layar penuh belum tersedia.'); }
  });
  document.addEventListener('fullscreenchange', () => { $('fullscreen').textContent = document.fullscreenElement ? 'Keluar layar penuh ⤡' : 'Layar penuh ⤢'; updateSize(); });
  document.addEventListener('visibilitychange', () => { lastTick = 0; if (document.hidden && state.player) { state.player.playing = false; changed(); } });
  document.addEventListener('keydown', event => {
    if (/^(INPUT|SELECT|BUTTON|TEXTAREA)$/.test(event.target.tagName) || event.target.isContentEditable || state.busy || state.locked || state.fatal) return;
    if (state.poseMode === 'arena' && state.model?.fighter?.active) {
      if (event.code === 'Escape') { event.preventDefault(); exitArena(); return; }
      if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'KeyL', 'ShiftLeft', 'ShiftRight'].includes(event.code)) {
        event.preventDefault(); heldKeys.add(event.code); syncArenaInput(); state.dirty = true; return;
      }
      if (!event.repeat) {
        if (event.code === 'KeyJ' || event.code === 'KeyZ') { event.preventDefault(); state.model.fighter.trigger('punch'); state.dirty = true; return; }
        if (event.code === 'KeyK' || event.code === 'KeyX') { event.preventDefault(); state.model.fighter.trigger('kick'); state.dirty = true; return; }
        if (event.code === 'Space') { event.preventDefault(); state.model.fighter.trigger('jump'); state.dirty = true; return; }
        if (event.code === 'KeyQ' || event.code === 'KeyE') { event.preventDefault(); state.model.fighter.trigger('roll'); state.dirty = true; return; }
      }
      return;
    }
    if (!state.player || !['Space', 'ArrowLeft', 'ArrowRight'].includes(event.code) || !preparePlayback()) return;
    if (event.code === 'Space') { event.preventDefault(); state.player.toggle(); changed(); }
    else if (event.code === 'ArrowLeft' || event.code === 'ArrowRight') { event.preventDefault(); state.player.step((event.code === 'ArrowLeft' ? -1 : 1) / 24); samplePose(); changed(); }
  });
  document.addEventListener('keyup', event => {
    if (!heldKeys.has(event.code)) return;
    heldKeys.delete(event.code);
    syncArenaInput();
  });
}
function tick(now) {
  requestAnimationFrame(tick);
  if (state.fatal || !renderer || document.hidden) { lastTick = now; return; }
  const dt = lastTick ? Math.min(.1, Math.max(0, (now - lastTick) / 1000)) : 0;
  lastTick = now;
  if (state.poseMode === 'arena' && state.model?.fighter?.active && !state.busy && !state.locked) {
    state.dirty = true;
  } else if (state.player?.playing && state.poseMode === 'clip' && !state.busy && !state.locked) {
    state.player.advance(dt);
    state.dirty = true;
  }
  const cameraMoved = controls.update();
  const frameInterval = state.poseMode === 'arena' ? (1000 / 60 - 1) : (1000 / 30 - .5);
  if ((state.dirty || cameraMoved) && now - lastDraw >= frameInterval) {
    try {
      if (renderer.getContext().isContextLost()) { fail(new Error('Konteks WebGL terputus. Muat ulang halaman untuk melanjutkan.')); return; }
      samplePose(dt); renderer.render(scene, camera);
      state.rendered++; state.dirty = false; lastDraw = now;
      updateUI();
    } catch (error) { fail(error); }
  }
}
async function main() {
  try {
    renderer = new THREE.WebGLRenderer({antialias: true, alpha: false, powerPreference: 'low-power'});
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    renderer.domElement.setAttribute('aria-label', 'Pratinjau model dan animasi 3D');
    wrap.prepend(renderer.domElement);
    renderer.domElement.addEventListener('webglcontextlost', event => { event.preventDefault(); fail(new Error('Konteks WebGL terputus. Muat ulang halaman untuk melanjutkan.')); });
    renderer.domElement.addEventListener('webglcontextrestored', () => { fail(new Error('Konteks 3D sudah kembali. Muat ulang halaman untuk memulihkan model.')); });
    scene = new THREE.Scene(); scene.background = new THREE.Color(0xdce5ee); scene.fog = new THREE.Fog(0xdce5ee, 12, 28);
    camera = new THREE.PerspectiveCamera(38, 1, .05, 60); camera.position.set(2, 1.8, -5);
    controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true; controls.dampingFactor = .11; controls.minDistance = 1; controls.maxDistance = 18;
    controls.maxPolarAngle = Math.PI / 2 - .01; controls.minPolarAngle = .12;
    controls.target.set(0, 1, 0); controls.enablePan = true; controls.screenSpacePanning = true;
    controls.touches.ONE = THREE.TOUCH.ROTATE; controls.touches.TWO = THREE.TOUCH.DOLLY_PAN;
    controls.addEventListener('change', () => { state.dirty = true; });
    scene.add(new THREE.HemisphereLight(0xf7faff, 0x58697b, 2.3));
    const key = new THREE.DirectionalLight(0xfff2e2, 3.1); key.position.set(4, 6, -5); scene.add(key);
    const fill = new THREE.DirectionalLight(0xd9eaff, 1.3); fill.position.set(-3, 2, 4); scene.add(fill);
    const rim = new THREE.DirectionalLight(0xaad4ff, 2.0); rim.position.set(-4.5, 4.2, 3.8); scene.add(rim);
    ground = new THREE.Mesh(new THREE.PlaneGeometry(180, 180), new THREE.MeshStandardMaterial({color: 0xd2dde7, roughness: 1, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 2}));
    ground.rotation.x = -Math.PI / 2; ground.position.y = -.02; scene.add(ground);
    grid = new THREE.GridHelper(20, 80, 0x8498ab, 0xb2c1cf); grid.position.y = -.018; grid.material.transparent = true; grid.material.opacity = .5; scene.add(grid);
    const c = document.createElement('canvas'); c.width = c.height = 128;
    const ctx = c.getContext('2d'), gradient = ctx.createRadialGradient(64, 64, 4, 64, 64, 64);
    gradient.addColorStop(0, 'rgba(36,53,70,.26)'); gradient.addColorStop(1, 'rgba(36,53,70,0)'); ctx.fillStyle = gradient; ctx.fillRect(0, 0, 128, 128);
    const contactTexture = new THREE.CanvasTexture(c);
    contact = new THREE.Mesh(new THREE.PlaneGeometry(1.25, 1), new THREE.MeshBasicMaterial({map: contactTexture, transparent: true, depthWrite: false}));
    contact.rotation.x = -Math.PI / 2; contact.position.y = -.014; scene.add(contact);
    resizeObserver = new ResizeObserver(() => { updateSize(); }); resizeObserver.observe(wrap); updateSize();
    mocap = createMocap({getModel: () => state.fatal ? null : state.model, beforePose,
      afterPose(mode) { state.poseMode = mode === 'clip' && state.player ? 'clip' : mode === 'retarget' ? 'retarget' : 'rest'; activeAction = null; activeIndex = -1; changed(); },
      setLocked(locked) { state.locked = Boolean(locked); changed(); },
      addClip, removeClip, selectClip, invalidate: changed, download: downloadBlob, notice});
    attachEvents();
    window.MotionLab = {inspect, select: selectClip,
      seek(time) { if (preparePlayback()) { state.player.seek(time); samplePose(); changed(); } },
      loadDefault, loadModular, enterArena, exitArena};
    requestAnimationFrame(tick);
    if (new URLSearchParams(location.search).get('play') === '1') {
      const ok = await enterArena();
      if (!ok) await loadDefault();
    } else {
      await loadDefault();
    }
  } catch (error) { fail(new Error(`WebGL belum dapat dijalankan. ${error?.message || error}`)); }
}
void main();
