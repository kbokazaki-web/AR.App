// The AR viewer: shows the monument at its fixed GPS spot through the phone camera.
// Visitors can only look.
//  - Android Chrome (WebXR + ARCore): the monument is set on the real floor, found by the phone's
//    AR tracking, at the spot GPS and the compass point to, and stays put while you walk around.
//  - Everywhere else (iPhone Safari): camera picture + GPS for position + compass for direction.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';

import { CONFIG } from './config.js';
import {
  fetchMonuments, fetchMonumentSpots, fetchMemories, isConfigured, reportMemory, fetchEmotions, emotionInfo, fetchSiteAssets, myRole,
  fetchSettings, fetchDiscussion, fetchScaleColors, scaleInfo, awardVisit, currentUser,
} from './backend.js';
import { offsetMeters, distanceMeters, bearingDegrees, compassText, formatDistance } from './geo.js';
import { openShareSheet } from './share.js';
import { celebrateShrines, shrineAccess } from './unlocks.js';
import { OrientationCamera } from './orientation.js';
import { openReader, closeReader, formatDate, feelingTag, openInfo, badgeTag } from './reader.js';

const $ = (id) => document.getElementById(id);
const DEG = Math.PI / 180;

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
const state = {
  demo: false,
  statue: null,          // row from the 'statue' table
  memories: [],
  user: null,            // { lat, lon, accuracy }
  gpsError: null,
  started: false,
  emotionKey: '',
  showAnyway: false,     // show the monument even when GPS says you're probably indoors
  xr: false,             // floor-anchored AR session running (Android Chrome)
  // view.html?d=12 shows discussion 12 as a mini altar instead of the main monument.
  discussionId: Number(new URLSearchParams(location.search).get('d')) || null,
  // view.html?m=3 shows main monument 3. Without it: the nearest (or first) one, with a picker
  // on the start screen when there are several.
  monumentId: Number(new URLSearchParams(location.search).get('m')) || null,
  monuments: [],         // all main monuments visible to this person
  discussion: null,      // the discussion row (title, topic, optional pinned spot)
  placeMode: 'spot',     // 'spot' = at its GPS spot; 'nearby' = on a table/floor near you
  settings: null,        // site switches (see the team page)
  statueYaw: 0,          // which way the monument faces, in the north-aligned world
  isTeam: false,         // signed in as an owner or moderator (can preview while unmounted)        // colours last used for the memory objects (to notice team changes)
};

// ---------------------------------------------------------------------------
// three.js scene
// ---------------------------------------------------------------------------
const canvas = $('scene');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setClearColor(0x000000, 0);           // transparent: the camera feed shows through
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture; // soft reflections for PBR materials

const camera = new THREE.PerspectiveCamera(CONFIG.view.fovDeg, window.innerWidth / window.innerHeight, 0.05, 2000);
camera.position.set(0, CONFIG.view.cameraHeightM, 20);

scene.add(new THREE.HemisphereLight(0xffffff, 0x8a7f70, 1.1));
const sun = new THREE.DirectionalLight(0xffffff, 2.2);
sun.position.set(8, 14, 6);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -12, right: 12, top: 12, bottom: -12, near: 1, far: 50 });
scene.add(sun);

// The monument lives at the world origin; the camera moves around it using GPS.
const monument = new THREE.Group();
monument.visible = false;
scene.add(monument);
sun.target = monument;

// Soft contact shadow on the real ground (only the shadow is drawn).
const shadowCatcher = new THREE.Mesh(
  new THREE.PlaneGeometry(40, 40),
  new THREE.ShadowMaterial({ opacity: 0.32 })
);
shadowCatcher.rotation.x = -Math.PI / 2;
shadowCatcher.receiveShadow = true;
monument.add(shadowCatcher);

const modelRoot = new THREE.Group();
monument.add(modelRoot);
const glowRoot = new THREE.Group();     // the monument's glow (see "Monument glow" below)
monument.add(glowRoot);
const nodesRoot = new THREE.Group();
monument.add(nodesRoot);

let mixer = null;
let memoryTemplate = null;   // the memory object from Unreal (normalised), or null for plain orbs
let memoryClips = [];
const memoryMixers = [];
let memorySlots = [];        // Object3D empties named Memory_0, Memory_1... from the model, if any
let modelBounds = new THREE.Box3(new THREE.Vector3(-1, 0, -1), new THREE.Vector3(1, 3, 1));
let positionalSound = null;
const listener = new THREE.AudioListener();
camera.add(listener);
scene.add(camera);

// ---------------------------------------------------------------------------
// Model (your Unreal export) or a placeholder
// ---------------------------------------------------------------------------
// Stand-in for a discussion's mini altar until an altar model is uploaded: a small pedestal with
// a glowing crystal. Built at monument scale; the whole altar is scaled to CONFIG.altar.heightM.
// Stand-ins until models are uploaded. Every monument and altar is two parts: a BASE that sits on
// the ground/table, and a FLOATING piece above it that bobs, turns and glows (see "Floating piece").
// The whole stand-in (base + floating piece) is scaled to CONFIG.model.placeholderHeightM; an altar
// to CONFIG.altar.heightM.

function placeholderAltarBase() {
  const group = new THREE.Group();
  const stone = new THREE.MeshStandardMaterial({ color: 0xe6e0d4, roughness: 0.75 });
  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 1.05, 0.35, 48), stone);
  base.position.y = 0.175;
  const column = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.6, 0.9, 32), stone);
  column.position.y = 0.8;
  const top = new THREE.Mesh(new THREE.CylinderGeometry(0.7, 0.55, 0.18, 40), stone);
  top.position.y = 1.34;
  group.add(base, column, top);
  group.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  return { scene: group, animations: [] };
}

function placeholderAltarFloat() {
  const crystalMat = new THREE.MeshStandardMaterial({ color: 0xdfefff, emissive: 0xffffff, emissiveIntensity: 0.3, roughness: 0.15, metalness: 0.1 });
  const crystal = new THREE.Mesh(new THREE.OctahedronGeometry(0.32, 0), crystalMat);
  crystal.scale.set(1, 1.5, 1);
  crystal.castShadow = true;
  const g = new THREE.Group();
  g.add(crystal);
  return { scene: g, animations: [] };
}


function placeholderMonumentBase() {
  const stone = new THREE.MeshStandardMaterial({ color: 0xd8d2c6, roughness: 0.8 });
  const plinth = new THREE.Mesh(new THREE.CylinderGeometry(0.67, 0.79, 0.49, 48), stone);
  plinth.position.y = 0.245;
  plinth.castShadow = true;
  plinth.receiveShadow = true;
  const g = new THREE.Group();
  g.add(plinth);
  g.userData.placeholder = true;
  return { scene: g, animations: [] };
}

function placeholderMonumentFloat() {
  const bronze = new THREE.MeshStandardMaterial({ color: 0xb08d57, metalness: 0.85, roughness: 0.35, emissive: 0xffffff, emissiveIntensity: 0.15 });
  const knot = new THREE.Mesh(new THREE.TorusKnotGeometry(0.46, 0.135, 200, 24, 2, 3), bronze);
  knot.castShadow = true;
  const g = new THREE.Group();
  g.add(knot);
  g.userData.placeholder = true;
  return { scene: g, animations: [] };
}

function gltfLoader() {
  const loader = new GLTFLoader();
  const draco = new DRACOLoader();
  draco.setDecoderPath('https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/libs/draco/gltf/');
  loader.setDRACOLoader(draco);
  return loader;
}

// Any of these 3D formats can be uploaded on the team page. GLB/glTF keep materials, textures and
// animation best; FBX and DAE keep animation and embedded textures; OBJ, STL, PLY, 3MF and USDZ load
// their shapes (and colours where the file has them).
const extOf = (url) => (new URL(url, location.href).pathname.split('.').pop() || '').toLowerCase();
const OTHER_LOADERS = {
  fbx: () => import('three/addons/loaders/FBXLoader.js').then((m) => new m.FBXLoader()),
  obj: () => import('three/addons/loaders/OBJLoader.js').then((m) => new m.OBJLoader()),
  stl: () => import('three/addons/loaders/STLLoader.js').then((m) => new m.STLLoader()),
  ply: () => import('three/addons/loaders/PLYLoader.js').then((m) => new m.PLYLoader()),
  dae: () => import('three/addons/loaders/ColladaLoader.js').then((m) => new m.ColladaLoader()),
  '3mf': () => import('three/addons/loaders/3MFLoader.js').then((m) => new m.ThreeMFLoader()),
  usdz: () => import('three/addons/loaders/USDZLoader.js').then((m) => new m.USDZLoader()),
};

/** Loads a model file of any supported format as { scene, animations }. */
async function loadModelFile(url) {
  const ext = extOf(url);
  if (ext === 'glb' || ext === 'gltf') return gltfLoader().loadAsync(url);
  if (!OTHER_LOADERS[ext]) throw new Error(`Unsupported model format: .${ext}`);
  const result = await (await OTHER_LOADERS[ext]()).loadAsync(url);
  let scene;
  let animations = [];
  if (result.isBufferGeometry) {                 // STL, PLY: just a shape
    if (!result.attributes.normal) result.computeVertexNormals();
    const material = new THREE.MeshStandardMaterial({ color: 0xdddddd, roughness: 0.6, vertexColors: Boolean(result.attributes.color) });
    scene = new THREE.Group();
    scene.add(new THREE.Mesh(result, material));
  } else if (result.scene) {                     // Collada
    scene = result.scene;
    animations = result.animations?.length ? result.animations : (scene.animations || []);
  } else {                                       // FBX, OBJ, 3MF, USDZ
    scene = result;
    animations = result.animations || [];
  }
  // STL, PLY and 3MF are usually Z-up: stand them upright.
  if (['stl', 'ply', '3mf'].includes(ext)) scene.rotation.x = -Math.PI / 2;
  const wrapper = new THREE.Group();
  wrapper.add(scene);
  // 3MF is in millimetres. Unreal (and many tools) export FBX/OBJ/DAE/STL/PLY in centimetres (or
  // millimetres): anything over 50 units across is scaled down by 100 until it's a sensible size.
  if (ext === '3mf') scene.scale.multiplyScalar(0.001);
  if (['fbx', 'obj', 'dae', 'stl', 'ply', 'usdz'].includes(ext)) {
    for (let i = 0; i < 3; i++) {
      wrapper.updateMatrixWorld(true);
      const size = new THREE.Box3().setFromObject(wrapper).getSize(new THREE.Vector3());
      if (Math.max(size.x, size.y, size.z) <= 50) break;
      scene.scale.multiplyScalar(0.01);
    }
  }
  return { scene: wrapper, animations };
}

// Uploaded on the team page first; otherwise the file in assets/; otherwise a placeholder.
async function loadFirst(urls) {
  for (const url of urls.filter(Boolean)) {
    try { return await loadModelFile(url); }
    catch (err) { console.warn(`Couldn't load ${url}`, err); }
  }
  return null;
}

/** Banner for someone who isn't in the monument's city yet. */
function notInCity(s) {
  return s.city
    ? [`This monument is in ${s.city}`, `Its address and the way there show once you’re in ${s.city}. You can still read and add memories.`]
    : ['This monument is in another city', 'The way there shows once you’re nearby. You can still read and add memories.'];
}

/** A shrine this person hasn't unlocked: cover the page (and its spot) with a locked notice. */
function showLockedShrine() {
  if (document.getElementById('shrine-locked')) return;
  if (state.xr) xr.session?.end().catch(() => {});
  const box = document.createElement('div');
  box.id = 'shrine-locked';
  box.className = 'shrine-locked-screen';
  box.innerHTML = `
    <div class="card">
      <h1>Join a discussion first</h1>
      <p class="muted">This opens once you’ve taken part in a discussion: add a memory to any discussion, then come back.</p>
      <a class="button primary block" href="discuss.html">Join a discussion</a>
      <p class="small" style="text-align:center"><a href="index.html">Home</a></p>
    </div>`;
  document.body.appendChild(box);
}

/** A discussion with enough memories (team setting) is a shrine. */
async function shrineNow() {
  if (!state.discussionId || !isConfigured()) return false;
  try {
    const [settings, memories] = await Promise.all([fetchSettings(), fetchMemories(state.discussionId)]);
    return memories.length >= (settings.pin_after_memories ?? 10);
  } catch { return false; }
}

