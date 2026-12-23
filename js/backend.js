// Talks to the shared Supabase database (same tables the Unreal app uses later).
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import { CONFIG } from './config.js';

export const supabase = createClient(CONFIG.supabaseUrl, CONFIG.supabaseKey);
const PHOTO_BUCKET = 'memory-images';

export function isConfigured() {
  return !CONFIG.supabaseUrl.includes('YOUR-PROJECT') && !CONFIG.supabaseKey.startsWith('YOUR-');
}

/**
 * A main monument (table 'statue'): title, where it's mounted, which way it faces, hint, indoor,
 * mounted on/off. id: which one; leave out for the first.
 */
// What anyone can read about a monument. Its exact spot, hint and address come from
// fetchMonumentSpots() (visitors in its city) or fetchTeamMonuments() (the team).
const MONUMENT_COLS = 'id, mounted, heading_deg, heading_known, indoor, updated_at, title, created_at, city';

export async function fetchStatue(id = null) {
  let query = supabase.from('statue').select(MONUMENT_COLS);
  query = id ? query.eq('id', id) : query.order('id').limit(1);
  const { data, error } = await query.maybeSingle();
  if (error) throw error;
  const d = (await overlay())?.monuments || {};
  return data && d[data.id] ? { ...data, ...d[data.id], _draft: true } : data;
}

/** All main monuments, oldest first. */
export async function fetchMonuments() {
  const { data, error } = await supabase.from('statue').select(MONUMENT_COLS).order('id');
  if (error) throw error;
  const d = (await overlay())?.monuments || {};
  return (data ?? []).map((m) => (d[m.id] ? { ...m, ...d[m.id], _draft: true } : m));
}

/** How many memories each main monument has: { monumentId: count }. */
export async function fetchMonumentCounts() {
  const { data, error } = await supabase.from('memories').select('monument_id').eq('status', 'approved').is('discussion_id', null);
  if (error) return {};
  const counts = {};
  for (const r of data ?? []) if (r.monument_id != null) counts[r.monument_id] = (counts[r.monument_id] || 0) + 1;
  return counts;
}

/** Team: all monuments with every detail (spot, hint, city, address), draft changes on top. */
export async function fetchTeamMonuments() {
  const { data, error } = await supabase.rpc('team_monuments');
  if (error) throw error;
  const d = (await overlay())?.monuments || {};
  return (data ?? []).map((m) => (d[m.id] ? { ...m, ...d[m.id], _draft: true } : m));
}

/**
 * The exact spot, hint and address of the monuments in your city (within the team's set distance
 * of where you are). The team gets all of them. Returns [{ id, latitude, longitude, location_hint, address }].
 */
export async function fetchMonumentSpots(lat = null, lon = null, accuracy = null) {
  const { data, error } = await supabase.rpc('monument_spots', { p_latitude: lat, p_longitude: lon, p_accuracy: accuracy });
  if (error) throw error;
  return data ?? [];
}

/** Owners: change a monument (name, place, facing, hint, indoor, mounted) in the draft. */
export async function saveMonument(id, changes) {
  const draft = await draftSet('monuments', id, changes);
  const { data } = await supabase.rpc('team_monuments');
  const row = (data ?? []).find((m) => m.id === id);
  return { ...(row || {}), ...(draft.monuments?.[id] || {}), _draft: true };
}

/** Owners: a new (unmounted) monument. Returns its row. */
export async function createMonument(title) {
  const { data, error } = await supabase.from('statue').insert({ title: (title || '').trim() || 'New monument' }).select(MONUMENT_COLS);
  if (error) throw error;
  if (!data?.length) throw new Error('Only owners can create monuments.');
  return data[0];
}

/** Owners: delete a monument and all its memories (and their photos). */
export async function deleteMonument(id) {
  const { data } = await supabase.from('memories').select('image_path').eq('monument_id', id).not('image_path', 'is', null);
  const paths = (data ?? []).map((r) => r.image_path).filter(Boolean);
  if (paths.length) await supabase.storage.from(PHOTO_BUCKET).remove(paths);
  const { error } = await supabase.rpc('delete_monument', { p_monument_id: id });
  if (error) throw error;
}

/** Links for sharing a monument. */
export function monumentLinks(id) {
  return {
    view: new URL(`view.html?m=${id}`, location.href).href,
    add: new URL(`add.html?m=${id}`, location.href).href,
  };
}

/**
 * Approved memories, in arrival order (slot_index never changes, so positions are permanent).
 * discussionId: a discussion's memories; monumentId: one main monument's.
 */
export async function fetchMemories(discussionId = null, monumentId = null) {
  let query = supabase
    .from('memories')
    .select('id, slot_index, format, title, body, author_name, image_path, source_file_name, created_at, emotion, discussion_id, scale, reactions, monument_id, badge, badge_title, badge_title_inline')
    .eq('status', 'approved');
  if (discussionId) query = query.eq('discussion_id', discussionId);
  else if (monumentId) query = query.eq('monument_id', monumentId);
  else query = query.is('discussion_id', null);
  const { data, error } = await query.order('slot_index', { ascending: true });
  if (error) throw error;
  return data ?? [];
}

// ---------------------------------------------------------------------------
// Photos
// ---------------------------------------------------------------------------

