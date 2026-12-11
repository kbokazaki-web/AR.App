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
import { fetchStatue, fetchMemories, isConfigured, reportMemory, fetchEmotions, emotionInfo, fetchSiteAssets, myRole } from './backend.js';
import { offsetMeters, distanceMeters, bearingDegrees, compassText, formatDistance } from './geo.js';
import { OrientationCamera } from './orientation.js';
import { openReader, closeReader, formatDate, emotionTag } from './reader.js';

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
function placeholderMonument() {
  const group = new THREE.Group();
  const stone = new THREE.MeshStandardMaterial({ color: 0xd8d2c6, roughness: 0.8 });
  const bronze = new THREE.MeshStandardMaterial({ color: 0xb08d57, metalness: 0.85, roughness: 0.35 });
  const plinth = new THREE.Mesh(new THREE.CylinderGeometry(1.1, 1.3, 0.8, 48), stone);
  plinth.position.y = 0.4;
  const sculpture = new THREE.Mesh(new THREE.TorusKnotGeometry(0.75, 0.22, 200, 24, 2, 3), bronze);
  sculpture.position.y = 2.0;
  sculpture.name = 'Placeholder';
  group.add(plinth, sculpture);
  group.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  // Scale it to CONFIG.model.placeholderHeightM (about a person's height). The extra wrapper keeps
  // this size when the model scale from config.js is applied on top.
  const height = new THREE.Box3().setFromObject(group).getSize(new THREE.Vector3()).y || 1;
  group.scale.setScalar(CONFIG.model.placeholderHeightM / height);
  const wrapper = new THREE.Group();
  wrapper.add(group);
  // Gentle spin so you can see animation works.
  const clip = new THREE.AnimationClip('placeholder-spin', 12, [
    new THREE.NumberKeyframeTrack('Placeholder.rotation[y]', [0, 12], [0, Math.PI * 2]),
  ]);
  return { scene: wrapper, animations: [clip] };
}

function gltfLoader() {
  const loader = new GLTFLoader();
  const draco = new DRACOLoader();
  draco.setDecoderPath('https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/libs/draco/gltf/');
  loader.setDRACOLoader(draco);
  return loader;
}

// Uploaded on the team page first; otherwise the file in assets/; otherwise a placeholder.
async function loadFirst(loader, urls) {
  for (const url of urls.filter(Boolean)) {
    try { return await loader.loadAsync(url); }
    catch (err) { console.warn(`Couldn't load ${url}`, err); }
  }
  return null;
}

async function loadModels() {
  let uploaded = {};
  try { if (isConfigured()) uploaded = await fetchSiteAssets(); } catch (err) { console.warn('Couldn’t check uploaded models', err); }
  const loader = gltfLoader();
  const [monumentGltf, memoryGltf] = await Promise.all([
    loadFirst(loader, [uploaded.monument?.url, CONFIG.model.url]),
    loadFirst(loader, [uploaded.memory?.url, CONFIG.memories.objectUrl]),
  ]);
  prepareMemoryTemplate(memoryGltf);
  addMonument(monumentGltf || placeholderMonument());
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

function addMonument(gltf) {
  const model = gltf.scene;
  model.scale.setScalar(CONFIG.model.scale);
  model.traverse((o) => {
    if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; }
    if (/^Memory_\d+$/.test(o.name)) memorySlots[Number(o.name.split('_')[1])] = o;
  });
  modelRoot.add(model);

  // Sit the model on the ground (lowest point at y = 0).
  modelBounds = new THREE.Box3().setFromObject(model);
  model.position.y -= modelBounds.min.y;
  modelBounds = new THREE.Box3().setFromObject(model);

  if (gltf.animations?.length) {
    mixer = new THREE.AnimationMixer(model);
    gltf.animations.forEach((clip) => mixer.clipAction(clip).play());
  }
  rebuildMemoryNodes({ glide: false });   // first real layout: no glide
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
}