async function loadModels() {
  let uploaded = {};
  try { if (isConfigured()) uploaded = await fetchSiteAssets(); } catch (err) { console.warn('Couldn’t check uploaded models', err); }
  const altar = Boolean(state.discussionId);
  state.isShrine = altar && await shrineNow();
  const shrine = state.isShrine;
  // Shrines stay hidden (spot included) until someone has added a memory to a discussion.
  if (shrine && !(await shrineAccess())) { showLockedShrine(); return; }
  // Base: uploaded > file in assets/ > stand-in. Floating piece: uploaded > file in assets/ >
  // stand-in (only when the base is the stand-in too; an uploaded base on its own may be complete).
  // A shrine without its own models uses the altar's (if any) before its stand-in.
  const S = CONFIG.shrine;
  const baseUrls = shrine ? [uploaded.shrine?.url, S.url, uploaded.altar?.url, CONFIG.altar.url]
    : altar ? [uploaded.altar?.url, CONFIG.altar.url] : [uploaded.monument?.url, CONFIG.model.url];
  const floatUrls = shrine ? [uploaded.shrine_float?.url, S.floatUrl, uploaded.altar_float?.url, CONFIG.altar.floatUrl]
    : altar ? [uploaded.altar_float?.url, CONFIG.altar.floatUrl] : [uploaded.monument_float?.url, CONFIG.model.floatUrl];
  const memoryUrls = shrine ? [uploaded.shrine_memory?.url, S.memoryUrl, uploaded.memory?.url, CONFIG.memories.objectUrl]
    : [uploaded.memory?.url, CONFIG.memories.objectUrl];
  const [baseGltf, floatGltf, memoryGltf] = await Promise.all([loadFirst(baseUrls), loadFirst(floatUrls), loadFirst(memoryUrls)]);
  prepareMemoryTemplate(memoryGltf);
  const stand = shrine ? [placeholderShrineBase, placeholderShrineFloat]
    : altar ? [placeholderAltarBase, placeholderAltarFloat] : [placeholderMonumentBase, placeholderMonumentFloat];
  const base = baseGltf || stand[0]();
  const floating = floatGltf || (baseGltf ? null : stand[1]());
  addMonument(base, floating);
  modelsReady = true;
}

// A discussion just became a shrine (or stopped being one): swap its models, keeping where it's placed.
let modelsReady = false;
let swapping = false;
async function swapModels() {
  if (swapping) return;
  swapping = true;
  try {
    modelRoot.clear();
    memorySlots = [];
    mixer = null;
    Object.assign(floating, { pivot: null, rest: null, restBounds: null, materials: [], halo: null, mixer: null, lift: 0 });
    memoryTemplate = null;
    glowState.key = '';
    await loadModels();
    if (state.isShrine) setBanner('It’s a shrine now ✨', 'Enough people joined in: this discussion became a shrine.');
  } finally { swapping = false; }
}

function placeholderShrineBase() {
  const stone = new THREE.MeshStandardMaterial({ color: 0xece4d2, roughness: 0.7 });
  const gold = new THREE.MeshStandardMaterial({ color: 0xd8b25a, metalness: 0.8, roughness: 0.3 });
  const g = new THREE.Group();
  const step1 = new THREE.Mesh(new THREE.CylinderGeometry(1.25, 1.35, 0.22, 56), stone); step1.position.y = 0.11;
  const step2 = new THREE.Mesh(new THREE.CylinderGeometry(1.0, 1.08, 0.2, 56), stone); step2.position.y = 0.32;
  const top = new THREE.Mesh(new THREE.CylinderGeometry(0.85, 0.85, 0.12, 48), stone); top.position.y = 1.36;
  const band = new THREE.Mesh(new THREE.TorusGeometry(0.86, 0.035, 12, 64), gold); band.rotation.x = Math.PI / 2; band.position.y = 1.42;
  g.add(step1, step2, top, band);
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    const pillar = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.11, 0.9, 16), stone);
    pillar.position.set(Math.cos(a) * 0.68, 0.87, Math.sin(a) * 0.68);
    g.add(pillar);
  }
  g.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  return { scene: g, animations: [] };
}

function placeholderShrineFloat() {
  const crystal = new THREE.Mesh(new THREE.OctahedronGeometry(0.34, 0),
    new THREE.MeshStandardMaterial({ color: 0xfff1d6, emissive: 0xffffff, emissiveIntensity: 0.35, roughness: 0.15 }));
  crystal.scale.set(1, 1.6, 1);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.52, 0.03, 12, 72),
    new THREE.MeshStandardMaterial({ color: 0xd8b25a, metalness: 0.8, roughness: 0.3, emissive: 0xffffff, emissiveIntensity: 0.1 }));
  ring.rotation.x = Math.PI / 2.4;
  const g = new THREE.Group();
  g.add(crystal, ring);
  return { scene: g, animations: [] };
}

// The memory object: centred and scaled so its largest side is CONFIG.memories.objectSizeM.
function prepareMemoryTemplate(gltf) {
  if (!gltf) return;
  const model = gltf.scene;
  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3());
  const largest = Math.max(size.x, size.y, size.z) || 1;
  const holder = new THREE.Group();
  model.position.sub(box.getCenter(new THREE.Vector3()));
  holder.add(model);
  holder.scale.setScalar(CONFIG.memories.objectSizeM / largest);
  holder.traverse((o) => { if (o.isMesh) o.castShadow = true; });
  memoryTemplate = holder;
  memoryClips = gltf.animations || [];
}

function addMonument(gltf, floatGltf = null) {
  const model = gltf.scene;
  model.scale.setScalar(CONFIG.model.scale);
  model.traverse((o) => {
    if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; }
    if (/^Memory_\d+$/.test(o.name)) memorySlots[Number(o.name.split('_')[1])] = o;
  });
  modelRoot.add(model);

  // Sit the base on the ground (lowest point at y = 0). Measured with the monument unscaled.
  const keepScale = monument.scale.x;
  const keepYaw = monument.rotation.y;
  monument.scale.setScalar(1);
  monument.rotation.set(0, 0, 0);
  monument.updateMatrixWorld(true);
  let bounds = new THREE.Box3().setFromObject(model);
  model.position.y -= bounds.min.y;
  model.updateMatrixWorld(true);
  bounds = new THREE.Box3().setFromObject(model);

  // The floating piece: centred over the base, a little above its top.
  if (floatGltf) addFloatingPiece(floatGltf, bounds);
  modelBounds = bounds.clone();
  if (floating.rest) modelBounds.union(floating.restBounds);
  monument.scale.setScalar(keepScale);
  monument.rotation.y = keepYaw;

  // A discussion's altar is small (table-top): scale the whole thing, memories included.
  // The main monument's stand-in is scaled to about a person's height.
  const h = modelBounds.getSize(new THREE.Vector3()).y || 1;
  if (state.discussionId) { altarSize.base = relicHeight() / h; applyAltarSize(altarSize.factor, { save: false }); }
  else if (model.userData.placeholder) monument.scale.setScalar(CONFIG.model.placeholderHeightM / h);

  if (gltf.animations?.length) {
    mixer = new THREE.AnimationMixer(model);
    gltf.animations.forEach((clip) => mixer.clipAction(clip).play());
  }
  rebuildMemoryNodes({ glide: false });   // first real layout: no glide
  updateMonumentGlow();
}

// ---------------------------------------------------------------------------
// Floating piece: hovers above the base, bobbing and slowly turning, and glows: in the monument's
// top emotion colour once its glow is on (fading between colours on a tie), softly otherwise.
// ---------------------------------------------------------------------------
const floating = { lift: 0, liftSteps: 0, pivot: null, rest: null, restBounds: null, materials: [], halo: null, mixer: null, size: 1, colors: [] };

function addFloatingPiece(gltf, baseBounds) {
  const piece = gltf.scene;
  piece.scale.multiplyScalar(CONFIG.model.scale);
  piece.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(piece);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  piece.position.sub(center);                     // turn around its own middle
  const pivot = new THREE.Group();
  pivot.name = 'FloatingPiece';
  pivot.add(piece);
  const baseCenter = baseBounds.getCenter(new THREE.Vector3());
  const gap = Math.max(size.y * CONFIG.float.gapRatio, 0.02);
  pivot.position.set(baseCenter.x, baseBounds.max.y + gap + size.y / 2, baseCenter.z);
  modelRoot.add(pivot);

  // Its own copies of materials, so it can glow without changing anything else.
  floating.materials = [];
  piece.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = true;
    o.material = [].concat(o.material).map((m) => {
      const c = m.clone();
      if (c.emissive) { c.emissive = new THREE.Color(1, 1, 1); c.emissiveIntensity = 0; floating.materials.push(c); }
      return c;
    });
    if (o.material.length === 1) o.material = o.material[0];
  });

  // Soft glow around it.
  const halo = new THREE.Sprite(new THREE.SpriteMaterial({
    map: glowTexture(), color: new THREE.Color(CONFIG.float.idleColor), blending: THREE.AdditiveBlending,
    transparent: true, depthWrite: false, opacity: 0.5,
  }));
  halo.scale.setScalar(Math.max(size.x, size.y, size.z) * 2.2);
  halo.raycast = () => {};                        // taps go to the piece itself, not its glow
  pivot.add(halo);

  if (gltf.animations?.length) {
    floating.mixer = new THREE.AnimationMixer(piece);
    gltf.animations.forEach((clip) => floating.mixer.clipAction(clip).play());
  }
  floating.pivot = pivot;
  floating.halo = halo;
  floating.size = Math.max(size.x, size.y, size.z);
  floating.rest = pivot.position.clone();
  floating.restBounds = new THREE.Box3().setFromCenterAndSize(pivot.position.clone(), size.clone().multiplyScalar(1.05));
  floating.restBounds.max.y += size.y * CONFIG.float.bobRatio;   // sized without the rise: it rises above
}

const floatColor = new THREE.Color();
const floatColorB = new THREE.Color();
function animateFloating(t, dt) {
  if (!floating.pivot) return;
  const f = CONFIG.float;
  floating.mixer?.update(dt);
  // Rises a little with each memory that has an emotion / slider colour (1/5, 2/5, ... of the full
  // rise), and all the way once the glow is on (more than 4). Glides between heights.
  const liftTarget = floating.size * f.raiseRatio * floating.liftSteps;
  floating.lift += (liftTarget - floating.lift) * Math.min(1, dt / f.raiseSeconds);
  floating.pivot.position.y = floating.rest.y + floating.lift + Math.sin((t / f.bobSeconds) * Math.PI * 2) * floating.size * f.bobRatio;
  floating.pivot.rotation.y += dt * f.spinDegPerSec * DEG;

  // Colour: the top emotion colour(s), fading between them on a tie; idle colour otherwise.
  const colors = floating.colors.length ? floating.colors : [f.idleColor];
  const step = (t / f.colorFadeSeconds) % colors.length;
  const a = Math.floor(step);
  floatColor.set(colors[a]).lerp(floatColorB.set(colors[(a + 1) % colors.length]), THREE.MathUtils.smoothstep(step - a, 0.6, 1));
  const pulse = 0.75 + 0.25 * Math.sin(t * 1.2);
  const strength = floating.colors.length ? f.glowStrength : f.idleGlowStrength;
  for (const m of floating.materials) { m.emissive.copy(floatColor); m.emissiveIntensity = strength * pulse; }
  floating.halo.material.color.copy(floatColor);
  floating.halo.material.opacity = Math.min(1, strength * 0.9 * pulse);
}

function loadSound() {
  if (!CONFIG.sound.url) return;
  positionalSound = new THREE.PositionalAudio(listener);
  new THREE.AudioLoader().load(CONFIG.sound.url, (buffer) => {
    positionalSound.setBuffer(buffer);
    positionalSound.setLoop(CONFIG.sound.loop);
    positionalSound.setRefDistance(CONFIG.sound.refDistanceM);
    positionalSound.setVolume(CONFIG.sound.volume);
    if (state.started) positionalSound.play();
  }, undefined, (err) => console.warn('Sound failed to load', err));
  positionalSound.position.y = 1.5;
  monument.add(positionalSound);
}

// ---------------------------------------------------------------------------
// Memory nodes
// ---------------------------------------------------------------------------
const nodeGeometry = new THREE.SphereGeometry(1, 24, 16);
const tapGeometry = new THREE.SphereGeometry(1, 8, 6);
const tapMaterial = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false });
const nodeMaterials = {};
function nodeMaterial(hex) {
  if (!nodeMaterials[hex]) {
    const color = new THREE.Color(hex);
    nodeMaterials[hex] = new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 1.4, roughness: 0.3 });
  }
  return nodeMaterials[hex];
}

// A memory's colour: its emotion's colour (set by the team), else the colour for its format.
function memoryColor(memory) {
  const sc = memory.scale ? scaleInfo(memory.scale) : null;
  if (sc) return sc.color;
  const e = memory.emotion ? emotionInfo(memory.emotion) : null;
  if (e) return e.color;
  return CONFIG.memories.colors[memory.image_path ? 'photo' : memory.format] || '#ffffff';
}