/**
 * Shrinks a photo to at most CONFIG.photos.maxSidePx and re-saves it as JPEG.
 * Re-saving also strips hidden data such as the GPS location phones embed in photos.
 */
export async function preparePhoto(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    const max = CONFIG.photos.maxSidePx;
    const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', CONFIG.photos.jpegQuality));
    if (!blob) throw new Error('Couldn’t prepare that photo. Try a different one.');
    return blob;
  } catch (err) {
    throw new Error(err?.message?.includes('prepare') ? err.message : 'That file doesn’t look like a photo this browser can read. Try a JPEG or PNG.');
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function uploadPhoto(blob) {
  const path = `img/${crypto.randomUUID()}.jpg`;
  const { error } = await supabase.storage.from(PHOTO_BUCKET).upload(path, blob, { contentType: 'image/jpeg', upsert: false });
  if (error) throw error;
  return path;
}

const photoUrlCache = new Map();
/** Photos are private; approved ones get a temporary link (and the owner can see all of them). */
export async function photoUrl(path) {
  if (!path) return null;
  if (photoUrlCache.has(path)) return photoUrlCache.get(path);
  const { data, error } = await supabase.storage.from(PHOTO_BUCKET).createSignedUrl(path, 60 * 60);
  if (error) return null;
  photoUrlCache.set(path, data.signedUrl);
  return data.signedUrl;
}

// ---------------------------------------------------------------------------
// Visitors: add and report
// ---------------------------------------------------------------------------

/**
 * Sends a memory. Returns 'approved' (it's on the monument now) or 'pending' (waiting for the owner).
 * format: 'typed' | 'document'
 */
export async function addMemory({ format, title, body, authorName = '', photoBlob = null, sourceFileName = null, emotion = null, discussionId = null, scale = null, monumentId = null, editToken = null }) {
  const imagePath = photoBlob ? await uploadPhoto(photoBlob) : null;
  const { data, error } = await supabase.rpc('add_memory', {
    p_format: format,
    p_title: (title || '').trim(),
    p_body: (body || '').trim(),
    p_author_name: (authorName || '').trim() || null,
    p_image_path: imagePath,
    p_source_file_name: sourceFileName,
    p_emotion: emotion || null,
    p_discussion_id: discussionId || null,
    p_scale: scale || null,
    p_monument_id: discussionId ? null : (monumentId || null),
    ...(editToken ? { p_edit_token: editToken } : {}),
  });
  if (error) throw error;
  return data;
}

// Not signed in: a memory can be edited or deleted while this browser window stays open (up to a
// day). The edit keys are kept in sessionStorage, which the browser clears when the window closes.
const EDIT_KEYS = 'memoryspace.editKeys';
export function newEditToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
export function windowEditKeys() {
  try { return JSON.parse(sessionStorage.getItem(EDIT_KEYS) || '[]'); } catch { return []; }
}
export function rememberEditKey(token, title) {
  try { sessionStorage.setItem(EDIT_KEYS, JSON.stringify([...windowEditKeys(), { token, title, at: Date.now() }])); } catch {}
}
export function forgetEditKey(token) {
  try { sessionStorage.setItem(EDIT_KEYS, JSON.stringify(windowEditKeys().filter((k) => k.token !== token))); } catch {}
}
export async function memoryWithToken(token) {
  const { data, error } = await supabase.rpc('memory_with_token', { p_token: token });
  if (error) throw error;
  return data;   // null once the key no longer works
}
export async function editMemoryWithToken(token, { title, body, authorName, emotion = null, scale = null }) {
  const { data, error } = await supabase.rpc('edit_memory_with_token', {
    p_token: token, p_title: (title || '').trim(), p_body: (body || '').trim(),
    p_author_name: (authorName || '').trim() || null, p_emotion: emotion, p_scale: scale,
  });
  if (error) throw error;
  return data;
}
export async function deleteMemoryWithToken(token) {
  const { error } = await supabase.rpc('delete_memory_with_token', { p_token: token });
  if (error) throw error;
}

const REPORTED_KEY = 'memoryspace.reported';
export function hasReported(id) {
  try { return JSON.parse(localStorage.getItem(REPORTED_KEY) || '[]').includes(id); } catch { return false; }
}

/** Returns 'approved' (still visible), 'pending' (now hidden for review) or 'ignored'. */
export async function reportMemory(id, reason = null) {
  const { data, error } = await supabase.rpc('report_memory', { p_memory_id: id, p_reason: reason });
  if (error) throw error;
  try {
    const list = JSON.parse(localStorage.getItem(REPORTED_KEY) || '[]');
    if (!list.includes(id)) localStorage.setItem(REPORTED_KEY, JSON.stringify([...list, id].slice(-500)));
  } catch { /* private browsing: fine */ }
  return data;
}

// ---------------------------------------------------------------------------
// Owner
// ---------------------------------------------------------------------------

export async function approveMemory(id) {
  const { error } = await supabase.rpc('approve_memory', { p_memory_id: id });
  if (error) throw error;
}

/** Deletes the memory and its photo permanently, and adds a strike to the address that posted it. */
/** Team: hide it in the Rejected list and give the poster a strike (both undone by restoreMemory). */
export async function rejectMemory(memory) {
  const { error } = await supabase.rpc('reject_memory', { p_memory_id: memory.id });
  if (error) throw error;
}

/** Team: put a rejected memory back and take back its strike. */
export async function restoreMemory(id) {
  const { error } = await supabase.rpc('restore_memory', { p_memory_id: id });
  if (error) throw error;
}

/** Team: delete a memory (and its photo) for good, with no strike. */
export async function deleteMemory(memory) {
  if (memory.image_path) await supabase.storage.from(PHOTO_BUCKET).remove([memory.image_path]);
  const { error } = await supabase.rpc('delete_memory', { p_memory_id: memory.id });
  if (error) throw error;
}

// ---------------------------------------------------------------------------
// Accounts (optional for visitors; the team signs in with these too)
// ---------------------------------------------------------------------------

/** The signed-in user, or null. */
export async function currentUser() {
  const { data } = await supabase.auth.getSession();
  return data.session?.user ?? null;
}

/** 'owner', 'moderator' or null (not on the team / not signed in). */
export async function myRole() {
  if (!(await currentUser())) return null;
  const { data, error } = await supabase.rpc('my_role');
  if (error) return null;
  return data;
}

export async function signUp(email, password) {
  const { data, error } = await supabase.auth.signUp({ email: email.trim(), password });
  if (error) throw error;
  return data; // data.session is empty if the project asks people to confirm their email first
}

export async function signIn(email, password) {
  const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
  if (error) throw error;
}

export async function signOut() {
  await supabase.auth.signOut();
}

/** Emails a link to choose a new password; the link opens redirectTo. */
export async function requestPasswordReset(email, redirectTo) {
  const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), { redirectTo });
  if (error) throw error;
}

