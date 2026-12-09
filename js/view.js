// The AR viewer: shows the monument at its fixed GPS spot through the phone camera.
// Visitors can only look. Position comes from GPS, direction from the compass.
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
  // Gentle spin so you can see animation works.
  const clip = new THREE.AnimationClip('placeholder-spin', 12, [
    new THREE.NumberKeyframeTrack('Placeholder.rotation[y]', [0, 12], [0, Math.PI * 2]),
  ]);
  return { scene: group, animations: [clip] };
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
  rebuildMemoryNodes();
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

function slotPosition(slotIndex) {
  const order = Math.max(0, slotIndex);           // database slots start at 0
  const target = new THREE.Vector3();
  const socket = memorySlots[order];
  if (socket) {
    socket.getWorldPosition(target);
    return monument.worldToLocal(target);
  }

  const socketCount = memorySlots.filter(Boolean).length;
  const i = order - socketCount;
  const { perRing, ringSpacingM, helixStartM } = CONFIG.memories;
  const size = modelBounds.getSize(new THREE.Vector3());
  const radius = Math.max(size.x, size.z) / 2 + 0.45;
  const ring = Math.floor(i / perRing);
  const step = (Math.PI * 2) / perRing;
  const angle = (i % perRing) * step + (ring % 2) * step * 0.5;
  const height = Math.min(helixStartM + ring * ringSpacingM, Math.max(size.y, helixStartM));
  return target.set(Math.cos(angle) * radius, height, Math.sin(angle) * radius);
}

function rebuildMemoryNodes() {
  monument.updateMatrixWorld(true);
  nodesRoot.clear();
  tapTargets.length = 0;
  memoryMixers.length = 0;
  for (const memory of state.memories) {
    const node = new THREE.Group();
    node.position.copy(slotPosition(memory.slot_index));

    const hex = memoryColor(memory);
    let visual;
    if (memoryTemplate) {
      visual = memoryObject(hex);
    } else {
      visual = new THREE.Mesh(nodeGeometry, nodeMaterial(hex));
      visual.scale.setScalar(CONFIG.memories.nodeRadiusM);
    }
    node.add(visual);

    const tap = new THREE.Mesh(tapGeometry, tapMaterial);
    tap.userData.memory = memory;
    node.add(tap);
    tapTargets.push(tap);

    node.userData.phase = Math.random() * Math.PI * 2;
    nodesRoot.add(node);
  }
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

// Tap an orb to read it.
const raycaster = new THREE.Raycaster();
let pointerDown = null;
canvas.addEventListener('pointerdown', (e) => { pointerDown = { x: e.clientX, y: e.clientY }; });
canvas.addEventListener('pointerup', (e) => {
  if (!pointerDown || Math.hypot(e.clientX - pointerDown.x, e.clientY - pointerDown.y) > 12) return;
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
    monument.rotation.y = Math.PI - heading * DEG;
  } catch (err) {
    console.warn('Refresh failed', err);
  }
}

// ---------------------------------------------------------------------------
// GPS
// ---------------------------------------------------------------------------
function startGps() {
  if (!navigator.geolocation) { state.gpsError = 'This browser has no location support.'; return; }
  navigator.geolocation.watchPosition(
    (pos) => {
      state.user = { lat: pos.coords.latitude, lon: pos.coords.longitude, accuracy: pos.coords.accuracy };
      state.gpsError = null;
    },
    (err) => { state.gpsError = err.code === 1 ? 'Location access was blocked. Allow it in your browser settings.' : 'Can’t get your location yet.'; },
    { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 }
  );
}

// Where the phone is, relative to the monument: x = east, z = -north (metres).
const cameraTarget = new THREE.Vector3(0, CONFIG.view.cameraHeightM, 20);
let haveCameraPosition = false;

function updateCameraPosition() {
  if (!state.user || !state.statue) return;
  const { north, east } = offsetMeters(state.statue.latitude, state.statue.longitude, state.user.lat, state.user.lon);
  cameraTarget.set(east, CONFIG.view.cameraHeightM, -north);
  if (!haveCameraPosition) {
    camera.position.copy(cameraTarget);
    haveCameraPosition = true;
  } else {
    camera.position.lerp(cameraTarget, 0.06); // smooth out GPS jumps
  }
}

// ---------------------------------------------------------------------------
// On-screen guidance
// ---------------------------------------------------------------------------
function setBanner(title, text = '') {
  $('banner-title').textContent = title;
  $('banner-text').textContent = text;
}

const arrow = $('arrow');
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

  if (!isConfigured()) { monument.visible = false; return setBanner('Setup needed', 'Add your Supabase URL and key in js/config.js.'); }
  if (!s) { monument.visible = false; return setBanner('Finding the monument...'); }
  if (!s.mounted) { monument.visible = false; return setBanner('The monument isn’t on display right now.', 'You can still read and add memories.'); }
  if (!state.user) { monument.visible = false; return setBanner('Finding your location...', state.gpsError || 'Step into the open for a better signal.'); }

  const distance = distanceMeters(state.user.lat, state.user.lon, s.latitude, s.longitude);
  const bearing = bearingDegrees(state.user.lat, state.user.lon, s.latitude, s.longitude);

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

  monument.visible = true;
  projected.set(0, Math.max(1, modelBounds.max.y / 2), 0).applyMatrix4(monument.matrixWorld).project(camera);
  const onScreen = projected.z < 1 && Math.abs(projected.x) < 1 && Math.abs(projected.y) < 1;
  if (!onScreen) showArrow();

  const approximate = s.indoor || state.user.accuracy > CONFIG.view.approxAccuracyM;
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
  try {
    await OrientationCamera.requestPermission();   // iPhone asks here; must be inside the tap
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
  } else if (state.started) {
    orientation.update();
    updateCameraPosition();
  }

  mixer?.update(dt);
  for (const m of memoryMixers) m.update(dt);

  // Orbs bob gently; tap targets grow with distance so far-away orbs are still easy to hit.
  const t = clock.elapsedTime;
  const camLocal = monument.worldToLocal(camera.position.clone());
  nodesRoot.children.forEach((node) => {
    node.children[0].position.y = Math.sin(t * 1.5 + node.userData.phase) * 0.03;
    const d = node.position.distanceTo(camLocal);
    node.children[1].scale.setScalar(Math.max(0.25, d * 0.03));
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
loadModels();
loadSound();
if (isConfigured()) myRole().then((role) => { state.isTeam = Boolean(role); }).catch(() => {});
refresh();
setInterval(refresh, CONFIG.view.refreshSeconds * 1000);