// A copy of the Unreal memory object, tinted. If any material is named with "Emotion" or "Tint",
// only those parts take the colour; otherwise the whole object does.
function memoryObject(hex) {
  const copy = SkeletonUtils.clone(memoryTemplate);
  const color = new THREE.Color(hex);
  const meshes = [];
  copy.traverse((o) => { if (o.isMesh) meshes.push(o); });
  const named = (m) => /emotion|tint/i.test(m.name || '');
  const anyNamed = meshes.some((o) => [].concat(o.material).some(named));
  for (const mesh of meshes) {
    mesh.material = [].concat(mesh.material).map((m) => {
      if (anyNamed && !named(m)) return m;
      const c = m.clone();
      if (c.color) c.color.copy(color);
      if (c.emissive) { c.emissive.copy(color); c.emissiveIntensity = Math.max(c.emissiveIntensity || 0, 0.8); }
      return c;
    });
    if (mesh.material.length === 1) mesh.material = mesh.material[0];
  }
  if (memoryClips.length) {
    const m = new THREE.AnimationMixer(copy);
    memoryClips.forEach((clip) => m.clipAction(clip).play());
    m.setTime(Math.random() * 5);   // so they don't all move in sync
    memoryMixers.push(m);
  }
  return copy;
}
const tapTargets = [];

// ---------------------------------------------------------------------------
// Monument glow: once more than 4 of its memories have an emotion (or a slider colour, for an
// altar), the monument gets a soft aura and rays radiating out from it in the most-picked colour.
// A tie shows all the tied colours, alternating between the rays. (Emoji reactions don't change
// the monument; they make the most-reacted memories shine brighter instead, see below.)
// ---------------------------------------------------------------------------
const glowState = { key: '', rays: null, aura: null };

function gradientTexture(width, height, along) {
  // Bright at one end fading to nothing at the other, with soft sides.
  const c = document.createElement('canvas');
  c.width = width; c.height = height;
  const g = c.getContext('2d');
  const img = g.createImageData(width, height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const t = along === 'x' ? x / (width - 1) : 1 - y / (height - 1);          // 0 at the bright end
      const side = along === 'x' ? (y / (height - 1)) * 2 - 1 : (x / (width - 1)) * 2 - 1;
      const a = Math.pow(1 - t, 1.6) * Math.exp(-side * side * 4);
      const i = (y * width + x) * 4;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = 255;
      img.data[i + 3] = Math.round(a * 255);
    }
  }
  g.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
let rayTex = null;

function glowMaterial(map, hex, opacity) {
  return new THREE.MeshBasicMaterial({
    map, color: new THREE.Color(hex), transparent: true, opacity, blending: THREE.AdditiveBlending,
    depthWrite: false, side: THREE.DoubleSide,
  });
}

/** Two crossed planes, so a ray still shows when seen edge-on. */
function crossedPlanes(geometry, material) {
  const g = new THREE.Group();
  const a = new THREE.Mesh(geometry, material);
  const b = new THREE.Mesh(geometry, material);
  b.rotation[geometry.userData.crossAxis] = Math.PI / 2;
  g.add(a, b);
  return g;
}

/** The colour(s) with the highest count, once the total passes the threshold. */
function topColors(counts, colorOf, threshold) {
  const entries = Object.entries(counts).filter(([, n]) => n > 0);
  const total = entries.reduce((sum, [, n]) => sum + n, 0);
  if (total < threshold || !entries.length) return [];
  const best = Math.max(...entries.map(([, n]) => n));
  return entries.filter(([, n]) => n === best).map(([k]) => colorOf(k)).filter(Boolean);
}

/** Memories with a feeling needed for the glow (team settings): main monuments, or altars and shrines. */
function glowAfter() {
  const s = state.settings || {};
  return Math.max(1, (state.discussionId ? s.altar_glow_after : s.monument_glow_after) ?? CONFIG.glow.minFeelingMemories);
}
/** How tall a discussion's relic is: a shrine is a bit bigger than an altar. */
function relicHeight() { return state.isShrine ? CONFIG.shrine.heightM : CONFIG.altar.heightM; }
const relicWord = () => (state.isShrine ? 'shrine' : 'altar');

function updateMonumentGlow() {
  const cfg = CONFIG.glow;
  // Count feelings: emotions on the main monument, slider steps on an altar.
  const feelings = {};
  for (const m of state.memories) {
    const key = m.scale ? `s${m.scale}` : m.emotion ? `e${m.emotion}` : null;
    if (key) feelings[key] = (feelings[key] || 0) + 1;
  }
  const feelingColor = (k) => (k[0] === 's' ? scaleInfo(Number(k.slice(1)))?.color : emotionInfo(k.slice(1))?.color);
  const needed = glowAfter();
  const emotionColors = cfg.enabled ? topColors(feelings, feelingColor, needed) : [];

  floating.colors = emotionColors;
  // The floating piece rises a step for each memory with a feeling, fully up once the glow is on.
  const feelingCount = Object.values(feelings).reduce((a, b) => a + b, 0);
  floating.liftSteps = emotionColors.length ? 1 : Math.min(feelingCount / needed, 1);
  const size = modelBounds.getSize(new THREE.Vector3());
  const key = `${emotionColors.join()}|${size.toArray().map((v) => v.toFixed(2)).join()}`;
  if (key === glowState.key) return;
  glowState.key = key;
  glowRoot.clear();
  glowState.rays = glowState.aura = null;
  const wide = Math.max(size.x, size.z, size.y * 0.6);

  if (emotionColors.length) {
    // Soft aura behind the monument.
    const aura = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glowTexture(), color: new THREE.Color(emotionColors[0]), blending: THREE.AdditiveBlending,
      transparent: true, depthWrite: false, opacity: cfg.strength * 0.6,
    }));
    aura.scale.setScalar(Math.max(size.y, wide) * 1.7);
    aura.position.y = floating.rest ? floating.rest.y : size.y * 0.5;
    glowRoot.add(aura);
    glowState.aura = aura;

    // Rays radiating out from the middle of the monument, alternating the tied colours.
    rayTex ||= gradientTexture(256, 32, 'x');
    const length = wide * 1.3;
    const geo = new THREE.PlaneGeometry(length, wide * 0.14).translate(length / 2, 0, 0);
    geo.userData.crossAxis = 'x';
    const rays = new THREE.Group();
    rays.position.y = floating.rest ? floating.rest.y : size.y * 0.55;   // radiate from the floating piece
    for (let i = 0; i < cfg.rayCount; i++) {
      const ray = crossedPlanes(geo, glowMaterial(rayTex, emotionColors[i % emotionColors.length], cfg.strength));
      ray.rotation.y = (i / cfg.rayCount) * Math.PI * 2;
      ray.rotation.z = ((i % 3) - 1) * 0.35;           // some up, some level, some down: a burst
      ray.userData.phase = i * 1.7;
      rays.add(ray);
    }
    glowRoot.add(rays);
    glowState.rays = rays;
  }

}

/** Slow turning and gentle shimmer, every frame. */
function animateGlow(t, dt) {
  const strength = CONFIG.glow.strength;
  if (glowState.rays) {
    glowState.rays.rotation.y += dt * 0.06;
    for (const ray of glowState.rays.children) {
      ray.children[0].material.opacity = strength * (0.7 + 0.3 * Math.sin(t * 0.8 + ray.userData.phase));
    }
  }
  if (glowState.aura) glowState.aura.material.opacity = strength * (0.5 + 0.15 * Math.sin(t * 0.6));
  // Rays and aura move with the floating piece.
  if (floating.pivot) {
    if (glowState.rays) glowState.rays.position.y = floating.pivot.position.y;
    if (glowState.aura) glowState.aura.position.y = floating.pivot.position.y;
  }
}

// ---------------------------------------------------------------------------
// Where memories go, and how they drift
//
// Memories on Memory_0, Memory_1... sockets in the model sit on those sockets.
// The rest are spread evenly around the monument in height bands ("layers"):
//  - every layer gets at least two memories, so no layer is lopsided (one layer until there are
//    four memories, then two, and so on up to what the monument's height allows);
//  - memories take turns between layers, and inside a layer they're spaced exactly evenly
//    (two opposite each other, three a third of a turn apart, ...);
//  - each layer turns together very slowly, neighbouring layers in opposite directions, while each
//    memory gently rises and sinks;
//  - when memories are added or removed the others glide to their new places.
// ---------------------------------------------------------------------------
function maxLayersForModel() {
  const size = modelBounds.getSize(new THREE.Vector3());
  return Math.max(1, Math.min(CONFIG.memories.maxLayers, Math.round(size.y / CONFIG.memories.layerSpacingM)));
}

/** Layout of the rank-th free (not on a socket) memory out of `count`. */
function memoryLayout(rank, count) {
  const size = modelBounds.getSize(new THREE.Vector3());
  const layers = Math.max(1, Math.min(maxLayersForModel(), Math.floor(count / 2)));
  const layer = rank % layers;
  const inLayer = Math.ceil((count - layer) / layers);          // how many share this layer
  const k = Math.floor(rank / layers);                           // position within the layer
  const low = CONFIG.memories.lowestM;
  const high = Math.max(low, size.y - 0.2);
  const height = layers === 1 ? Math.min((low + high) / 2, low + 0.6) : low + (high - low) * (layer / (layers - 1));
  // Layers start a little turned from each other so memories don't line up vertically.
  const angle = (layer * Math.PI) / layers / Math.max(1, inLayer) * 2 + (k * Math.PI * 2) / inLayer;
  const radius = Math.max(size.x, size.z) / 2 + 0.45 + layer * 0.08;
  return { layers, layer, angle, height, radius };
}