export async function changePassword(password) {
  const { error } = await supabase.auth.updateUser({ password });
  if (error) throw error;
}

/** Your own memories, newest first, including ones waiting for review. */
export async function fetchMyMemories() {
  const user = await currentUser();
  if (!user) return [];
  const { data, error } = await supabase.from('memories').select('*').eq('user_id', user.id).order('created_at', { ascending: false });
  if (error) throw error;
  return data ?? [];
}

/** Returns 'approved' or 'pending' (flagged edits wait for review). */
export async function editMyMemory(id, { title, body, authorName, emotion, scale }) {
  const { data, error } = await supabase.rpc('edit_my_memory', {
    p_memory_id: id, p_title: (title || '').trim(), p_body: (body || '').trim(), p_author_name: (authorName || '').trim() || null,
    p_emotion: emotion || null, p_scale: scale || null,
  });
  if (error) throw error;
  return data;
}

export async function deleteMyMemory(memory) {
  if (memory.image_path) await supabase.storage.from(PHOTO_BUCKET).remove([memory.image_path]);
  const { error } = await supabase.rpc('delete_my_memory', { p_memory_id: memory.id });
  if (error) throw error;
}

/** Deletes your memories (and their photos) and your account. */
export async function deleteMyAccount() {
  const mine = await fetchMyMemories();
  const photos = mine.map((m) => m.image_path).filter(Boolean);
  if (photos.length) await supabase.storage.from(PHOTO_BUCKET).remove(photos);
  const { error } = await supabase.rpc('delete_my_account');
  if (error) throw error;
  await supabase.auth.signOut({ scope: 'local' });
}

// ---------------------------------------------------------------------------
// Drafts: team page changes (switches, colours, reaction emoji, models, monuments) are saved to a
// draft first. Team members can preview the site with the draft (any page with ?preview=draft),
// then Publish makes it all live at once. Visitors never see the draft.
// ---------------------------------------------------------------------------
const PREVIEW_KEY = 'memoryspace.previewDraft';
let draftOverlay = false;
let draftCache = null;
try {
  const q = new URLSearchParams(location.search).get('preview');
  if (q === 'draft') sessionStorage.setItem(PREVIEW_KEY, '1');
  if (q === 'live') sessionStorage.removeItem(PREVIEW_KEY);
  draftOverlay = sessionStorage.getItem(PREVIEW_KEY) === '1';
} catch {}

/** True when this page shows the draft (preview mode, or the team page). */
export function showingDraft() { return draftOverlay; }
/** The team page always shows the draft, so the forms show what will be published. */
export function setDraftOverlay(on) { draftOverlay = on; }

/** The draft's changes ({} when there are none, or for anyone not on the team). */
export async function fetchDraft({ fresh = true } = {}) {
  if (draftCache && !fresh) return draftCache;
  try {
    const { data, error } = await supabase.from('site_draft').select('changes, updated_at').eq('id', 1).maybeSingle();
    if (error) throw error;
    draftCache = data?.changes || {};
    draftCache.__updated = data?.updated_at || null;
  } catch {
    draftCache = {};
  }
  return draftCache;
}

async function overlay() {
  return draftOverlay ? fetchDraft({ fresh: true }) : null;
}

/** Number of separate changes in the draft. */
export function draftCount(changes) {
  return ['settings', 'emotions', 'scales', 'reactions', 'assets', 'monuments']
    .reduce((n, k) => n + Object.keys(changes?.[k] || {}).length, 0);
}

