// Talks to the shared Supabase database (same tables the Unreal app uses later).
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import { CONFIG } from './config.js';

export const supabase = createClient(CONFIG.supabaseUrl, CONFIG.supabaseKey);
const PHOTO_BUCKET = 'memory-images';

export function isConfigured() {
  return !CONFIG.supabaseUrl.includes('YOUR-PROJECT') && !CONFIG.supabaseKey.startsWith('YOUR-');
}

/** The single statue row: where it's mounted, which way it faces, hint, indoor, mounted on/off. */
export async function fetchStatue() {
  const { data, error } = await supabase.from('statue').select('*').eq('id', 1).maybeSingle();
  if (error) throw error;
  return data;
}

/** Approved memories, in arrival order (slot_index never changes, so positions on the monument are permanent). */
export async function fetchMemories() {
  const { data, error } = await supabase
    .from('memories')
    .select('id, slot_index, format, title, body, author_name, image_path, source_file_name, created_at, emotion')
    .eq('status', 'approved')
    .order('slot_index', { ascending: true });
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
export async function addMemory({ format, title, body, authorName = '', photoBlob = null, sourceFileName = null, emotion = null }) {
  const imagePath = photoBlob ? await uploadPhoto(photoBlob) : null;
  const { data, error } = await supabase.rpc('add_memory', {
    p_format: format,
    p_title: (title || '').trim(),
    p_body: (body || '').trim(),
    p_author_name: (authorName || '').trim() || null,
    p_image_path: imagePath,
    p_source_file_name: sourceFileName,
    p_emotion: emotion || null,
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
export async function rejectMemory(memory) {
  if (memory.image_path) {
    await supabase.storage.from(PHOTO_BUCKET).remove([memory.image_path]);
  }
  const { error } = await supabase.rpc('reject_memory', { p_memory_id: memory.id });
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
export async function editMyMemory(id, { title, body, authorName, emotion }) {
  const { data, error } = await supabase.rpc('edit_my_memory', {
    p_memory_id: id, p_title: (title || '').trim(), p_body: (body || '').trim(), p_author_name: (authorName || '').trim() || null,
    p_emotion: emotion || null,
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
// Unreal models uploaded from the team page ('monument' and 'memory')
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

export function friendlyError(err) {
  const msg = (err && (err.message || err.error_description)) || String(err);
  const coded = msg.match(/^(BLOCKED|RATE|TOO_LONG):\s*(.*)$/);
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