function seededRandom(seed) {
  // mulberry32, with the seed mixed first so neighbouring ids get unrelated patterns
  let x = Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) >>> 0;
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35) >>> 0;
  return () => {
    x = (x + 0x6d2b79f5) >>> 0;
    let t = Math.imul(x ^ (x >>> 15), 1 | x);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Firefly movement: each memory wanders on its own slow, meandering path around its own spot
// (a mix of a few very slow waves on every axis, different for every memory), and slowly glows
// brighter and dimmer. The spots stay spread evenly, so they don't bunch up, and nothing moves in
// unison. The pattern comes from the memory's id, so it's the same for everyone.
function fireflyFor(memory, layout, spacing) {
  const f = CONFIG.memories.firefly;
  const rnd = seededRandom(Number(memory.id) || 1);
  const waves = () => [0, 1, 2].map(() => ({
    freq: (0.012 + rnd() * 0.035) * f.speed * Math.PI * 2,   // one cycle every ~20-80 s at speed 1
    phase: rnd() * Math.PI * 2,
    weight: 0.5 + rnd(),
  }));
  const size = modelBounds.getSize(new THREE.Vector3());
  // Wander sideways at most about a fifth of the gap to the neighbours, so they keep their distance.
  const maxAngle = Math.min(f.wanderDeg * DEG, spacing * 0.22);
  return {
    home: { angle: layout.angle, radius: layout.radius, y: layout.height },
    angle: waves(), radius: waves(), y: waves(),
    maxAngle,
    rangeR: f.wanderRadiusM,
    rangeY: f.wanderHeightM,
    minY: 0.3,
    maxY: Math.max(size.y + 0.4, layout.height),
    pulse: { period: f.pulseSeconds[0] + rnd() * (f.pulseSeconds[1] - f.pulseSeconds[0]), phase: rnd() * Math.PI * 2 },
  };
}

/** Smooth wandering value between about -1 and 1. */
function wander(ws, t) {
  let sum = 0, total = 0;
  for (const w of ws) { sum += Math.sin(t * w.freq + w.phase) * w.weight; total += w.weight; }
  return sum / total * 1.6;
}

function fireflyPosition(o, t, target) {
  const a = o.home.angle + THREE.MathUtils.clamp(wander(o.angle, t), -1, 1) * o.maxAngle;
  const r = Math.max(0.3, o.home.radius + wander(o.radius, t) * o.rangeR);
  const y = THREE.MathUtils.clamp(o.home.y + wander(o.y, t) * o.rangeY, o.minY, o.maxY);
  return target.set(Math.cos(a) * r, y, Math.sin(a) * r);
}

/** 0..1 glow, never fully dark (so memories stay visible and tappable). */
function fireflyGlow(o, t) {
  const f = CONFIG.memories.firefly;
  const s = 0.5 + 0.5 * Math.sin((t / o.pulse.period) * Math.PI * 2 + o.pulse.phase);
  return f.minGlow + (1 - f.minGlow) * s * s;
}

let glowTex = null;
function glowTexture() {
  if (glowTex) return glowTex;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.18, 'rgba(255,255,255,0.75)');
  grad.addColorStop(0.45, 'rgba(255,255,255,0.22)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  glowTex = new THREE.CanvasTexture(c);
  glowTex.colorSpace = THREE.SRGBColorSpace;
  return glowTex;
}

const GLIDE_SECONDS = 4;
const glideTmp = new THREE.Vector3();
function moveMemories(t) {
  for (const node of nodesRoot.children) {
    const o = node.userData.firefly;
    if (!o) continue;                                            // on a socket: stays put
    if (CONFIG.memories.firefly.enabled) fireflyPosition(o, t, glideTmp);
    else glideTmp.set(Math.cos(o.home.angle) * o.home.radius, o.home.y, Math.sin(o.home.angle) * o.home.radius);
    const g = node.userData.glideFrom;
    if (g) {
      if (node.userData.glideStart == null) node.userData.glideStart = t;
      const p = THREE.MathUtils.clamp((t - node.userData.glideStart) / GLIDE_SECONDS, 0, 1);
      const ease = p * p * (3 - 2 * p);
      glideTmp.lerpVectors(g, glideTmp, ease);
      if (p >= 1) node.userData.glideFrom = null;
    }
    node.position.copy(glideTmp);
  }
}

// The memories with the most emoji reactions (2 by default) shine brighter than the rest:
// a bigger, stronger glow and a brighter core, in their own colour.
function updateHighlights() {
  const h = CONFIG.memories.firefly.highlight;
  const total = (m) => Object.values(m.reactions || {}).reduce((a, b) => a + b, 0);
  const top = new Set(
    state.memories.filter((m) => total(m) > 0)
      .sort((a, b) => total(b) - total(a) || (a.slot_index ?? 0) - (b.slot_index ?? 0))
      .slice(0, h.count)
      .map((m) => m.id)
  );
  for (const node of nodesRoot.children) {
    const on = top.has(node.userData.memoryId);
    node.userData.highlight = on;
    const core = node.children[0];
    const base = core.userData.baseScale ?? (core.userData.baseScale = core.scale.x);
    core.scale.setScalar(base * (on ? h.coreScale : 1));
    const halo = node.children[2];
    if (halo) halo.scale.setScalar(CONFIG.memories.firefly.glowSizeM * (on ? h.glowScale : 1));
  }
}

function rebuildMemoryNodes({ glide = true } = {}) {
  monument.updateMatrixWorld(true);
  // Remember where each memory is now, so it can glide to its new place.
  const previous = new Map(nodesRoot.children.map((n) => [n.userData.memoryId, n.position.clone()]));
  nodesRoot.clear();
  tapTargets.length = 0;
  memoryMixers.length = 0;

  const sockets = memorySlots.filter(Boolean);
  const ordered = [...state.memories].sort((a, b) => (a.slot_index ?? 0) - (b.slot_index ?? 0));
  const free = ordered.slice(sockets.length);

  ordered.forEach((memory, index) => {
    const node = new THREE.Group();
    node.userData.memoryId = memory.id;
    if (index < sockets.length) {
      sockets[index].getWorldPosition(node.position);
      monument.worldToLocal(node.position);
    } else {
      const layout = memoryLayout(index - sockets.length, free.length);
      const sharing = Math.ceil((free.length - layout.layer) / layout.layers);   // memories in this layer
      node.userData.firefly = fireflyFor(memory, layout, (Math.PI * 2) / Math.max(1, sharing));
      fireflyPosition(node.userData.firefly, clock.elapsedTime, node.position);
      const before = previous.get(memory.id);
      if (glide && before && before.distanceTo(node.position) > 0.05) node.userData.glideFrom = before;
    }

    const hex = memoryColor(memory);
    let visual;
    if (memoryTemplate) {
      visual = memoryObject(hex);
    } else {
      // Its own material, so each firefly can glow on its own rhythm.
      visual = new THREE.Mesh(nodeGeometry, nodeMaterial(hex).clone());
      visual.scale.setScalar(CONFIG.memories.nodeRadiusM);
    }
    node.add(visual);

    const tap = new THREE.Mesh(tapGeometry, tapMaterial);
    tap.userData.memory = memory;
    node.add(tap);
    tapTargets.push(tap);

    // Soft glow around it, in its colour.
    const halo = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glowTexture(), color: new THREE.Color(hex), blending: THREE.AdditiveBlending,
      transparent: true, depthWrite: false, opacity: 0.9,
    }));
    halo.scale.setScalar(CONFIG.memories.firefly.glowSizeM);
    halo.renderOrder = 2;
    node.add(halo);

    node.userData.phase = Math.random() * Math.PI * 2;
    nodesRoot.add(node);
  });
  $('memory-count').textContent = state.memories.length ? `(${state.memories.length})` : '';
  updateHighlights();
}

// Open a memory with a Report button. 3 reports hide it for the owner's review.
function openMemory(memory) {
  markOpened(memory);   // no longer "new" for this viewer
  openReader(memory, {
    reactions: 'interactive',
    onReport: async (m) => {
      const status = await reportMemory(m.id);
      if (status === 'pending') {
        // Enough reports: it's hidden now. Remove it from this screen right away.
        state.memories = state.memories.filter((x) => x.id !== m.id);
        rebuildMemoryNodes();
        setTimeout(closeReader, 1500);
      }
    },
  });
}