async function draftSet(section, key, value) {
  const { data, error } = await supabase.rpc('draft_set', { p_section: section, p_key: String(key), p_value: value });
  if (error) throw error;
  draftCache = data || {};
  window.dispatchEvent(new CustomEvent('draftchange', { detail: draftCache }));
  return draftCache;
}

/** Team: make every draft change live. */
export async function publishDraft() {
  const { data, error } = await supabase.rpc('draft_publish');
  if (error) throw error;
  const files = data?.remove_files || [];
  if (files.length) await supabase.storage.from('site-assets').remove(files);
  draftCache = {};
  window.dispatchEvent(new CustomEvent('draftchange', { detail: draftCache }));
}

/** Team: throw the draft away (and any models uploaded only to it). */
export async function discardDraft() {
  const { data, error } = await supabase.rpc('draft_discard');
  if (error) throw error;
  const files = data?.remove_files || [];
  if (files.length) await supabase.storage.from('site-assets').remove(files);
  draftCache = {};
  window.dispatchEvent(new CustomEvent('draftchange', { detail: draftCache }));
}

// Preview mode on the public pages: a bar at the top, with a way out.
if (draftOverlay && typeof document !== 'undefined' && !/owner\.html$/.test(location.pathname)) {
  const showBar = async () => {
    const changes = await fetchDraft();
    const n = draftCount(changes);
    const bar = document.createElement('div');
    bar.className = 'preview-bar';
    bar.setAttribute('role', 'status');
    bar.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);top:max(8px,env(safe-area-inset-top));z-index:2000;'
      + 'background:#ffcf6b;color:#231a05;border-radius:999px;padding:6px 8px 6px 14px;font:600 13px/1.3 system-ui,sans-serif;'
      + 'display:flex;gap:10px;align-items:center;box-shadow:0 6px 20px rgba(0,0,0,.35);max-width:calc(100vw - 16px)';
    bar.textContent = n ? `Preview: ${n} unpublished ${n === 1 ? 'change' : 'changes'}` : 'Preview: nothing unpublished (or not signed in as team)';
    const exit = document.createElement('a');
    exit.textContent = 'Exit';
    exit.href = `${location.pathname}?${new URLSearchParams([...new URLSearchParams(location.search)].filter(([k]) => k !== 'preview')).toString()}${location.search ? '&' : ''}preview=live`.replace('?&', '?');
    exit.style.cssText = 'background:#231a05;color:#ffcf6b;border-radius:999px;padding:4px 12px;text-decoration:none';
    bar.appendChild(exit);
    document.body.appendChild(bar);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', showBar); else showBar();
}

// ---------------------------------------------------------------------------
// Emotions: each has a colour the team can change
// ---------------------------------------------------------------------------
let emotionList = [];

/** All emotions in display order: [{ key, label, color }]. Cached after the first call. */
export async function fetchEmotions({ fresh = false } = {}) {
  if (emotionList.length && !fresh) return emotionList;
  const { data, error } = await supabase.from('emotions').select('key, label, color, sort').order('sort');
  if (error) throw error;
  const d = (await overlay())?.emotions || {};
  emotionList = (data ?? []).map((e) => (d[e.key] ? { ...e, ...d[e.key], _draft: true } : e));
  return emotionList;
}

/** The emotion for a key from the cached list (call fetchEmotions first), or null. */
export function emotionInfo(key) {
  return emotionList.find((e) => e.key === key) || null;
}

/** Team: saved to the draft (Publish makes it live). */
export async function setEmotionColor(key, color) {
  await draftSet('emotions', key, { color });
  emotionList = emotionList.map((e) => (e.key === key ? { ...e, color, _draft: true } : e));
}

// ---------------------------------------------------------------------------
// Unreal models uploaded from the team page: monument (base), monument_float, memory, altar (base), altar_float
// ---------------------------------------------------------------------------
const ASSET_BUCKET = 'site-assets';

/** { monument: {path, size_bytes, updated_at, url}, memory: {...} } — missing keys mean "not uploaded". */
export async function fetchSiteAssets() {
  const { data, error } = await supabase.from('site_assets').select('*');
  if (error) throw error;
  const out = {};
  for (const row of data ?? []) {
    out[row.name] = { ...row, url: supabase.storage.from(ASSET_BUCKET).getPublicUrl(row.path).data.publicUrl };
  }
  const d = (await overlay())?.assets || {};
  for (const [name, v] of Object.entries(d)) {
    if (v.removed) { delete out[name]; continue; }
    out[name] = { name, path: v.path, size_bytes: v.size_bytes, updated_at: draftCache?.__updated, _draft: true,
      url: supabase.storage.from(ASSET_BUCKET).getPublicUrl(v.path).data.publicUrl };
  }
  return out;
}

/** What the draft does to each model: { name: 'new' | 'removed' }. */
export async function draftAssetChanges() {
  const d = (await fetchDraft())?.assets || {};
  return Object.fromEntries(Object.entries(d).map(([k, v]) => [k, v.removed ? 'removed' : 'new']));
}