// Open a memory with a Report button. 3 reports hide it for the owner's review.
function openMemory(memory) {
  openReader(memory, {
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
  const hit = raycaster.intersectObjects(tapTargets, false)[0];
  if (hit && monument.visible) openMemory(hit.object.userData.memory);
});

// ---------------------------------------------------------------------------
// Memories list
// ---------------------------------------------------------------------------
$('list-button').addEventListener('click', () => {
  const overlay = document.createElement('div');
  overlay.className = 'reader-overlay';
  const panel = document.createElement('div');
  panel.className = 'reader';
  const heading = document.createElement('h2');
  heading.textContent = `Memories (${state.memories.length})`;
  panel.appendChild(heading);
  if (!state.memories.length) {
    const p = document.createElement('p');
    p.className = 'muted';
    p.textContent = 'No memories yet. Be the first: tap Add a memory.';
    panel.appendChild(p);
  }
  [...state.memories].reverse().forEach((memory) => {
    const row = document.createElement('button');
    row.className = 'block';
    row.style.cssText = 'justify-content:flex-start;text-align:left;margin:6px 0;flex-direction:column;align-items:flex-start;gap:2px';
    const t = document.createElement('span');
    t.textContent = memory.title || 'Untitled memory';
    const m = document.createElement('span');
    m.className = 'small muted';
    m.textContent = `${memory.author_name || 'Anonymous'}${memory.image_path ? ' · photo' : ''} · ${formatDate(memory.created_at)}`;
    const feeling = emotionTag(memory.emotion);
    row.append(...[feeling, t, m].filter(Boolean));
    row.addEventListener('click', () => { overlay.remove(); openMemory(memory); });
    panel.appendChild(row);
  });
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
    const [statue, memories, emotions] = await Promise.all([fetchStatue(), fetchMemories(), fetchEmotions({ fresh: true }).catch(() => [])]);
    state.statue = statue;

    const emotionKey = emotions.map((e) => e.key + e.color).join();
    const changed = memories.length !== state.memories.length
      || emotionKey !== state.emotionKey
      || memories.some((m, i) => m.id !== state.memories[i]?.id || m.title !== state.memories[i]?.title || m.emotion !== state.memories[i]?.emotion);
    state.emotionKey = emotionKey;
    state.memories = memories;
    if (changed) rebuildMemoryNodes();

    // Which way the monument faces (owner sets this on the owner page): 0 = faces north.
    // glTF models face +Z, and +Z is south in this world, hence the half turn.
    const heading = (statue?.heading_deg || 0) + CONFIG.model.headingOffsetDeg;
    state.statueYaw = Math.PI - heading * DEG;
    monument.rotation.y = state.statueYaw + (state.xr ? xr.alpha : 0);
  } catch (err) {
    console.warn('Refresh failed', err);
  }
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
  if (!fix || !s) return;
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
  return r + CONFIG.view.minDistanceM;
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

  if (state.demo) {
    const unmounted = Boolean(s && !s.mounted);
    monument.visible = !unmounted || state.isTeam;   // the team can preview it before mounting
    if (!isConfigured()) return setBanner('Preview (not connected)', 'Add your Supabase URL and key in js/config.js to see real memories.');
    if (unmounted && state.isTeam) return setBanner('Team preview: not mounted yet', 'Visitors can’t see it until an owner mounts it on the team page.');
    if (unmounted) return setBanner('The monument isn’t on display right now', 'You can still read memories (Memories button) and add new ones.');
    return setBanner('Preview', 'Drag to look around; tap an orb to read it. At the real location the monument appears through your camera.');
  }

  if (state.xr) return updateXrGuidance(orientation);

  if (!isConfigured()) { monument.visible = false; return setBanner('Setup needed', 'Add your Supabase URL and key in js/config.js.'); }
  if (!s) { monument.visible = false; return setBanner('Finding the monument...'); }
  if (!s.mounted) { monument.visible = false; return setBanner('The monument isn’t on display right now.', 'You can still read and add memories.'); }
  if (!state.user) { monument.visible = false; return setBanner('Finding your location...', state.gpsError || 'Step into the open for a better signal.'); }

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
  camera.position.set(0, CONFIG.view.cameraHeightM + 1, 12);
  orbit = new OrbitControls(camera, canvas);
  orbit.target.set(0, 1.5, 0);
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
    xrTmp.m.identity().extractRotation(xr.controller.matrixWorld);
    raycaster.ray.origin.setFromMatrixPosition(xr.controller.matrixWorld);
    raycaster.ray.direction.set(0, 0, -1).applyMatrix4(xrTmp.m);
    const hit = raycaster.intersectObjects(tapTargets, false)[0];
    if (hit && monument.visible) openMemory(hit.object.userData.memory);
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
  if (e.target.closest && e.target.closest('button, a, input, .reader-overlay, .banner')) e.preventDefault();
});
$('xr-replace').addEventListener('click', () => resetPlacement());
$('xr-exit').addEventListener('click', () => xr.session?.end());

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
    const isFloor = upY > 0.9 && y < viewerY - 0.4;
    xr.reticle.matrix.copy(xrTmp.m);
    xr.reticle.visible = !xr.placed && isFloor;
    if (isFloor && !xr.placed) {
      xr.floorSamples.push(y);
      if (xr.floorSamples.length > 40) xr.floorSamples.shift();
    }
  } else if (xr.reticle) {
    xr.reticle.visible = false;
  }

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
  } else if (state.started) {
    orientation.update();
    updateCameraPosition();
  }

  mixer?.update(dt);
  for (const m of memoryMixers) m.update(dt);

  // Orbs bob gently; tap targets grow with distance so far-away orbs are still easy to hit.
  const t = clock.elapsedTime;
  moveMemories(t);
  const camLocal = monument.worldToLocal((state.xr ? renderer.xr.getCamera() : camera).getWorldPosition(new THREE.Vector3()));
  nodesRoot.children.forEach((node) => {
    const d = node.position.distanceTo(camLocal);
    node.children[1].scale.setScalar(Math.max(0.25, d * 0.03));
    // Firefly glow: halo and core brighten and dim slowly.
    const o = node.userData.firefly;
    const glow = o ? fireflyGlow(o, t) : 1;
    const halo = node.children[2];
    if (halo) halo.material.opacity = 0.35 + 0.6 * glow;
    const core = node.children[0];
    if (core.isMesh && core.material.emissive) core.material.emissiveIntensity = 0.6 + 1.4 * glow;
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
if (new URLSearchParams(location.search).has('debug')) window.memorySpaceDebug = { camera, gps, state, cameraTarget, motion, keepOutRadius, xr, placeMonument, monument, nodesRoot, moveMemories, raycaster, tapTargets, THREE };

loadModels();
loadSound();
checkXrSupport();
if (isConfigured()) myRole().then((role) => { state.isTeam = Boolean(role); }).catch(() => {});
refresh();
setInterval(refresh, CONFIG.view.refreshSeconds * 1000);