// Tap a memory to read it. This runs on "click" (after the finger lifts), not on finger-up:
// opening on finger-up put the reader under the finger just before the phone's own click
// arrived, and that click closed it again, so only a long press worked.
const raycaster = new THREE.Raycaster();
let pointerDown = null;
canvas.addEventListener('pointerdown', (e) => { pointerDown = { x: e.clientX, y: e.clientY }; });
canvas.addEventListener('click', (e) => {
  // A drag (looking around in the preview) isn't a tap.
  if (pointerDown && Math.hypot(e.clientX - pointerDown.x, e.clientY - pointerDown.y) > 12) return;
  const ndc = new THREE.Vector2((e.clientX / window.innerWidth) * 2 - 1, -(e.clientY / window.innerHeight) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  tapScene();
});

/** After the ray is set: open a memory if one was hit, else the topic if a discussion's altar was hit. */
function tapScene() {
  if (!monument.visible) return;
  const hit = raycaster.intersectObjects(tapTargets, false)[0];
  if (hit) { openMemory(hit.object.userData.memory); return; }
  if (state.discussion && raycaster.intersectObject(modelRoot, true).length) openTopic();
}

function openTopic() {
  const d = state.discussion;
  if (!d) return;
  const actions = [];
  if (state.settings?.allow_discussion_memories !== false) actions.push({ label: 'Add a memory', href: `add.html?d=${d.id}`, primary: true });
  actions.push({ label: 'All discussions', href: 'discuss.html' });
  openInfo({ kicker: 'Discussion', title: d.title, text: d.topic, actions });
}

// ---------------------------------------------------------------------------
// Memories list
// ---------------------------------------------------------------------------
// "New" memories: added since your last visit to this monument or altar (on a first visit, the
// last 3 days), and not opened yet. Kept on this device only. The visit's starting point is kept
// for the tab's session, so a reload doesn't clear the marks.
const FIRST_VISIT_DAYS = 3;
function placeKey() {
  return state.discussionId ? `d${state.discussionId}` : `m${state.statue?.id ?? state.monumentId ?? ''}`;
}
function seenInfo() {
  const key = placeKey();
  let since = null;
  try { since = sessionStorage.getItem(`memoryspace.since.${key}`); } catch {}
  if (!since) {
    let last = null;
    try { last = localStorage.getItem(`memoryspace.lastVisit.${key}`); } catch {}
    since = last || new Date(Date.now() - FIRST_VISIT_DAYS * 86400000).toISOString();
    try {
      sessionStorage.setItem(`memoryspace.since.${key}`, since);
      localStorage.setItem(`memoryspace.lastVisit.${key}`, new Date().toISOString());
    } catch {}
  }
  let opened = [];
  try { opened = JSON.parse(localStorage.getItem('memoryspace.opened') || '[]'); } catch {}
  return { since, opened: new Set(opened) };
}
function isNewMemory(memory, info = seenInfo()) {
  return memory.created_at > info.since && !info.opened.has(memory.id);
}
function markOpened(memory) {
  try {
    const list = JSON.parse(localStorage.getItem('memoryspace.opened') || '[]').filter((id) => id !== memory.id);
    list.push(memory.id);
    localStorage.setItem('memoryspace.opened', JSON.stringify(list.slice(-1000)));
  } catch {}
  updateListDot();
}
/** Mark every memory here as read: nothing added before now counts as new. */
function markAllRead() {
  const key = placeKey();
  const now = new Date().toISOString();
  try {
    sessionStorage.setItem(`memoryspace.since.${key}`, now);
    localStorage.setItem(`memoryspace.lastVisit.${key}`, now);
  } catch {}
  updateListDot();
}

/** A dot on the Memories button when there are new ones. */
function updateListDot() {
  const info = seenInfo();
  const n = state.memories.filter((m) => isNewMemory(m, info)).length;
  const btn = $('list-button');
  btn.dataset.new = n ? String(n) : '';
  btn.classList.toggle('has-new', n > 0);
  btn.setAttribute('aria-label', n ? `Memories (${n} new)` : 'Memories');
}

let listSort = 'recent';
try { listSort = localStorage.getItem('memoryspace.listSort') || 'recent'; } catch {}
const SORTS = {
  recent: ['Most recent first', (a, b) => (b.created_at || '').localeCompare(a.created_at || '')],
  oldest: ['Oldest first', (a, b) => (a.created_at || '').localeCompare(b.created_at || '')],
  reactions: ['Most reactions', (a, b) => {
    const t = (m) => Object.values(m.reactions || {}).reduce((x, y) => x + y, 0);
    return t(b) - t(a) || (b.created_at || '').localeCompare(a.created_at || '');
  }],
};

$('list-button').addEventListener('click', () => {
  let info = seenInfo();
  const overlay = document.createElement('div');
  overlay.className = 'reader-overlay';
  const panel = document.createElement('div');
  panel.className = 'reader memory-list';
  const heading = document.createElement('h2');
  const fresh = state.memories.filter((m) => isNewMemory(m, info)).length;
  heading.textContent = `Memories (${state.memories.length})`;
  const freshPill = Object.assign(document.createElement('span'), { className: 'new-pill', textContent: `${fresh} new` });
  if (fresh) heading.append(' ', freshPill);
  panel.appendChild(heading);
  if (!state.memories.length) {
    const p = document.createElement('p');
    p.className = 'muted';
    p.textContent = 'No memories yet. Be the first: tap Add a memory.';
    panel.appendChild(p);
  } else {
    const label = document.createElement('label');
    label.className = 'small muted list-sort';
    label.textContent = 'Sort ';
    const select = document.createElement('select');
    select.setAttribute('aria-label', 'Sort memories');
    for (const [key, [name]] of Object.entries(SORTS)) select.add(new Option(name, key, false, key === listSort));
    label.appendChild(select);
    const tools = document.createElement('div');
    tools.className = 'list-tools';
    tools.appendChild(label);
    if (fresh) {
      const readAll = document.createElement('button');
      readAll.type = 'button';
      readAll.className = 'link-button small';
      readAll.textContent = 'Mark all as read';
      readAll.addEventListener('click', () => {
        markAllRead();
        info = seenInfo();
        freshPill.remove();
        readAll.remove();
        render();
      });
      tools.appendChild(readAll);
    }
    panel.appendChild(tools);
    select.addEventListener('change', () => {
      listSort = select.value;
      try { localStorage.setItem('memoryspace.listSort', listSort); } catch {}
      render();
    });
  }
  const rows = document.createElement('div');
  panel.appendChild(rows);

  function render() {
    rows.replaceChildren();
    [...state.memories].sort((SORTS[listSort] || SORTS.recent)[1]).forEach((memory) => {
      const isNew = isNewMemory(memory, info);
      const row = document.createElement('button');
      row.className = `block memory-list-row${isNew ? ' is-new' : ''}`;
      const t = document.createElement('span');
      t.className = 'memory-list-title';
      t.textContent = memory.title || 'Untitled memory';
      if (isNew) t.prepend(Object.assign(document.createElement('span'), { className: 'new-pill', textContent: 'New' }), ' ');
      const m = document.createElement('span');
      m.className = 'small muted';
      m.append(memory.author_name || 'Anonymous');
      if (memory.badge) m.append(' ', badgeTag(memory.badge, memory.badge_title, memory.badge_title_inline !== false));
      m.append(`${memory.image_path ? ' · photo' : ''} · ${formatDate(memory.created_at)}`);
      const feeling = feelingTag(memory);
      row.append(...[feeling, t, m].filter(Boolean));
      row.addEventListener('click', () => { overlay.remove(); openMemory(memory); });
      rows.appendChild(row);
    });
  }
  render();
  overlay.appendChild(panel);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
  document.body.appendChild(overlay);
});

// ---------------------------------------------------------------------------
// Data: statue location + memories, refreshed regularly
// ---------------------------------------------------------------------------
async function refresh() {
  if (!isConfigured()) return;
  try {
    const d = state.discussionId;
    const [placeOrList, emotions, scales, settings] = await Promise.all([
      d ? fetchDiscussion(d) : fetchMonuments().then(withSpots),
      fetchEmotions({ fresh: true }).catch(() => []),
      fetchScaleColors({ fresh: true }).catch(() => []),
      fetchSettings({ fresh: true }),
    ]);
    const place = d ? placeOrList : chooseMonument(placeOrList);
    const memories = await fetchMemories(d, d ? null : place?.id);
    const glowSettingsChanged = state.settings && (state.settings.monument_glow_after !== settings.monument_glow_after
      || state.settings.altar_glow_after !== settings.altar_glow_after);
    state.settings = settings;
    if (glowSettingsChanged) updateMonumentGlow();
    state.memoryCount = memories.length;
    if (d && modelsReady && (memories.length >= (settings.pin_after_memories ?? 10)) !== Boolean(state.isShrine)) swapModels();
    if (d) {
      state.discussion = place && place.status === 'approved' ? place : null;
      // A pinned discussion behaves like a small monument at its spot.
      state.statue = state.discussion
        ? { id: d, mounted: state.discussion.latitude != null, latitude: state.discussion.latitude, longitude: state.discussion.longitude,
            heading_deg: 0, indoor: state.discussion.indoor, location_hint: '' }
        : null;
      showDiscussionStart();
    } else {
      $('hud-add').hidden = settings.allow_main_memories === false || !place;
      if (place) $('hud-add').href = `add.html?m=${place.id}`;
      showMonumentStart(place);
      // The team can hide the main monument everywhere (Site settings on the team page).
      state.statue = place && !settings.main_monument_visible ? { ...place, mounted: false } : place;
    }
    const statue = state.statue;

    const emotionKey = emotions.map((e) => e.key + e.color).join() + scales.map((x) => x.color).join();
    const changed = memories.length !== state.memories.length
      || emotionKey !== state.emotionKey
      || memories.some((m, i) => m.id !== state.memories[i]?.id || m.title !== state.memories[i]?.title
        || m.emotion !== state.memories[i]?.emotion || m.scale !== state.memories[i]?.scale);
    state.emotionKey = emotionKey;
    state.memories = memories;
    updateListDot();
    if (changed) rebuildMemoryNodes();
    updateMonumentGlow();   // picks up colour changes too
    updateHighlights();     // reactions change without rebuilding the memories

    // Which way the monument faces (owner sets this on the owner page): 0 = faces north.
    // glTF models face +Z, and +Z is south in this world, hence the half turn.
    const heading = (statue?.heading_deg || 0) + CONFIG.model.headingOffsetDeg;
    state.statueYaw = Math.PI - heading * DEG;
    if (state.placeMode === 'spot') monument.rotation.y = state.statueYaw + (state.xr ? xr.alpha : 0);
  } catch (err) {
    console.warn('Refresh failed', err);
  }
}

// ---------------------------------------------------------------------------
// Add a memory without leaving the viewer: the add page opens in a panel over the camera view, so
// a placed relic (or the AR session) stays exactly where it is. When the memory is added, the
// panel closes and the new light appears.
// ---------------------------------------------------------------------------
function openAddSheet() {
  const href = $('hud-add').getAttribute('href') || 'add.html';
  const frame = $('add-sheet-frame');
  frame.src = `${href}${href.includes('?') ? '&' : '?'}embed=1`;
  $('add-sheet-title').textContent = state.discussionId
    ? 'The relic stays where you placed it.'
    : 'The monument stays right here.';
  $('add-sheet').hidden = false;
  document.body.classList.add('sheet-open');
}
function closeAddSheet() {
  $('add-sheet').hidden = true;
  $('add-sheet-frame').src = 'about:blank';
  document.body.classList.remove('sheet-open');
}
$('hud-add').addEventListener('click', (e) => {
  e.preventDefault();
  openAddSheet();
});
$('add-sheet-close').addEventListener('click', closeAddSheet);
window.addEventListener('message', (e) => {
  if (e.origin !== location.origin || !e.data?.type) return;
  if (e.data.type === 'memoryspace:added') {
    refresh();                                                  // the new light appears right away
    if (e.data.unlockedShrines) celebrateShrines({ signedIn: Boolean(visit.user), discussionId: state.discussionId });
  }
  if (e.data.type === 'memoryspace:close') closeAddSheet();
});

// ---------------------------------------------------------------------------
// Connection points: signed-in visitors get points for looking at a main monument or a pinned shrine
// through the camera at its spot (5 seconds in view). The server checks the place and the 7-day wait.
// ---------------------------------------------------------------------------
const visit = { seen: 0, asked: new Set(), user: undefined, busy: false };
currentUser().then((u) => { visit.user = u; }).catch(() => { visit.user = null; });

function visitPlace() {
  if (!state.started || state.demo || state.placeMode !== 'spot' || !state.statue?.mounted) return null;
  if (state.discussionId) return state.isShrine ? { type: 'shrine', id: state.discussionId } : null;
  return { type: 'monument', id: state.statue.id };
}

function watchForVisit(dt) {
  const place = visitPlace();
  if (!place || visit.busy || !state.user || !monument.visible || !inView()) { visit.seen = 0; return; }
  const key = `${place.type}:${place.id}`;
  if (visit.asked.has(key)) return;
  const d = distanceMeters(state.user.lat, state.user.lon, state.statue.latitude, state.statue.longitude);
  if (d > 75 + Math.min(state.user.accuracy || 0, 50)) { visit.seen = 0; return; }
  visit.seen += dt;
  if (visit.seen < 5) return;
  visit.asked.add(key);
  if (!visit.user) {
    showPointsToast('✨ Sign in to collect connection points for visiting.', 'login.html?next=account.html');
    return;
  }
  visit.busy = true;
  awardVisit(place.type, place.id, state.user)
    .then((r) => {
      if (r.awarded) showPointsToast(`✨ +${r.points} connection points · ${r.total} to spend`, 'account.html#points');
      else if (r.reason === 'soon') showPointsToast(`✨ Visit points again from ${new Date(r.next_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`, 'account.html#points');
    })
    .catch((err) => console.warn('Connection points', err))
    .finally(() => { visit.busy = false; });
}

// Is the monument on screen (being looked at), not just nearby?
const viewFrustum = new THREE.Frustum();
const viewMatrix = new THREE.Matrix4();
const viewBox = new THREE.Box3();
function inView() {
  const cam = state.xr ? renderer.xr.getCamera() : camera;
  cam.updateMatrixWorld();
  viewMatrix.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
  viewFrustum.setFromProjectionMatrix(viewMatrix);
  viewBox.setFromObject(modelRoot);
  return !viewBox.isEmpty() && viewFrustum.intersectsBox(viewBox);
}

function showPointsToast(text, href) {
  const t = document.createElement('a');
  t.className = 'points-toast';
  t.textContent = text;
  t.href = href;
  t.target = state.xr ? '_self' : '_blank';
  document.body.appendChild(t);
  setTimeout(() => t.classList.add('gone'), 5000);
  setTimeout(() => t.remove(), 5600);
}

// ---------------------------------------------------------------------------
// Share: QR codes and links for this monument or discussion
// ---------------------------------------------------------------------------
function openShare() {
  const here = (q) => new URL(q, location.href).href;
  if (state.discussionId) {
    const d = state.discussion;
    openShareSheet({
      title: d?.title || 'Discussion',
      intro: 'Anyone can open this altar from the QR code or link: at its spot if it’s pinned, or on a table near them.',
      items: [
        { url: here(`view.html?d=${state.discussionId}`), label: 'Open the altar' },
        { url: here(`add.html?d=${state.discussionId}`), label: 'Add a memory' },
      ],
    });
    return;
  }
  const id = state.statue?.id;
  const m = id ? `?m=${id}` : '';
  openShareSheet({
    title: state.statue?.title || 'Memory Space',
    intro: 'Print the QR codes at the monument, or send the links.',
    items: [
      { url: here(`view.html${m}`), label: 'See the monument' },
      { url: here(`add.html${m}`), label: 'Add a memory' },
    ],
  });
}
$('share-button').addEventListener('click', openShare);
$('start-share').addEventListener('click', openShare);

// ---------------------------------------------------------------------------
// Several main monuments: which one this page shows
// ---------------------------------------------------------------------------
// A monument's exact spot, hint and address only come once you're in its city (the team set how
// close counts). Until then visitors see just the city. Asked again every few minutes, or after
// moving about a kilometre.
const spots = { at: 0, lat: null, lon: null, team: false, list: [] };
async function withSpots(list) {
  const here = state.user || startFix;
  const moved = here && (spots.lat == null || distanceMeters(here.lat, here.lon, spots.lat, spots.lon) > 1000);
  const due = Date.now() - spots.at > 3 * 60 * 1000 || moved || spots.team !== state.isTeam;
  if ((here || state.isTeam) && due) {
    try {
      spots.list = await fetchMonumentSpots(here?.lat ?? null, here?.lon ?? null, here?.accuracy ?? null);
      Object.assign(spots, { at: Date.now(), lat: here?.lat ?? null, lon: here?.lon ?? null, team: state.isTeam });
    } catch { /* keep what we had */ }
  }
  const byId = Object.fromEntries(spots.list.map((s) => [s.id, s]));
  return list.map((m) => {
    const s = byId[m.id];
    return s ? { ...m, latitude: s.latitude, longitude: s.longitude, location_hint: s.location_hint, address: s.address }
      : { ...m, latitude: m._draft ? m.latitude ?? null : null, longitude: m._draft ? m.longitude ?? null : null, location_hint: '', address: '' };
  });
}

// Before Start: if the browser already allows location, one quiet reading, so the start screen can
// show the address to people who are already in the city.
let startFix = null;
navigator.permissions?.query({ name: 'geolocation' }).then((p) => {
  if (p.state !== 'granted') return;
  navigator.geolocation.getCurrentPosition((pos) => {
    startFix = { lat: pos.coords.latitude, lon: pos.coords.longitude, accuracy: pos.coords.accuracy };
    refresh();
  }, () => {}, { maximumAge: 60000, timeout: 15000 });
}).catch(() => {});

/** "In Los Angeles" or, once you're there, the address. */
function placeLine(m) {
  if (!m) return '';
  if (m.latitude != null && (m.address || m.location_hint)) {
    return [[m.address, m.city].filter(Boolean).join(', '), m.location_hint].filter(Boolean).join(' · ');
  }
  return m.city ? `In ${m.city}` : '';
}

/** Picks the monument for this page (and keeps it): ?m=, else the nearest mounted one, else the first. */
function chooseMonument(list) {
  state.monuments = list.filter((m) => m.mounted || state.isTeam);
  if (!state.monumentId || !list.some((m) => m.id === state.monumentId)) {
    const mounted = list.filter((m) => m.mounted && m.latitude != null);
    let pick = mounted[0] || list[0];
    if (state.user && mounted.length > 1) {
      pick = mounted.reduce((best, m) => (distanceMeters(state.user.lat, state.user.lon, m.latitude, m.longitude)
        < distanceMeters(state.user.lat, state.user.lon, best.latitude, best.longitude) ? m : best));
    }
    // Keep it once the person has started looking (don't swap monuments under them).
    if (state.started || state.user) state.monumentId = pick?.id ?? null;
    return pick || null;
  }
  return list.find((m) => m.id === state.monumentId);
}

/** Start screen title and, when there are several monuments, a list to switch between them. */
function showMonumentStart(current) {
  if (current?.title) $('start-heading').textContent = `See ${current.title}`;
  const where = $('start-place');
  const line = placeLine(current);
  where.textContent = line ? `📍 ${line}` : '';
  where.hidden = !line;
  $('start-place-note').hidden = !(current?.city && current.latitude == null && current.mounted);
  if (!$('start-place-note').hidden) $('start-place-note').textContent = `Its address shows once you’re in ${current.city}.`;
  // Several monuments: a link to the Monuments page to pick another.
  $('start-monuments').hidden = state.monuments.length < 2;
}

// ---------------------------------------------------------------------------
// GPS
// ---------------------------------------------------------------------------
let fixCount = 0;
function startGps() {
  if (!navigator.geolocation) { state.gpsError = 'This browser has no location support.'; return; }
  navigator.geolocation.watchPosition(
    (pos) => {
      state.user = { lat: pos.coords.latitude, lon: pos.coords.longitude, accuracy: pos.coords.accuracy, speed: pos.coords.speed, time: pos.timestamp || Date.now(), id: ++fixCount };
      state.gpsError = null;
    },
    (err) => { state.gpsError = err.code === 1 ? 'Location access was blocked. Allow it in your browser settings.' : 'Can’t get your location yet.'; },
    { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 }
  );
}

// Where the phone is, relative to the monument: x = east, z = -north (metres).
//
// Phone GPS wobbles by several metres even when you stand still (much more indoors). Moving the
// camera with every reading makes the monument slide around, so readings go through a small
// filter that trusts precise readings more than vague ones and assumes people walk, not teleport.
// The camera then only moves when the filtered position has really changed (a "dead zone"), so
// the monument stays put while you stand still.
const cameraTarget = new THREE.Vector3(0, CONFIG.view.cameraHeightM, 20);
let haveCameraPosition = false;
const gps = { x: 0, z: 0, variance: null, time: 0, lastId: 0, statueKey: '' };

// Are you walking? The phone's motion sensor shakes in a rhythm when it's carried along. While
// you stand still the GPS filter assumes you haven't moved, so the monument stays locked in place.
const motion = { samples: [], available: false };
window.addEventListener('devicemotion', (e) => {
  const a = e.accelerationIncludingGravity;
  if (!a || a.x == null) return;
  motion.available = true;
  const now = performance.now();
  motion.samples.push([now, Math.hypot(a.x, a.y, a.z)]);
  while (motion.samples.length && now - motion.samples[0][0] > 1500) motion.samples.shift();
});
function isWalking() {
  if (!motion.available || motion.samples.length < 10) return null;   // unknown
  const v = motion.samples.map((x) => x[1]);
  const mean = v.reduce((a, b) => a + b, 0) / v.length;
  const sd = Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / v.length);
  return sd > CONFIG.view.walkingShakeMps2;
}