/** Owners: upload a .glb as the monument or the memory object, replacing the previous one. */
/** 3D formats the site can show. GLB keeps materials, textures and animation best. */
export const MODEL_FORMATS = {
  glb: 'model/gltf-binary', gltf: 'model/gltf+json', fbx: 'application/octet-stream', obj: 'text/plain',
  stl: 'model/stl', ply: 'application/octet-stream', dae: 'model/vnd.collada+xml', '3mf': 'model/3mf', usdz: 'model/vnd.usdz+zip',
};

/** Quick check that a file really is the 3D format its name says. Returns the extension. */
async function checkModelFile(file) {
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  if (!MODEL_FORMATS[ext]) {
    throw new Error(`.${ext} files can’t be used. Use one of: ${Object.keys(MODEL_FORMATS).map((e) => `.${e}`).join(', ')}.`);
  }
  const head = new Uint8Array(await file.slice(0, 64).arrayBuffer());
  const text = new TextDecoder('latin1').decode(head);
  const ok = {
    glb: () => text.startsWith('glTF'),
    gltf: () => text.trimStart().startsWith('{'),
    fbx: () => text.startsWith('Kaydara FBX Binary') || /FBX|;|\{/.test(text),
    dae: () => /<\?xml|<COLLADA/i.test(text),
    '3mf': () => text.startsWith('PK'),
    usdz: () => text.startsWith('PK'),
    ply: () => text.startsWith('ply'),
  }[ext];
  if (ok && !ok()) throw new Error(`That doesn’t look like a .${ext} file. Try exporting it again.`);
  if (ext === 'gltf') {
    const json = await file.text();
    if (/"uri"\s*:\s*"(?!data:)/.test(json)) {
      throw new Error('This .gltf points to separate files (textures or .bin), which can’t be uploaded with it. Export as .glb (one file) instead.');
    }
  }
  return ext;
}

export async function uploadSiteAsset(name, file) {
  const ext = await checkModelFile(file);
  // Saved to the draft: the file is uploaded now, and goes live when the draft is published.
  const earlierDraft = (await fetchDraft())?.assets?.[name]?.path;
  const path = `${name}-${Date.now()}.${ext}`;
  const { error: upError } = await supabase.storage.from(ASSET_BUCKET).upload(path, file, { contentType: MODEL_FORMATS[ext], upsert: false });
  if (upError) throw upError;
  try { await draftSet('assets', name, { path, size_bytes: file.size }); }
  catch (err) { await supabase.storage.from(ASSET_BUCKET).remove([path]); throw err; }
  if (earlierDraft) await supabase.storage.from(ASSET_BUCKET).remove([earlierDraft]);
}

/** Owners: go back to the default (assets/ folder file, or the built-in placeholder). */
export async function removeSiteAsset(name) {
  // In the draft: drop a not-yet-published upload, or mark the live one to be removed on Publish.
  const earlierDraft = (await fetchDraft())?.assets?.[name]?.path;
  const { data } = await supabase.from('site_assets').select('name').eq('name', name).maybeSingle();
  await draftSet('assets', name, data ? { removed: true } : null);
  if (earlierDraft) await supabase.storage.from(ASSET_BUCKET).remove([earlierDraft]);
}

/** Owners: undo the draft change to a model (keep the live one). */
export async function undoAssetDraft(name) {
  const earlierDraft = (await fetchDraft())?.assets?.[name]?.path;
  await draftSet('assets', name, null);
  if (earlierDraft) await supabase.storage.from(ASSET_BUCKET).remove([earlierDraft]);
}

// ---------------------------------------------------------------------------
// Site settings: on/off switches the team flips on the team page
// ---------------------------------------------------------------------------
export const SETTINGS_DEFAULTS = {
  main_monument_visible: true, allow_main_memories: true, allow_discussions: true, allow_discussion_memories: true,
  allow_pinning: true, allow_nearby_altars: true, allow_altar_resize: true, pin_after_memories: 10, monument_glow_after: 5, altar_glow_after: 5, visit_points: 10, memory_points: 5, revisit_days: 7, reaction_points: 1, max_reaction_points_day: 20, address_within_km: 25, allow_photos: true, allow_documents: true, allow_reactions: true,
  allow_signups: true, approve_photos: true, approve_discussions: false, approve_all_memories: false,
};
let settingsCache = null;

/** The current switches (defaults if they can't be loaded). */
export async function fetchSettings({ fresh = false } = {}) {
  if (settingsCache && !fresh) return settingsCache;
  try {
    const { data, error } = await supabase.from('site_settings').select('*').eq('id', 1).maybeSingle();
    if (error) throw error;
    settingsCache = { ...SETTINGS_DEFAULTS, ...(data || {}), ...((await overlay())?.settings || {}) };
  } catch {
    settingsCache = { ...SETTINGS_DEFAULTS };
  }
  return settingsCache;
}

/** Team: saved to the draft (Publish makes it live). Switching back to the live value drops it. */
export async function saveSetting(key, value) {
  const { data } = await supabase.from('site_settings').select(key).eq('id', 1).maybeSingle();
  await draftSet('settings', key, data && data[key] === value ? null : value);
  settingsCache = { ...(settingsCache || SETTINGS_DEFAULTS), [key]: value };
  return settingsCache;
}

// ---------------------------------------------------------------------------
// Discussions (mini altars)
// ---------------------------------------------------------------------------
export async function fetchDiscussions() {
  const { data, error } = await supabase.from('discussions')
    .select('id, title, topic, status, latitude, longitude, indoor, created_at')
    .eq('status', 'approved').order('created_at', { ascending: false });
  if (error) throw error;
  return data ?? [];
}

/** One discussion (approved, or your own / any for the team), or null. */
export async function fetchDiscussion(id) {
  const { data, error } = await supabase.from('discussions')
    .select('id, title, topic, status, latitude, longitude, indoor, created_at').eq('id', id).maybeSingle();
  if (error) throw error;
  return data;
}

/** How many approved memories each discussion has: { id: count }. */
export async function fetchDiscussionCounts() {
  const { data, error } = await supabase.from('memories').select('discussion_id').eq('status', 'approved').not('discussion_id', 'is', null);
  if (error) return {};
  const counts = {};
  for (const r of data ?? []) counts[r.discussion_id] = (counts[r.discussion_id] || 0) + 1;
  return counts;
}

/** Returns { id, status: 'approved' | 'pending' }. */
export async function createDiscussion({ title, topic, latitude = null, longitude = null, indoor = false }) {
  const { data, error } = await supabase.rpc('create_discussion', {
    p_title: (title || '').trim(), p_topic: (topic || '').trim(),
    p_latitude: latitude, p_longitude: longitude, p_indoor: Boolean(indoor),
  });
  if (error) throw error;
  return data;
}

export async function reportDiscussion(id) {
  const { data, error } = await supabase.rpc('report_discussion', { p_discussion_id: id, p_reason: null });
  if (error) throw error;
  return data;
}

/** Your own discussions (signed in), any status. */
export async function fetchMyDiscussions() {
  const user = await currentUser();
  if (!user) return [];
  const { data, error } = await supabase.from('discussions').select('*').eq('user_id', user.id).order('created_at', { ascending: false });
  if (error) throw error;
  return data ?? [];
}

async function removePhotosOfDiscussion(id) {
  const { data } = await supabase.from('memories').select('image_path').eq('discussion_id', id).not('image_path', 'is', null);
  const paths = (data ?? []).map((r) => r.image_path).filter(Boolean);
  if (paths.length) await supabase.storage.from(PHOTO_BUCKET).remove(paths);
}

// ---------------------------------------------------------------------------
// Connection points and rewards
// ---------------------------------------------------------------------------
/** Signed in: a visit to a main monument or pinned shrine, seen through the camera at its spot. */
export async function awardVisit(placeType, placeId, { lat, lon, accuracy }) {
  const { data, error } = await supabase.rpc('award_visit', {
    p_place_type: placeType, p_place_id: placeId, p_latitude: lat, p_longitude: lon, p_accuracy: accuracy ?? null,
  });
  if (error) throw error;
  return data;
}

/** Signed in: your points, history, the rewards and your claims. */
export async function fetchMyPoints() {
  const user = await currentUser();
  if (!user) return null;
  const [events, rewards, claims] = await Promise.all([
    supabase.from('point_events').select('*').eq('user_id', user.id).order('created_at', { ascending: false }),
    supabase.from('rewards').select('*').eq('active', true).order('points_needed'),
    supabase.from('reward_claims').select('*').eq('user_id', user.id),
  ]);
  const err = events.error || rewards.error || claims.error;
  if (err) throw err;
  const list = events.data ?? [];
  const earned = list.reduce((n, e) => n + e.points, 0);
  const spent = (claims.data ?? []).reduce((n, c) => n + (c.points_spent || 0), 0);
  // total: points left to spend (earned minus spent on rewards).
  return { earned, spent, total: earned - spent, events: list, rewards: rewards.data ?? [], claims: claims.data ?? [] };
}

/**
 * Signed in, just after adding a memory: if you're at the monument's (or pinned shrine's) spot, it
 * counts as added in person and earns the bonus. Returns { in_person, points, pending } or null.
 */
/** Signed in: has this account unlocked shrines (a memory on a discussion, a carried-over unlock, or team)? */
export async function shrinesUnlockedForMe() {
  const { data, error } = await supabase.rpc('shrines_unlocked');
  return error ? false : Boolean(data);
}

/** Signed in: carry a device's shrine unlock over to the account. */
export async function unlockShrinesForMe() {
  const { error } = await supabase.rpc('unlock_shrines');
  return !error;
}

export async function memoryInPerson() {
  if (!(await currentUser()) || !navigator.geolocation) return null;
  const pos = await new Promise((resolve) => navigator.geolocation.getCurrentPosition(resolve, () => resolve(null),
    { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 }));
  if (!pos) return null;
  const { data, error } = await supabase.rpc('memory_in_person', {
    p_memory_id: null, p_latitude: pos.coords.latitude, p_longitude: pos.coords.longitude, p_accuracy: pos.coords.accuracy,
  });
  return error ? null : data;
}

export async function claimReward(id) {
  const { error } = await supabase.rpc('claim_reward', { p_reward_id: id });
  if (error) throw error;
}

/** Team: every reward (active or not). */
/** Is this text a badge the database will take (1–8 characters, emoji/symbols only)? */
export function isBadge(text) {
  const t = (text || '').trim();
  return t.length >= 1 && t.length <= 8 && !/[\p{L}\p{N}\s<>&"'`\\]/u.test(t);
}

/** Signed in: { badges: [{ reward_id, badge, title }], wearing: reward_id | null }. */
export async function fetchMyBadges() {
  const { data, error } = await supabase.rpc('my_badges');
  if (error) throw error;
  return data ?? { badges: [], wearing: null };
}

/** Signed in: wear one of your badges (null = none). Returns { badge, badge_title } now worn. */
export async function setMyBadge(rewardId) {
  const { data, error } = await supabase.rpc('set_my_badge', { p_reward_id: rewardId });
  if (error) throw error;
  return data;
}

/** Signed in: show your badge title next to the emoji (true), or only when someone taps the emoji (false). */
export async function setBadgeTitleInline(inline) {
  const { error } = await supabase.rpc('set_badge_title_inline', { p_inline: inline });
  if (error) throw error;
}

export async function fetchAllRewards() {
  const { data, error } = await supabase.from('rewards').select('*').order('points_needed');
  if (error) throw error;
  return data ?? [];
}
export async function saveReward(reward) {
  const row = { title: reward.title, description: reward.description || '', points_needed: reward.points_needed, active: reward.active !== false,
    badge: (reward.badge || '').trim() || null,
    badge_title: (reward.badge || '').trim() ? ((reward.badge_title || '').trim().slice(0, 24) || null) : null };
  const { error } = reward.id
    ? await supabase.from('rewards').update(row).eq('id', reward.id)
    : await supabase.from('rewards').insert(row);
  if (error) throw error;
}
export async function deleteReward(id) {
  const { error } = await supabase.from('rewards').delete().eq('id', id);
  if (error) throw error;
}
export async function fetchRewardClaims() {
  const { data, error } = await supabase.rpc('team_reward_claims');
  if (error) throw error;
  return data ?? [];
}
export async function markRewardGiven(id, given = true) {
  const { error } = await supabase.rpc('mark_reward_given', { p_claim_id: id, p_given: given });
  if (error) throw error;
}

/**
 * Creators (signed in): pin your discussion to a spot, once it has enough memories
 * (settings.pin_after_memories). Pass null to unpin.
 */
export async function pinMyDiscussion(id, spot) {
  const { error } = await supabase.rpc('pin_my_discussion', {
    p_discussion_id: id,
    p_latitude: spot?.lat ?? null, p_longitude: spot?.lon ?? null, p_indoor: Boolean(spot?.indoor),
  });
  if (error) throw error;
}

export async function deleteMyDiscussion(id) {
  await removePhotosOfDiscussion(id);
  const { error } = await supabase.rpc('delete_my_discussion', { p_discussion_id: id });
  if (error) throw error;
}

export async function approveDiscussion(id) {
  const { error } = await supabase.rpc('approve_discussion', { p_discussion_id: id });
  if (error) throw error;
}

/** Team: hide the discussion in the Rejected list and give whoever started it a strike. */
export async function rejectDiscussion(id) {
  const { error } = await supabase.rpc('reject_discussion', { p_discussion_id: id });
  if (error) throw error;
}

/** Team: bring a rejected discussion back and take back its strike. */
export async function restoreDiscussion(id) {
  const { error } = await supabase.rpc('restore_discussion', { p_discussion_id: id });
  if (error) throw error;
}

/** Team: delete a discussion, its memories and their photos for good, with no strike. */
export async function deleteDiscussion(id) {
  await removePhotosOfDiscussion(id);
  const { error } = await supabase.rpc('delete_discussion', { p_discussion_id: id });
  if (error) throw error;
}

/** Links for sharing a discussion. */
export function discussionLinks(id) {
  return {
    view: new URL(`view.html?d=${id}`, location.href).href,
    add: new URL(`add.html?d=${id}`, location.href).href,
  };
}

// ---------------------------------------------------------------------------
// The 8 slider colours (1 = very positive ... 8 = very negative)
// ---------------------------------------------------------------------------
let scaleList = [];
export async function fetchScaleColors({ fresh = false } = {}) {
  if (scaleList.length && !fresh) return scaleList;
  const { data, error } = await supabase.from('scale_colors').select('level, label, color').order('level');
  if (error) throw error;
  const d = (await overlay())?.scales || {};
  scaleList = (data ?? []).map((s) => (d[s.level] ? { ...s, ...d[s.level], _draft: true } : s));
  return scaleList;
}
export function scaleInfo(level) {
  return scaleList.find((s) => s.level === Number(level)) || null;
}
/** Team: saved to the draft (Publish makes it live). */
export async function setScaleColor(level, { color, label }) {
  const changes = {};
  if (color) changes.color = color;
  if (label) changes.label = label;
  await draftSet('scales', level, changes);
  scaleList = scaleList.map((s) => (s.level === level ? { ...s, ...changes, _draft: true } : s));
}

// ---------------------------------------------------------------------------
// Emoji reactions
// ---------------------------------------------------------------------------
let reactionList = [];
/**
 * The reactions people can give. With a draft (team page / preview): new ones are added, and
 * removed ones are left out, or kept and marked _removed with includeRemoved (the team page).
 */
export async function fetchReactionTypes({ fresh = false, includeRemoved = false } = {}) {
  if (reactionList.length && !fresh && !includeRemoved) return reactionList;
  const { data, error } = await supabase.from('reaction_types').select('key, emoji, label, color, sort').order('sort');
  if (error) throw error;
  const d = (await overlay())?.reactions || {};
  const all = (data ?? []).map((r) => (d[r.key]
    ? { ...r, ...d[r.key], _draft: true, _removed: Boolean(d[r.key].removed) } : r));
  for (const [key, v] of Object.entries(d)) {
    if (v.new && !all.some((r) => r.key === key)) all.push({ key, emoji: v.emoji, label: v.label || '', color: v.color || '#FFFFFF', sort: 999, _draft: true, _new: true });
  }
  reactionList = all.filter((r) => !r._removed);
  return includeRemoved ? all : reactionList;
}
export function reactionTypes() { return reactionList; }

export async function setReactionColor(key, color) {
  const { data, error } = await supabase.from('reaction_types').update({ color, updated_at: new Date().toISOString() }).eq('key', key).select();
  if (error) throw error;
  if (!data?.length) throw new Error('Only the team can change reactions.');
  reactionList = reactionList.map((r) => (r.key === key ? { ...r, color } : r));
}

/** Team: saved to the draft (Publish makes it live). */
export async function setReactionEmoji(key, emoji) {
  await draftSet('reactions', key, { emoji });
  reactionList = reactionList.map((r) => (r.key === key ? { ...r, emoji, _draft: true } : r));
}

/** Team: change a reaction's name or colour (to the draft). */
export async function setReactionDetails(key, changes) {
  await draftSet('reactions', key, changes);
}

/** Team: add a reaction (to the draft). Returns its key. */
export async function addReactionType({ emoji, label = '', color = '#FFFFFF' }) {
  const letters = 'abcdefghijklmnopqrstuvwxyz';
  const key = `r_${Array.from(crypto.getRandomValues(new Uint8Array(8)), (n) => letters[n % 26]).join('')}`;
  await draftSet('reactions', key, { new: true, emoji: emoji.trim(), label: label.trim(), color });
  return key;
}

/** Team: remove a reaction (to the draft); a new one not yet published is just dropped. */
export async function removeReactionType(key, isNew = false) {
  await draftSet('reactions', key, isNew ? null : { removed: true });
}

/** Team: undo removing a reaction (keeps any other draft changes to it). */
export async function keepReactionType(key) {
  const draft = await fetchDraft();
  const { removed, ...rest } = draft?.reactions?.[key] || {};
  await draftSet('reactions', key, null);
  if (Object.keys(rest).length) await draftSet('reactions', key, rest);
}

/** A random id kept on this device, so people without an account count once per reaction. */
export function deviceId() {
  const KEY = 'memoryspace.device';
  try {
    let id = localStorage.getItem(KEY);
    if (!id) { id = crypto.randomUUID(); localStorage.setItem(KEY, id); }
    return id;
  } catch {
    return (window.__msDevice ||= crypto.randomUUID());
  }
}

/** Adds your reaction, or takes it back if you'd already given it. Returns { counts, mine }. */
export async function reactToMemory(memoryId, reaction) {
  const { data, error } = await supabase.rpc('react_memory', { p_memory_id: memoryId, p_reaction: reaction, p_device: deviceId() });
  if (error) throw error;
  return data;
}

/** Reactions you've given for these memories: Set of "memoryId:reaction". */
export async function myReactions(memoryIds) {
  if (!memoryIds.length) return new Set();
  const { data, error } = await supabase.rpc('my_reactions', { p_memory_ids: memoryIds, p_device: deviceId() });
  if (error) return new Set();
  return new Set((data ?? []).map((r) => `${r.memory_id}:${r.reaction}`));
}

export function friendlyError(err) {
  const msg = (err && (err.message || err.error_description)) || String(err);
  const coded = msg.match(/^(BLOCKED|RATE|TOO_LONG|CLOSED|NEEDS_SCALE|TOO_CLOSE):\s*(.*)$/);
  if (coded) return coded[2];
  if (/Failed to fetch|NetworkError|network/i.test(msg)) return 'No connection. Check your internet and try again.';
  if (/exceeded the maximum allowed size|Payload too large|413/i.test(msg)) return 'That file is too big (the limit is 50 MB). Reduce polygons or texture sizes in Unreal and export again.';
  if (/row-level security|permission denied|401|403/i.test(msg)) return 'Not allowed. (Some actions need you to sign in.)';
  if (/Invalid login credentials/i.test(msg)) return 'Wrong email or password.';
  if (/rate limit|over_email_send_rate_limit|For security purposes/i.test(msg)) return 'Too many emails were sent recently. Please wait about an hour and try again.';
  if (/New password should be different/i.test(msg)) return 'Choose a password you haven’t used for this account before.';
  if (/User already registered/i.test(msg)) return 'There’s already an account with that email. Sign in instead.';
  if (/Password should be/i.test(msg)) return 'Use a longer password (at least 8 characters).';
  if (/not authorized|sending confirmation|Signups not allowed/i.test(msg)) return 'New accounts can’t be created right now. Please try again later.';
  return msg;
}
