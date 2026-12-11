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
export async function fetchStatue(id = null) {
  let query = supabase.from('statue').select('*');
  query = id ? query.eq('id', id) : query.order('id').limit(1);
  const { data, error } = await query.maybeSingle();
  if (error) throw error;
  return data;
}

/** All main monuments, oldest first. */
export async function fetchMonuments() {
  const { data, error } = await supabase.from('statue').select('*').order('id');
  if (error) throw error;
  return data ?? [];
}

/** Owners: a new (unmounted) monument. Returns its row. */
export async function createMonument(title) {
  const { data, error } = await supabase.from('statue').insert({ title: (title || '').trim() || 'New monument' }).select();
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
    .select('id, slot_index, format, title, body, author_name, image_path, source_file_name, created_at, emotion, discussion_id, scale, reactions, monument_id')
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
export async function addMemory({ format, title, body, authorName = '', photoBlob = null, sourceFileName = null, emotion = null, discussionId = null, scale = null, monumentId = null }) {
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
  });
  if (error) throw error;
  return data;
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
// Emotions: each has a colour the team can change
// ---------------------------------------------------------------------------
let emotionList = [];

/** All emotions in display order: [{ key, label, color }]. Cached after the first call. */
export async function fetchEmotions({ fresh = false } = {}) {
  if (emotionList.length && !fresh) return emotionList;
  const { data, error } = await supabase.from('emotions').select('key, label, color, sort').order('sort');
  if (error) throw error;
  emotionList = data ?? [];
  return emotionList;
}

/** The emotion for a key from the cached list (call fetchEmotions first), or null. */
export function emotionInfo(key) {
  return emotionList.find((e) => e.key === key) || null;
}

export async function setEmotionColor(key, color) {
  const { data, error } = await supabase.from('emotions').update({ color, updated_at: new Date().toISOString() }).eq('key', key).select();
  if (error) throw error;
  if (!data?.length) throw new Error('Only the team can change colours.');
  emotionList = emotionList.map((e) => (e.key === key ? { ...e, color } : e));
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
  return out;
}

/** Owners: upload a .glb as the monument or the memory object, replacing the previous one. */
export async function uploadSiteAsset(name, file) {
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  if (String.fromCharCode(...head) !== 'glTF') throw new Error('That isn’t a .glb file. In Unreal, export as glTF binary (.glb).');
  const previous = (await fetchSiteAssets())[name];
  const path = `${name}-${Date.now()}.glb`;
  const { error: upError } = await supabase.storage.from(ASSET_BUCKET).upload(path, file, { contentType: 'model/gltf-binary', upsert: false });
  if (upError) throw upError;
  const { error } = await supabase.from('site_assets').upsert({ name, path, size_bytes: file.size, updated_at: new Date().toISOString() });
  if (error) { await supabase.storage.from(ASSET_BUCKET).remove([path]); throw error; }
  if (previous?.path) await supabase.storage.from(ASSET_BUCKET).remove([previous.path]);
}

/** Owners: go back to the default (assets/ folder file, or the built-in placeholder). */
export async function removeSiteAsset(name) {
  const previous = (await fetchSiteAssets())[name];
  const { error } = await supabase.from('site_assets').delete().eq('name', name);
  if (error) throw error;
  if (previous?.path) await supabase.storage.from(ASSET_BUCKET).remove([previous.path]);
}

// ---------------------------------------------------------------------------
// Site settings: on/off switches the team flips on the team page
// ---------------------------------------------------------------------------
export const SETTINGS_DEFAULTS = {
  main_monument_visible: true, allow_main_memories: true, allow_discussions: true, allow_discussion_memories: true,
  allow_pinning: true, allow_nearby_altars: true, allow_altar_resize: true, allow_photos: true, allow_documents: true, allow_reactions: true,
  allow_signups: true, approve_photos: true, approve_discussions: false, approve_all_memories: false,
};
let settingsCache = null;

/** The current switches (defaults if they can't be loaded). */
export async function fetchSettings({ fresh = false } = {}) {
  if (settingsCache && !fresh) return settingsCache;
  try {
    const { data, error } = await supabase.from('site_settings').select('*').eq('id', 1).maybeSingle();
    if (error) throw error;
    settingsCache = { ...SETTINGS_DEFAULTS, ...(data || {}) };
  } catch {
    settingsCache = { ...SETTINGS_DEFAULTS };
  }
  return settingsCache;
}

export async function saveSetting(key, value) {
  const { data, error } = await supabase.from('site_settings').update({ [key]: value, updated_at: new Date().toISOString() }).eq('id', 1).select();
  if (error) throw error;
  if (!data?.length) throw new Error('Only the team can change settings.');
  settingsCache = { ...SETTINGS_DEFAULTS, ...data[0] };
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
  scaleList = data ?? [];
  return scaleList;
}
export function scaleInfo(level) {
  return scaleList.find((s) => s.level === Number(level)) || null;
}
export async function setScaleColor(level, { color, label }) {
  const changes = { updated_at: new Date().toISOString() };
  if (color) changes.color = color;
  if (label) changes.label = label;
  const { data, error } = await supabase.from('scale_colors').update(changes).eq('level', level).select();
  if (error) throw error;
  if (!data?.length) throw new Error('Only the team can change colours.');
  scaleList = scaleList.map((s) => (s.level === level ? { ...s, ...changes } : s));
}

// ---------------------------------------------------------------------------
// Emoji reactions
// ---------------------------------------------------------------------------
let reactionList = [];
export async function fetchReactionTypes({ fresh = false } = {}) {
  if (reactionList.length && !fresh) return reactionList;
  const { data, error } = await supabase.from('reaction_types').select('key, emoji, label, color, sort').order('sort');
  if (error) throw error;
  reactionList = data ?? [];
  return reactionList;
}
export function reactionTypes() { return reactionList; }

export async function setReactionColor(key, color) {
  const { data, error } = await supabase.from('reaction_types').update({ color, updated_at: new Date().toISOString() }).eq('key', key).select();
  if (error) throw error;
  if (!data?.length) throw new Error('Only the team can change reactions.');
  reactionList = reactionList.map((r) => (r.key === key ? { ...r, color } : r));
}

export async function setReactionEmoji(key, emoji) {
  const { data, error } = await supabase.from('reaction_types').update({ emoji, updated_at: new Date().toISOString() }).eq('key', key).select();
  if (error) throw error;
  if (!data?.length) throw new Error('Only the team can change reactions.');
  reactionList = reactionList.map((r) => (r.key === key ? { ...r, emoji } : r));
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
  const coded = msg.match(/^(BLOCKED|RATE|TOO_LONG|CLOSED|NEEDS_SCALE):\s*(.*)$/);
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