function filterGps() {
  const fix = state.user;
  const s = state.statue;
  if (!fix || !s || s.latitude == null) return;   // not in its city: no spot to walk to
  const statueKey = `${s.latitude},${s.longitude}`;
  if (statueKey !== gps.statueKey) { gps.variance = null; gps.lastId = 0; gps.statueKey = statueKey; haveCameraPosition = false; }
  if (fix.id === gps.lastId) return;
  gps.lastId = fix.id;

  const { north, east } = offsetMeters(s.latitude, s.longitude, fix.lat, fix.lon);
  const accuracy = Math.max(fix.accuracy || 50, 3);
  const measurementVariance = accuracy * accuracy;

  if (gps.variance === null) {
    gps.x = east; gps.z = -north; gps.variance = measurementVariance; gps.time = fix.time;
    return;
  }
  // A very vague reading adds nothing once we have a better idea of where you are.
  if (accuracy > CONFIG.view.ignoreAccuracyM && gps.variance < measurementVariance) return;

  const dt = Math.max(0, (fix.time - gps.time) / 1000);
  gps.time = fix.time;
  // How far you may have walked since the last reading: walking pace if the phone is moving,
  // almost nothing if it's still, in between if this phone has no motion sensor.
  // The GPS's own speed (when the phone reports it) also counts: over ~0.6 m/s means walking.
  const shaking = isWalking();
  const gpsSpeed = typeof fix.speed === 'number' && fix.speed >= 0 ? fix.speed : null;
  const walking = gpsSpeed !== null && gpsSpeed > 0.6 ? true : shaking;
  const speed = walking === null ? CONFIG.view.walkSpeedMps * 0.6 : walking ? CONFIG.view.walkSpeedMps : 0.05;
  gps.variance += (speed * dt) ** 2;
  gps.walking = walking;
  let gain = gps.variance / (gps.variance + measurementVariance);
  // While walking, follow the GPS closely (phones already smooth it while you move).
  if (walking && accuracy <= CONFIG.view.outdoorAccuracyM) gain = Math.max(gain, 0.6);
  gps.x += gain * (east - gps.x);
  gps.z += gain * (-north - gps.z);
  gps.variance *= 1 - gain;
}

/** The filtered position: metres east and north of the monument. */
function userOffset() {
  return { east: gps.x, north: -gps.z };
}

/** How far the camera must stay from the monument's centre, so a bad reading never puts you inside it. */
function keepOutRadius() {
  if (!modelBounds) return 2;
  const r = Math.max(Math.abs(modelBounds.min.x), Math.abs(modelBounds.max.x), Math.abs(modelBounds.min.z), Math.abs(modelBounds.max.z));
  return r * monument.scale.x + (state.discussionId ? CONFIG.altar.minDistanceM : CONFIG.view.minDistanceM);
}

const filtered = new THREE.Vector3();
function updateCameraPosition() {
  filterGps();
  if (gps.variance === null) return;
  filtered.set(gps.x, CONFIG.view.cameraHeightM, gps.z);

  // Never inside (or right up against) the monument.
  const flat = Math.hypot(filtered.x, filtered.z);
  const minR = keepOutRadius();
  if (flat < minR) {
    const k = flat > 0.01 ? minR / flat : 1;
    filtered.x = flat > 0.01 ? filtered.x * k : 0;
    filtered.z = flat > 0.01 ? filtered.z * k : minR;
  }

  if (!haveCameraPosition) {
    cameraTarget.copy(filtered);
    camera.position.copy(cameraTarget);
    haveCameraPosition = true;
    return;
  }
  // Dead zone: ignore changes smaller than the GPS can really tell apart (smaller while walking,
  // so the monument keeps up with you).
  const deadZone = gps.walking ? CONFIG.view.deadZoneM * 0.6 : Math.max(CONFIG.view.deadZoneM, 0.35 * (state.user?.accuracy || 0));
  if (filtered.distanceTo(cameraTarget) > deadZone) cameraTarget.copy(filtered);
  camera.position.lerp(cameraTarget, 0.04); // glide, don't jump
}

// ---------------------------------------------------------------------------
// On-screen guidance
// ---------------------------------------------------------------------------
function setBanner(title, text = '') {
  $('banner-title').textContent = title;
  $('banner-text').textContent = text;
}

const arrow = $('arrow');

// "Show it anyway" for when GPS thinks you're indoors but you want to see it regardless.
function showAnywayButton(visible) {
  const b = $('show-anyway');
  b.hidden = !visible;
  b.textContent = state.showAnyway ? 'Hide it while indoors' : 'Show it anyway';
}
$('show-anyway').addEventListener('click', () => { state.showAnyway = !state.showAnyway; });
const projected = new THREE.Vector3();

function updateGuidance(orientation) {
  const s = state.statue;
  arrow.hidden = true;

  if (state.demo && state.discussionId) {
    monument.visible = Boolean(state.discussion);
    if (!state.discussion) return setBanner('This discussion isn’t available', 'It may be waiting for review or have been removed.');
    return setBanner(state.discussion.title, `Drag to look around. Tap the ${relicWord()} to read the topic; tap a memory to read it.`);
  }
  if (state.demo) {
    const unmounted = Boolean(s && !s.mounted);
    monument.visible = !unmounted || state.isTeam;   // the team can preview it before mounting
    if (!isConfigured()) return setBanner('Preview (not connected)', 'Add your Supabase URL and key in js/config.js to see real memories.');
    if (unmounted && state.isTeam) return setBanner('Team preview: not mounted yet', 'Visitors can’t see it until an owner mounts it on the team page.');
    if (unmounted) return setBanner('The monument isn’t on display right now', 'You can still read memories (Memories button) and add new ones.');
    return setBanner('Preview', 'Drag to look around; tap an orb to read it. At the real location the monument appears through your camera.');
  }

  if (state.placeMode === 'nearby') return updateNearbyGuidance();
  if (state.xr) return updateXrGuidance(orientation);

  if (!isConfigured()) { monument.visible = false; return setBanner('Setup needed', 'Add your Supabase URL and key in js/config.js.'); }
  if (!s) { monument.visible = false; return setBanner('Finding the monument...'); }
  if (!s.mounted) { monument.visible = false; return setBanner('The monument isn’t on display right now.', 'You can still read and add memories.'); }
  if (!state.user) { monument.visible = false; return setBanner('Finding your location...', state.gpsError || 'Step into the open for a better signal.'); }
  if (s.latitude == null) { monument.visible = false; return setBanner(...notInCity(s)); }

  if (gps.variance === null) { monument.visible = false; return setBanner('Finding your location...', 'Step into the open for a better signal.'); }
  const { north, east } = userOffset();
  const distance = Math.hypot(north, east);
  const bearing = (Math.atan2(-east, -north) / DEG + 360) % 360;   // from you toward the monument

  if (!orientation.isReady()) {
    monument.visible = false;
    const pct = Math.round(orientation.calibrationProgress() * 100);
    return setBanner('Finding north...', orientation.hasSensors() ? `Hold your phone upright and look around slowly (${pct}%).` : 'Waiting for motion sensors...');
  }

  // Arrow toward the monument when it's far away or off-screen.
  const relative = bearing - orientation.heading();
  const showArrow = () => {
    arrow.hidden = false;
    arrow.style.transform = `rotate(${relative - 90}deg)`; // ➤ points right by default
  };

  if (distance > CONFIG.view.showWithinM) {
    monument.visible = false;
    showArrow();
    return setBanner(`The monument is ${formatDistance(distance)} ${compassText(bearing)} of you`, s.location_hint || 'Follow the arrow.');
  }

  // Probably indoors (or GPS too vague to place it): a website can't see walls, so the monument
  // would be drawn right through them. For an outdoor monument, point the way instead.
  const vague = state.user.accuracy > CONFIG.view.outdoorAccuracyM;
  if (!s.indoor && vague && !state.showAnyway) {
    monument.visible = false;
    showArrow();
    showAnywayButton(true);
    return setBanner('Head outside to see the monument',
      `It's about ${formatDistance(distance)} ${compassText(bearing)} of you. Your location is only accurate to ±${Math.round(state.user.accuracy)} m here, which usually means you're indoors.`);
  }
  showAnywayButton(state.showAnyway && vague);

  monument.visible = true;
  projected.set(0, Math.max(1, modelBounds.max.y / 2), 0).applyMatrix4(monument.matrixWorld).project(camera);
  const onScreen = projected.z < 1 && Math.abs(projected.x) < 1 && Math.abs(projected.y) < 1;
  if (!onScreen) showArrow();

  const approximate = s.indoor || vague || state.user.accuracy > CONFIG.view.approxAccuracyM;
  if (approximate) {
    setBanner('Position is approximate', `${s.location_hint ? s.location_hint + ' · ' : ''}GPS ±${Math.round(state.user.accuracy)} m`);
  } else if (!onScreen) {
    setBanner('Turn toward the arrow', s.location_hint || '');
  } else {
    setBanner(`${state.memories.length} memories`, 'Tap an orb to read it.');
  }
}

// ---------------------------------------------------------------------------
// Start (real) and preview (demo)
// ---------------------------------------------------------------------------
const orientation = new OrientationCamera(camera, { compassOffsetDeg: CONFIG.view.compassOffsetDeg });
let orbit = null;

async function startCamera() {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
    audio: false,
  });
  const video = $('camera-feed');
  video.srcObject = stream;
  await video.play();
}

function unlockAudio() {
  if (listener.context.state === 'suspended') listener.context.resume();
  if (positionalSound?.buffer && !positionalSound.isPlaying) positionalSound.play();
}

$('start-button').addEventListener('click', async () => {
  const status = $('start-status');
  status.hidden = true;

  // Android Chrome: floor-anchored AR. Falls back to the camera view if it can't start.
  if (xr.supported) {
    try {
      unlockAudio();
      await startXr();
      startGps();
      state.started = true;
      $('start').hidden = true;
      return;
    } catch (err) {
      console.warn('AR session failed; using the camera view instead.', err);
    }
  }

  try {
    await OrientationCamera.requestPermission();   // iPhone asks here; must be inside the tap
    // iPhone: the motion sensor (used to tell walking from standing still) has its own permission.
    if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
      await DeviceMotionEvent.requestPermission().catch(() => {});
    }
    unlockAudio();
    await startCamera();
  } catch (err) {
    status.textContent = /NotAllowed|Permission|not allowed/i.test(String(err?.name || err?.message || err))
      ? 'Camera or motion access was blocked. Allow both for this site in your browser settings, then reload.'
      : `Couldn’t start: ${err?.message || err}`;
    status.hidden = false;
    return;
  }
  orientation.start();
  startGps();
  state.started = true;
  $('start').hidden = true;
});

$('demo-button').addEventListener('click', () => {
  state.demo = true;
  state.started = true;
  unlockAudio();
  $('start').hidden = true;
  document.body.style.background = 'radial-gradient(circle at 50% 30%, #3a4050, #0f1014 70%)';
  orbit = new OrbitControls(camera, canvas);
  if (state.discussionId) {
    // A table-top altar: look at it from close by.
    camera.position.set(0, relicHeight() * 1.4, relicHeight() * 3);
    orbit.target.set(0, relicHeight() * 0.55, 0);
    orbit.minDistance = 0.3;
  } else {
    camera.position.set(0, CONFIG.view.cameraHeightM + 1, 12);
    orbit.target.set(0, 1.5, 0);
  }
  orbit.enableDamping = true;
  orbit.maxPolarAngle = Math.PI / 2 - 0.05;
});

// ---------------------------------------------------------------------------
// Floor-anchored AR (Android Chrome: WebXR with ARCore)
//
// 1. Find the floor: the phone's AR tracking looks for a flat horizontal surface below you.
// 2. Line up north: compare where the compass says the phone points with where AR tracking says
//    it points, averaged over a moment.
// 3. Place: put the monument on that floor at the spot GPS says it is (never on top of you).
// From then on AR tracking keeps it fixed in the room/street while you walk; GPS no longer moves it.
// "Re-place" repeats step 3 with the latest GPS, compass and floor.
// ---------------------------------------------------------------------------
const xr = {
  supported: false,
  session: null,
  hitSource: null,
  floorSamples: [],
  sumSin: 0, sumCos: 0, alignSamples: 0,
  alpha: 0,          // turn from the north-aligned world into the AR world (radians)
  placed: false,
  reticle: null,
  controller: null,
};

const xrTmp = { m: new THREE.Matrix4(), v: new THREE.Vector3(), q: new THREE.Quaternion(), fwd: new THREE.Vector3() };

function makeReticle() {
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(0.12, 0.16, 40).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0xffd36b, transparent: true, opacity: 0.9 })
  );
  ring.matrixAutoUpdate = false;
  ring.visible = false;
  scene.add(ring);
  return ring;
}

async function checkXrSupport() {
  try {
    xr.supported = Boolean(navigator.xr && await navigator.xr.isSessionSupported('immersive-ar'));
  } catch { xr.supported = false; }
  if (xr.supported) $('start-note').hidden = false;
}

function resetPlacement() {
  xr.placed = false;
  xr.floorSamples = [];
  monument.visible = false;
}

async function startXr() {
  const session = await navigator.xr.requestSession('immersive-ar', {
    requiredFeatures: ['hit-test'],
    optionalFeatures: ['dom-overlay'],
    domOverlay: { root: document.body },
  });
  renderer.xr.enabled = true;
  renderer.xr.setReferenceSpaceType('local');
  await renderer.xr.setSession(session);
  xr.session = session;
  const viewerSpace = await session.requestReferenceSpace('viewer');
  xr.hitSource = await session.requestHitTestSource({ space: viewerSpace });
  xr.reticle ||= makeReticle();
  xr.sumSin = 0; xr.sumCos = 0; xr.alignSamples = 0;
  resetPlacement();

  // Tap an orb to read it (screen taps arrive as XR "select" events).
  xr.controller = renderer.xr.getController(0);
  xr.controller.addEventListener('select', () => {
    // Nearby mode: the first tap sets the altar down where the ring is.
    if (state.placeMode === 'nearby' && !xr.placed) {
      if (xr.reticle.visible) placeNearbyXr();
      return;
    }
    xrTmp.m.identity().extractRotation(xr.controller.matrixWorld);
    raycaster.ray.origin.setFromMatrixPosition(xr.controller.matrixWorld);
    raycaster.ray.direction.set(0, 0, -1).applyMatrix4(xrTmp.m);
    tapScene();
  });
  scene.add(xr.controller);

  // The compass keeps running (on a stand-in object) to line AR up with north.
  orientation.camera = compassProbe;
  orientation.start();

  state.xr = true;
  document.body.classList.add('xr');
  $('xr-buttons').hidden = false;

  session.addEventListener('end', () => {
    state.xr = false;
    state.started = false;
    xr.session = null;
    xr.hitSource = null;
    renderer.xr.enabled = false;
    document.body.classList.remove('xr');
    delete document.body.dataset.placing;
    $('xr-buttons').hidden = true;
    if (xr.reticle) xr.reticle.visible = false;
    monument.position.set(0, 0, 0);
    monument.rotation.y = state.statueYaw;
    orientation.camera = camera;
    $('start').hidden = false;
  });
}

// Buttons on the HUD while in AR. Taps on page buttons shouldn't also count as taps in the scene.
document.addEventListener('beforexrselect', (e) => {
  if (e.target.closest && e.target.closest('button, a, input, .reader-overlay, .banner, .altar-size, .tour-layer, .tour-welcome, .add-sheet')) e.preventDefault();
});

// ---------------------------------------------------------------------------
// Altar size: when an altar is shown through the camera (on a table, the floor, or at its pinned
// spot), people can make it bigger or smaller to fit: the slider, or pinch with two fingers.
// The team can switch this off (site setting "allow_altar_resize"). Remembered per discussion on
// this device.
// ---------------------------------------------------------------------------
const altarSize = { base: 1, factor: 1, loaded: false, pinch: null };
const canResizeAltar = () => Boolean(state.discussionId) && state.settings?.allow_altar_resize !== false;

function applyAltarSize(factor, { save = true } = {}) {
  const { min, max } = CONFIG.altar.resize;
  altarSize.factor = THREE.MathUtils.clamp(factor, min, max);
  monument.scale.setScalar(altarSize.base * altarSize.factor);
  const input = $('altar-size-input');
  input.value = String(Math.round(altarSize.factor * 100));
  $('altar-size-value').textContent = `${Math.round(relicHeight() * altarSize.factor * 100)} cm`;
  if (save) { try { localStorage.setItem(`altar-size-${state.discussionId}`, String(altarSize.factor)); } catch {} }
}

function updateSizeControl() {
  if (!state.discussionId) return;
  const allowed = canResizeAltar();
  // First time the settings are known: use the size saved on this device (or the normal size).
  if (state.settings && !altarSize.loaded) {
    altarSize.loaded = true;
    let saved = 1;
    try { saved = Number(localStorage.getItem(`altar-size-${state.discussionId}`)) || 1; } catch {}
    applyAltarSize(allowed ? saved : 1, { save: false });
  }
  // The team switched it off: back to the normal size.
  if (state.settings && !allowed && altarSize.factor !== 1) applyAltarSize(1, { save: false });
  const show = allowed && state.started && !state.demo && monument.visible;
  if ($('altar-size').hidden === show) $('altar-size').hidden = !show;
}

$('altar-size-input').min = String(Math.round(CONFIG.altar.resize.min * 100));
$('altar-size-input').max = String(Math.round(CONFIG.altar.resize.max * 100));
$('altar-size-input').addEventListener('input', (e) => applyAltarSize(Number(e.target.value) / 100));
$('altar-size-reset').addEventListener('click', () => applyAltarSize(1));

// Pinch with two fingers anywhere on the view.
const pinchDistance = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
document.addEventListener('touchstart', (e) => {
  if (e.touches.length !== 2 || $('altar-size').hidden || e.target.closest?.('.reader-overlay')) return;
  altarSize.pinch = { d: pinchDistance(e.touches), f: altarSize.factor };
}, { passive: true });
document.addEventListener('touchmove', (e) => {
  if (!altarSize.pinch || e.touches.length !== 2) return;
  applyAltarSize(altarSize.pinch.f * (pinchDistance(e.touches) / Math.max(altarSize.pinch.d, 1)));
}, { passive: true });
document.addEventListener('touchend', (e) => { if (e.touches.length < 2) altarSize.pinch = null; });
$('xr-replace').addEventListener('click', () => {
  if (state.placeMode === 'nearby' && !state.xr) { placeNearbyCamera(); return; }
  resetPlacement();
});
$('xr-exit').addEventListener('click', () => {
  if (xr.session) xr.session.end();
  else location.reload();   // camera view: back to the start screen
});

const compassProbe = new THREE.Object3D();

/** Called every AR frame: finds the floor, lines up north, and places the monument once ready. */
function xrFrame(frame) {
  const refSpace = renderer.xr.getReferenceSpace();
  const xrCam = renderer.xr.getCamera();
  xrCam.getWorldPosition(xrTmp.v);
  const viewerY = xrTmp.v.y;

  // 1. Floor: horizontal surfaces below the phone.
  const results = xr.hitSource ? frame.getHitTestResults(xr.hitSource) : [];
  if (results.length) {
    const pose = results[0].getPose(refSpace);
    xrTmp.m.fromArray(pose.transform.matrix);
    const upY = xrTmp.m.elements[5];                       // the surface's "up" (y of its y-axis)
    const y = pose.transform.position.y;
    // Spot mode looks for the floor; nearby mode also accepts tables (any level surface below you).
    const isFloor = upY > 0.9 && y < viewerY - (state.placeMode === 'nearby' ? 0.15 : 0.4);
    xr.reticle.matrix.copy(xrTmp.m);
    xr.reticle.visible = !xr.placed && isFloor;
    if (isFloor && !xr.placed) {
      xr.floorSamples.push(y);
      if (xr.floorSamples.length > 40) xr.floorSamples.shift();
    }
  } else if (xr.reticle) {
    xr.reticle.visible = false;
  }

  if (state.placeMode === 'nearby') return;   // placed by tapping; no GPS or compass needed

  // 2. North: compass heading of the phone vs. its heading in AR space.
  orientation.update();
  xrCam.getWorldQuaternion(xrTmp.q);
  xrTmp.fwd.set(0, 0, -1).applyQuaternion(xrTmp.q);
  if (orientation.isReady() && Math.abs(xrTmp.fwd.y) < 0.6) {
    const phi = Math.atan2(xrTmp.fwd.x, -xrTmp.fwd.z);
    const sample = orientation.heading() * DEG - phi;
    xr.sumSin = xr.sumSin * 0.98 + Math.sin(sample);
    xr.sumCos = xr.sumCos * 0.98 + Math.cos(sample);
    xr.alignSamples++;
  }

  // 3. Place it once we know the floor, north and where you are.
  if (!xr.placed && xr.floorSamples.length >= 10 && xr.alignSamples >= 30 && gps.variance !== null && state.statue?.mounted) {
    placeMonument(xrTmp.v);
  }
}

function placeMonument(viewerPos) {
  const sorted = [...xr.floorSamples].sort((a, b) => a - b);
  const floorY = sorted[Math.floor(sorted.length / 2)];
  xr.alpha = Math.atan2(xr.sumSin, xr.sumCos);

  // Where the monument is from you, in the north-aligned world (x = east, z = south)...
  let { east, north } = userOffset();
  let dx = -east;
  let dz = north;
  // ...but never on top of you: if GPS puts you inside it, set it just in front of you instead.
  const minR = keepOutRadius();
  const d = Math.hypot(dx, dz);
  if (d < minR) {
    const fwd = xrTmp.fwd;                                 // where the phone points, in AR space
    const len = Math.hypot(fwd.x, fwd.z) || 1;
    // Turn the AR "forward" back into the north-aligned world, then step minR along it.
    const ca = Math.cos(-xr.alpha), sa = Math.sin(-xr.alpha);
    const gx = (fwd.x / len) * ca + (fwd.z / len) * sa;
    const gz = -(fwd.x / len) * sa + (fwd.z / len) * ca;
    dx = gx * minR;
    dz = gz * minR;
  }
  // Turn into AR space and put it on the floor.
  const c = Math.cos(xr.alpha), s = Math.sin(xr.alpha);
  monument.position.set(viewerPos.x + dx * c + dz * s, floorY, viewerPos.z - dx * s + dz * c);
  monument.rotation.y = state.statueYaw + xr.alpha;
  monument.visible = true;
  xr.placed = true;
}

function updateXrGuidance() {
  const s = state.statue;
  arrow.hidden = true;
  showAnywayButton(false);
  if (!s?.mounted) { monument.visible = false; return setBanner('The monument isn’t on display right now.', 'You can still read and add memories.'); }
  if (state.user && s.latitude == null) { monument.visible = false; return setBanner(...notInCity(s)); }

  if (!xr.placed) {
    monument.visible = false;
    if (xr.floorSamples.length < 10) return setBanner('Finding the floor...', 'Point your phone at the ground a few steps ahead and move it slowly.');
    if (xr.alignSamples < 30) return setBanner('Finding north...', 'Hold your phone upright and look around slowly.');
    if (gps.variance === null) return setBanner('Finding your location...', state.gpsError || 'Step into the open for a better signal.');
    return setBanner('Placing the monument...');
  }

  // How far, and which way, from where you're standing now (AR tracking, not GPS).
  const cam = renderer.xr.getCamera();
  cam.getWorldPosition(xrTmp.v);
  const dx = monument.position.x - xrTmp.v.x;
  const dz = monument.position.z - xrTmp.v.z;
  const distance = Math.hypot(dx, dz);
  cam.getWorldQuaternion(xrTmp.q);
  xrTmp.fwd.set(0, 0, -1).applyQuaternion(xrTmp.q);
  const relative = (Math.atan2(dx, -dz) - Math.atan2(xrTmp.fwd.x, -xrTmp.fwd.z)) / DEG;
  const showArrow = () => { arrow.hidden = false; arrow.style.transform = `rotate(${relative - 90}deg)`; };

  if (distance > CONFIG.view.showWithinM) {
    monument.visible = false;
    showArrow();
    return setBanner(`The monument is ${formatDistance(distance)} away`, s.location_hint || 'Follow the arrow.');
  }

  // Outdoor monument while you're probably indoors: it would show through the walls.
  const vague = (state.user?.accuracy || 0) > CONFIG.view.outdoorAccuracyM;
  if (!s.indoor && vague && !state.showAnyway) {
    monument.visible = false;
    showArrow();
    showAnywayButton(true);
    return setBanner('Head outside to see the monument', `It's about ${formatDistance(distance)} away. Your location is only accurate to ±${Math.round(state.user.accuracy)} m here, which usually means you're indoors.`);
  }
  showAnywayButton(state.showAnyway && vague);
  monument.visible = true;

  let rel = ((relative % 360) + 540) % 360 - 180;
  if (Math.abs(rel) > 40) showArrow();
  const approxNote = (state.user?.accuracy || 0) > CONFIG.view.approxAccuracyM
    ? `Placed using GPS ±${Math.round(state.user.accuracy)} m. Off? Tap Re-place.` : 'Tap an orb to read it. Walk around: it stays put.';
  setBanner(`${state.memories.length} memories`, approxNote);
}

// ---------------------------------------------------------------------------
// Discussions: "Place it near me" (a mini altar on a table or the floor in front of you)
//  - Android (AR): point at a table or the floor; tap to set it down where the ring is. It stays.
//  - Other phones: it's set in front of you, at about table height where you aim (the phone
//    can't see surfaces here); turn around and it stays in that direction. "Move it here" re-aims.
// ---------------------------------------------------------------------------
const nearby = { placed: false, startedAt: 0 };

function faceViewer(dx, dz) {
  // glTF models face +Z: turn the altar so its front looks back toward you.
  monument.rotation.y = Math.atan2(-dx, -dz);
}

function placeNearbyXr() {
  const p = new THREE.Vector3().setFromMatrixPosition(xr.reticle.matrix);
  renderer.xr.getCamera().getWorldPosition(xrTmp.v);
  monument.position.copy(p);
  faceViewer(p.x - xrTmp.v.x, p.z - xrTmp.v.z);
  monument.visible = true;
  xr.placed = true;
  xr.reticle.visible = false;
  $('xr-replace').textContent = 'Move it';
}

function placeNearbyCamera() {
  const eye = camera.position.clone();
  const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
  const flat = new THREE.Vector3(dir.x, 0, dir.z);
  if (flat.lengthSq() < 1e-4) flat.set(0, 0, -1);
  flat.normalize();
  // Where your aim meets a table-height surface, within reach; otherwise a comfortable distance.
  const tableY = eye.y - CONFIG.altar.tableDropM;
  let dist = CONFIG.altar.nearbyDistanceM;
  if (dir.y < -0.05) dist = THREE.MathUtils.clamp((eye.y - tableY) / -dir.y * Math.hypot(dir.x, dir.z), 0.6, 2.5);
  monument.position.set(eye.x + flat.x * dist, tableY, eye.z + flat.z * dist);
  faceViewer(flat.x, flat.z);
  monument.visible = true;
  nearby.placed = true;
  $('xr-replace').textContent = 'Move it here';
}

async function startNearby() {
  state.placeMode = 'nearby';
  monument.visible = false;
  if (xr.supported) {
    try {
      unlockAudio();
      await startXr();
      state.started = true;
      $('start').hidden = true;
      $('xr-replace').textContent = 'Move it';
      document.body.dataset.placing = 'xr';
      window.dispatchEvent(new CustomEvent('placementstart', { detail: 'xr' }));
      return;
    } catch (err) {
      console.warn('AR session failed; using the camera view instead.', err);
    }
  }
  await OrientationCamera.requestPermission();
  unlockAudio();
  await startCamera();
  orientation.start();
  camera.position.set(0, CONFIG.view.cameraHeightM, 0);
  nearby.placed = false;
  nearby.startedAt = performance.now();
  state.started = true;
  $('start').hidden = true;
  $('xr-buttons').hidden = false;
  $('xr-replace').textContent = 'Place here';
  document.body.dataset.placing = 'camera';
  window.dispatchEvent(new CustomEvent('placementstart', { detail: 'camera' }));
  $('xr-exit').textContent = 'Exit';
}

$('nearby-button').addEventListener('click', async () => {
  const status = $('start-status');
  status.hidden = true;
  try {
    await startNearby();
  } catch (err) {
    status.textContent = /NotAllowed|Permission|not allowed/i.test(String(err?.name || err?.message || err))
      ? 'Camera or motion access was blocked. Allow both for this site in your browser settings, then reload.'
      : `Couldn’t start: ${err?.message || err}`;
    status.hidden = false;
  }
});

function updateNearbyGuidance() {
  arrow.hidden = true;
  showAnywayButton(false);
  if (!state.discussion) { monument.visible = false; return setBanner('This discussion isn’t available', 'It may be waiting for review or have been removed.'); }
  const placed = state.xr ? xr.placed : nearby.placed;
  if (!placed) {
    return setBanner(state.xr ? 'Point at a table or the floor' : 'Aim at a table or the floor in front of you',
      state.xr ? 'When the ring appears where you want it, tap to set the altar down.' : 'Then tap Place here.');
  }
  setBanner(state.discussion.title, `${state.memories.length} ${state.memories.length === 1 ? 'memory' : 'memories'}. Tap the ${relicWord()} to read the topic. It stays put: walk around it to see every side.`);
}

/** Start screen and buttons for a discussion (view.html?d=..). Called on every refresh. */
function showDiscussionStart() {
  const d = state.discussion;
  const settings = state.settings || {};
  $('hud-add').href = `add.html?d=${state.discussionId}`;
  $('hud-add').hidden = !d || settings.allow_discussion_memories === false;
  if ($('start').hidden) return;
  const shrine = d && (state.memoryCount ?? state.memories.length) >= (state.settings?.pin_after_memories ?? 10);
  $('start-heading').textContent = d ? (shrine ? 'Shrine' : 'Mini altar') : 'Discussion not available';
  $('start-share').textContent = 'Share this discussion';
  $('start-share').hidden = !d;
  $('start-discussion').hidden = !d;
  $('start-links').hidden = false;
  if (!d) {
    $('start-intro').textContent = 'This discussion may be waiting for the team’s review, or it was removed.';
    ['start-button', 'nearby-button', 'nearby-note', 'start-note'].forEach((id) => { $(id).hidden = true; });
    return;
  }
  $('start-d-title').textContent = d.title;
  $('start-d-topic').textContent = d.topic;
  const pinned = d.latitude != null;
  const canNearby = settings.allow_nearby_altars !== false;
  $('nearby-button').hidden = !canNearby;
  $('nearby-note').hidden = !canNearby;
  $('start-button').hidden = !pinned;
  $('start-button').textContent = 'Go to its pinned spot';
  $('start-button').className = canNearby ? 'block' : 'primary block';
  $('start-note').hidden = true;
  $('start-intro').textContent = pinned
    ? `Open it on a table near you, or go to the spot it’s pinned to${d.indoor ? ' (indoors)' : ''}. Tap the ${shrine ? 'shrine' : 'altar'} to read the topic; tap a glowing memory to read it.`
    : `Open it on a table or the floor near you. Tap the ${shrine ? 'shrine' : 'altar'} to read the topic; tap a glowing memory to read it.`;
  if (!canNearby && !pinned) $('start-intro').textContent = 'Opening altars nearby is switched off right now. Try the preview.';
}

// ---------------------------------------------------------------------------
// Full screen: hide the title, banner and buttons so only the camera view
// (or the monument in preview) shows. Also asks the browser for real full
// screen where it allows it (not on iPhone, where the page just hides its UI).
// ---------------------------------------------------------------------------
function setFullscreen(on) {
  document.body.classList.toggle('fullscreen', on);
  $('exit-fullscreen').hidden = !on;
  const el = document.documentElement;
  try {
    if (on && !document.fullscreenElement && el.requestFullscreen) el.requestFullscreen().catch(() => {});
    if (!on && document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {});
  } catch { /* not supported: hiding the UI is enough */ }
}
$('fullscreen-button').addEventListener('click', () => setFullscreen(true));
$('exit-fullscreen').addEventListener('click', () => setFullscreen(false));
// Leaving the browser's full screen (Esc, back gesture) brings the UI back too.
document.addEventListener('fullscreenchange', () => {
  if (!document.fullscreenElement && document.body.classList.contains('fullscreen')) setFullscreen(false);
});

// ---------------------------------------------------------------------------
// Loop
// ---------------------------------------------------------------------------
const clock = new THREE.Clock();
let guidanceTimer = 0;

renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.1);

  if (state.demo) {
    orbit?.update();
  } else if (state.xr) {
    filterGps();
    const frame = renderer.xr.getFrame();
    if (frame) xrFrame(frame);
  } else if (state.started && state.placeMode === 'nearby') {
    orientation.update();                       // turning the phone looks around; the altar stays put
    if (!nearby.placed && orientation.hasSensors() && performance.now() - nearby.startedAt > 800) placeNearbyCamera();
  } else if (state.started) {
    orientation.update();
    updateCameraPosition();
  }

  watchForVisit(dt);
  mixer?.update(dt);
  for (const m of memoryMixers) m.update(dt);

  // Orbs bob gently; tap targets grow with distance so far-away orbs are still easy to hit.
  const t = clock.elapsedTime;
  moveMemories(t);
  animateGlow(t, dt);
  animateFloating(t, dt);
  updateSizeControl();
  const camLocal = monument.worldToLocal((state.xr ? renderer.xr.getCamera() : camera).getWorldPosition(new THREE.Vector3()));
  nodesRoot.children.forEach((node) => {
    const d = node.position.distanceTo(camLocal);
    node.children[1].scale.setScalar(Math.max(0.25, d * 0.03));
    // Firefly glow: halo and core brighten and dim slowly.
    const o = node.userData.firefly;
    const glow = o ? fireflyGlow(o, t) : 1;
    const bright = node.userData.highlight ? CONFIG.memories.firefly.highlight.brightness : 1;
    const halo = node.children[2];
    if (halo) halo.material.opacity = Math.min(1, (0.35 + 0.6 * glow) * bright);
    const core = node.children[0];
    if (core.isMesh && core.material.emissive) core.material.emissiveIntensity = (0.6 + 1.4 * glow) * bright;
  });

  guidanceTimer -= dt;
  if (guidanceTimer <= 0 && state.started) {
    monument.updateMatrixWorld();
    updateGuidance(orientation);
    guidanceTimer = 0.3;
  }

  renderer.render(scene, camera);
});

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
if (!navigator.mediaDevices?.getUserMedia) {
  $('start-status').textContent = 'This browser can’t use the camera here. Open the page in Safari (iPhone) or Chrome (Android), over https.';
  $('start-status').hidden = false;
}
// For testing: view.html?debug exposes the camera and GPS filter in the browser console.
if (new URLSearchParams(location.search).has('debug')) window.memorySpaceDebug = { camera, gps, state, cameraTarget, motion, keepOutRadius, xr, placeMonument, monument, nodesRoot, moveMemories, raycaster, tapTargets, THREE, glowState, updateMonumentGlow, floating, altarSize, applyAltarSize, loadModelFile, swapModels, inView, modelBounds: () => modelBounds };

loadModels();
loadSound();
checkXrSupport();
if (isConfigured()) myRole().then((role) => { state.isTeam = Boolean(role); }).catch(() => {});
refresh();
setInterval(refresh, CONFIG.view.refreshSeconds * 1000);
