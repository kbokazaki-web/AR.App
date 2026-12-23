// Team page. Owners: mount / move / unmount the monument, moderate, manage the team.
// Moderators: moderate only. Signed-in accounts that aren't on the team can join with an invite code.
import { supabase, emotionInfo, scaleInfo, fetchTeamMonuments as fetchMonuments, createMonument, deleteMonument, monumentLinks, isConfigured, friendlyError, approveMemory, rejectMemory, restoreMemory, deleteMemory, photoUrl, myRole, currentUser, signOut, fetchEmotions, setEmotionColor, fetchSiteAssets, uploadSiteAsset, removeSiteAsset,
  fetchSettings, saveSetting, fetchScaleColors, setScaleColor, fetchReactionTypes, setReactionEmoji, setReactionDetails, addReactionType, removeReactionType, keepReactionType,
  setDraftOverlay, fetchDraft, draftCount, publishDraft, discardDraft, saveMonument, draftAssetChanges, undoAssetDraft,
  fetchAllRewards, saveReward, isBadge, deleteReward, fetchRewardClaims, markRewardGiven,
  approveDiscussion, rejectDiscussion, restoreDiscussion, deleteDiscussion, discussionLinks } from './backend.js';
import { compassText, moveByMeters } from './geo.js';
import { placeSearchBox } from './place-search.js';
import { renderQrs } from './share.js';
import { openReader, closeReader, formatDate, el, emotionTag, feelingTag, badgeTag } from './reader.js';

const $ = (id) => document.getElementById(id);
const L = window.L; // Leaflet (loaded by owner.html)

// This page shows (and edits) the draft: changes wait there until Publish.
setDraftOverlay(true);
const DRAFT_NOTE = 'Saved to the draft: preview it, then Publish to make it live.';

let statue = null;
let role = null;
let map = null;
let marker = null;
let facingLine = null;

function status(id, text, kind = '') {
  const s = typeof id === 'string' ? $(id) : id;
  if (!s) return;
  s.textContent = text;
  s.classList.remove('ok', 'error');
  s.classList.add('status');
  if (kind) s.classList.add(kind);
  s.hidden = !text;
}

// ---------------------------------------------------------------------------
// Sign in / out (the session is remembered by the browser)
// ---------------------------------------------------------------------------
async function showForSession() {
  const user = isConfigured() ? await currentUser() : null;
  role = user ? await myRole() : null;
  $('signin').hidden = Boolean(user);
  $('join').hidden = !(user && !role);
  $('tools').hidden = !role;
  if (user && !role) $('join-who').textContent = `Signed in as ${user.email}.`;
  if (role) await loadTools(user);
}

document.querySelectorAll('.signout').forEach((b) => b.addEventListener('click', async () => {
  await signOut();
  location.reload();
}));

$('join-button').addEventListener('click', async () => {
  status('join-status', '');
  const code = $('invite-code').value.trim();
  if (!code) { status('join-status', 'Enter the code an owner gave you.', 'error'); return; }
  const { error } = await supabase.rpc('join_team', { p_code: code });
  if (error) { status('join-status', friendlyError(error), 'error'); return; }
  showForSession();
});

// ---------------------------------------------------------------------------
// Map + facing direction
// ---------------------------------------------------------------------------
function headingDeg() { return Number($('heading').value); }

function updateFacing() {
  const h = headingDeg();
  $('heading-value').textContent = `${h}°`;
  $('heading-name').textContent = `(faces ${compassText(h)})`;
  if (!marker) return;
  const { lat, lng } = marker.getLatLng();
  const tip = moveByMeters(lat, lng, Math.cos((h * Math.PI) / 180) * 8, Math.sin((h * Math.PI) / 180) * 8);
  facingLine.setLatLngs([[lat, lng], [tip.lat, tip.lon]]);
  $('coords').textContent = `${lat.toFixed(6)}, ${lng.toFixed(6)}`;
}

function initMap(lat, lon) {
  const streets = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, attribution: '&copy; OpenStreetMap contributors',
  });
  const satellite = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
    maxZoom: 19, attribution: 'Imagery &copy; Esri',
  });
  map = L.map('map', { layers: [satellite], zoomControl: true }).setView([lat, lon], 19);
  L.control.layers({ Satellite: satellite, Streets: streets }).addTo(map);

  marker = L.marker([lat, lon], { draggable: true }).addTo(map);
  facingLine = L.polyline([], { color: '#ffcf6b', weight: 4 }).addTo(map);
  marker.on('drag', updateFacing);
  map.on('click', (e) => { marker.setLatLng(e.latlng); updateFacing(); });
  updateFacing();
}

$('heading').addEventListener('input', updateFacing);

// Type a location: jump the pin there and fill in the city and address (saved with "Mount it here").
$('monument-search').appendChild(placeSearchBox({
  label: 'Find an address',
  placeholder: 'e.g. 200 N Spring St, Los Angeles',
  onPick: (p) => {
    if (!marker) return;
    marker.setLatLng([p.lat, p.lon]);
    map.setView([p.lat, p.lon], 19);
    updateFacing();
    if (p.city) $('monument-city').value = p.city;
    if (p.address) $('monument-address').value = p.address;
    status('save-status', 'Pin moved to that address. Drag it onto the exact spot if needed, then tap “Mount it here”.');
  },
}));

$('use-location').addEventListener('click', () => {
  status('save-status', 'Getting your location...');
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const { latitude, longitude, accuracy } = pos.coords;
      marker.setLatLng([latitude, longitude]);
      map.setView([latitude, longitude], 19);
      updateFacing();
      if (accuracy > 20) {
        status('save-status', `Pin moved to you, but your location is only accurate to ±${Math.round(accuracy)} m (common indoors). Drag the pin onto the exact spot on the satellite map before mounting.`, 'error');
      } else {
        status('save-status', `Pin moved to you (GPS ±${Math.round(accuracy)} m). Fine-tune it on the map if needed.`);
      }
    },
    () => status('save-status', 'Couldn’t get your location. Allow location access, or drag the pin.', 'error'),
    { enableHighAccuracy: true, timeout: 20000 }
  );
});

// ---------------------------------------------------------------------------
// Mount / move / unmount
// ---------------------------------------------------------------------------
async function saveStatue(changes, successText) {
  if (!statue) return;
  status('save-status', 'Saving...');
  try {
    statue = await saveMonument(statue.id, changes);
  } catch (error) { status('save-status', friendlyError(error), 'error'); return; }
  monuments = monuments.map((m) => (m.id === statue.id ? statue : m));
  renderMonumentPicker();
  renderMountState();
  status('save-status', `${successText} ${DRAFT_NOTE}`, 'ok');
}

// ---------------------------------------------------------------------------
// Several monuments: pick which one to edit, create, rename, delete, links/QR codes
// ---------------------------------------------------------------------------
let monuments = [];
function renderMonumentPicker() {
  const pick = $('monument-pick');
  pick.replaceChildren(...monuments.map((m) => new Option(`${m.title}${m.mounted ? '' : ' (not mounted)'}`, String(m.id))));
  if (statue) pick.value = String(statue.id);
  $('monument-delete').hidden = monuments.length < 2;
}

/** Shows one monument in the form: name, map pin, facing, hint, indoor, links. */
async function selectMonument(id) {
  statue = monuments.find((m) => m.id === id) || monuments[0] || null;
  renderMonumentPicker();
  renderMountState();
  if (!statue) return;
  $('monument-title').value = statue.title || '';
  $('heading').value = Math.round(statue.heading_deg || 0);
  $('hint').value = statue.location_hint || '';
  $('monument-city').value = statue.city || '';
  $('monument-address').value = statue.address || '';
  $('fill-address-note').hidden = true;
  $('indoor').checked = Boolean(statue.indoor);
  if (map && statue.latitude != null) { marker.setLatLng([statue.latitude, statue.longitude]); map.setView([statue.latitude, statue.longitude], 19); }
  updateFacing();
  const links = monumentLinks(statue.id);
  renderQrs($('m-share'), [
    { url: links.view, label: 'See this monument', title: statue.title },
    { url: links.add, label: 'Add a memory', title: statue.title },
  ]);
}

$('monument-pick').addEventListener('change', (e) => { $('save-status').hidden = true; selectMonument(Number(e.target.value)); });

$('monument-new').addEventListener('click', async () => {
  const title = prompt('Name for the new monument:', 'New monument');
  if (title === null) return;
  try {
    const row = await createMonument(title);
    monuments.push(row);
    await selectMonument(row.id);
    status('save-status', `Created “${row.title}”. Place the pin and tap “Mount it here” to show it to visitors.`, 'ok');
  } catch (err) { status('save-status', friendlyError(err), 'error'); }
});

$('monument-title').addEventListener('change', () => {
  const title = $('monument-title').value.trim();
  if (!title) { $('monument-title').value = statue?.title || ''; return; }
  saveStatue({ title }, 'Name saved.');
});

// City and address: saved as soon as they're changed (to the draft, like everything else).
for (const [id, key, label] of [['monument-city', 'city', 'City'], ['monument-address', 'address', 'Address']]) {
  $(id).addEventListener('change', () => {
    const value = $(id).value.trim();
    $(id).value = value;
    saveStatue({ [key]: value }, `${label} saved.`);
  });
}

// Look up the city and street address of the map pin (OpenStreetMap). Only the pin's position is sent.
$('fill-address').addEventListener('click', async () => {
  if (!marker) return;
  const { lat, lng } = marker.getLatLng();
  const note = $('fill-address-note');
  note.hidden = false;
  note.textContent = 'Looking it up...';
  try {
    const res = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&addressdetails=1&zoom=18&lat=${lat}&lon=${lng}`,
      { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`lookup failed (${res.status})`);
    const a = (await res.json()).address || {};
    const city = a.city || a.town || a.village || a.hamlet || a.municipality || a.county || '';
    const street = [a.house_number, a.road || a.pedestrian || a.footway || a.path].filter(Boolean).join(' ');
    const address = [street || a.amenity || a.building || a.neighbourhood || '', a.postcode].filter(Boolean).join(', ');
    if (!city && !address) { note.textContent = 'No address found for this spot. Type it in instead.'; return; }
    $('monument-city').value = city;
    $('monument-address').value = address;
    note.textContent = 'Filled in from OpenStreetMap: check it, then it’s saved.';
    saveStatue({ city, address }, 'City and address saved.');
  } catch {
    note.textContent = 'Couldn’t look that up right now. Type the city and address in instead.';
  }
});

$('monument-delete').addEventListener('click', async () => {
  if (!statue) return;
  const typed = prompt(`This deletes “${statue.title}” and ALL its memories permanently. Type the name to confirm:`);
  if (typed === null) return;
  if (typed.trim() !== statue.title) { status('save-status', 'The name didn’t match, so nothing was deleted.', 'error'); return; }
  try {
    await deleteMonument(statue.id);
    monuments = monuments.filter((m) => m.id !== statue.id);
    await selectMonument(monuments[0]?.id);
    status('save-status', 'Deleted.', 'ok');
    loadModeration();
  } catch (err) { status('save-status', friendlyError(err), 'error'); }
});

$('save').addEventListener('click', () => {
  const { lat, lng } = marker.getLatLng();
  saveStatue({
    title: $('monument-title').value.trim() || statue?.title || 'Memory Space',
    mounted: true,
    latitude: lat,
    longitude: lng,
    heading_deg: headingDeg(),
    heading_known: true,
    location_hint: $('hint').value.trim(),
    indoor: $('indoor').checked,
    city: $('monument-city').value.trim(),
    address: $('monument-address').value.trim(),
  }, 'Mounted here.');
});

$('unmount').addEventListener('click', () => {
  if (!confirm(`Hide “${statue?.title || 'the monument'}” for everyone? Memories are kept and come back when you mount it again.`)) return;
  saveStatue({ mounted: false }, 'Unmounted.');
});

function renderMountState() {
  const mounted = monuments.filter((m) => m.mounted).length;
  const overview = monuments.length > 1 ? `${monuments.length} monuments, ${mounted} mounted. ` : '';
  const name = statue?.title ? `“${statue.title}”` : 'It';
  $('mount-state').textContent = overview + (statue?.mounted
    ? `${name} is mounted at ${statue.latitude.toFixed(5)}, ${statue.longitude.toFixed(5)}, facing ${compassText(statue.heading_deg)}.`
    : (role === 'owner' ? `${name} isn't mounted. Place the pin and tap “Mount it here”.` : `${name} isn't mounted yet. An owner places it.`));
  $('save').textContent = statue?.mounted ? 'Move it here' : 'Mount it here';
  if (statue?._draft) $('mount-state').append(' ', el('span', 'draft-tag', 'Unpublished changes'));
}

// ---------------------------------------------------------------------------
// Moderation: review queue, approved memories, strikes, banned words
// ---------------------------------------------------------------------------
let discussionTitles = {};
let reactionEmoji = {};
function reactionSummary(reactions) {
  return Object.entries(reactions || {}).filter(([, n]) => n > 0).map(([k, n]) => `${reactionEmoji[k] || k} ${n}`).join(' ');
}

const REASON_TEXT = {
  review: 'approval is switched on',
  photo: 'has a photo',
  words: 'flagged words or contact details',
  address: 'address has strikes',
  reports: 'reported 3 times',
};

function describeReasons(reason) {
  return (reason || '').split(',').map((r) => REASON_TEXT[r.trim()] || r.trim()).filter(Boolean).join(', ');
}

async function act(button, fn) {
  button.disabled = true;
  try { await fn(); await loadModeration(); await loadAddresses(); }
  catch (err) { alert(friendlyError(err)); button.disabled = false; }
}

function approveButton(memory) {
  const b = el('button', 'primary', 'Approve');
  b.addEventListener('click', () => act(b, async () => { await approveMemory(memory.id); closeReader(); }));
  return b;
}

function rejectButton(memory) {
  const b = el('button', 'danger', 'Reject');
  b.title = 'Hide it and give the poster a strike. You can restore it from "Blocked and rejected".';
  b.addEventListener('click', () => {
    if (!confirm(`Reject “${memory.title || 'this memory'}”? It's hidden and the address that posted it gets a strike. You can restore it later from "Blocked and rejected".`)) return;
    act(b, async () => { await rejectMemory(memory); closeReader(); });
  });
  return b;
}

/** Remove without punishing anyone (e.g. a duplicate, or the poster asked). */
function deleteButton(memory, label = 'Delete') {
  const b = el('button', null, label);
  b.title = 'Delete it for good, with no strike.';
  b.addEventListener('click', () => {
    if (!confirm(`Delete “${memory.title || 'this memory'}” for good? No strike is given. This can't be undone.`)) return;
    act(b, async () => { await deleteMemory(memory); closeReader(); });
  });
  return b;
}

function restoreButton(onClick) {
  const b = el('button', 'primary', 'Restore');
  b.title = 'Put it back and take back the strike.';
  b.addEventListener('click', () => act(b, onClick));
  return b;
}

function memoryRow(memory, pending) {
  const row = el('div', 'memory-row');

  if (memory.image_path) {
    const thumb = el('img', 'thumb');
    thumb.alt = '';
    photoUrl(memory.image_path).then((url) => { if (url) thumb.src = url; });
    row.appendChild(thumb);
  }

  const info = el('div', 'grow');
  info.appendChild(el('p', null, memory.title || 'Untitled'));
  const feeling = feelingTag(memory);
  if (feeling) info.appendChild(feeling);
  const metaBits = [memory.author_name || 'Anonymous', formatDate(memory.created_at)];
  if (memory.discussion_id) metaBits.unshift(`in “${discussionTitles[memory.discussion_id] || 'a discussion'}”`);
  const reacted = Object.values(memory.reactions || {}).reduce((a, b) => a + b, 0);
  if (reacted) metaBits.push(reactionSummary(memory.reactions));
  if (pending && memory.review_reason) metaBits.push(describeReasons(memory.review_reason));
  if (!pending && memory.report_count) metaBits.push(`⚑ ${memory.report_count}`);
  if (memory.status === 'rejected') {
    if (!memory.discussion_id) metaBits.unshift(`on “${monuments.find((x) => x.id === memory.monument_id)?.title || 'the monument'}”`);
    metaBits.push(`rejected ${formatDate(memory.rejected_at)}${memory.struck ? ' (gave a strike)' : ''}`);
  }
  // The poster's name (or Anonymous), with their badge if they wear one.
  const name = memory.author_name || 'Anonymous';
  const at = metaBits.indexOf(name);
  const metaLine = el('p', 'small muted');
  metaLine.append(metaBits.slice(0, at + 1).join(' · '));
  if (memory.badge) metaLine.append(' ', badgeTag(memory.badge, memory.badge_title, true));
  if (at + 1 < metaBits.length) metaLine.append(` · ${metaBits.slice(at + 1).join(' · ')}`);
  info.appendChild(metaLine);
  row.appendChild(info);

  const read = el('button', null, 'Read');
  read.addEventListener('click', () => openReader(memory, {
    reactions: 'counts',
    extra: (panel) => {
      const buttons = el('div', 'row');
      buttons.style.marginTop = '14px';
      if (memory.status === 'rejected') buttons.append(restoreButton(async () => { await restoreMemory(memory.id); closeReader(); }), deleteButton(memory, 'Delete forever'));
      else {
        if (pending) buttons.appendChild(approveButton(memory));
        buttons.append(deleteButton(memory), rejectButton(memory));
      }
      panel.appendChild(buttons);
    },
  }));
  row.appendChild(read);
  if (memory.status === 'rejected') {
    row.append(restoreButton(() => restoreMemory(memory.id)), deleteButton(memory, 'Delete forever'));
    return row;
  }
  if (pending) row.appendChild(approveButton(memory));
  row.append(deleteButton(memory), rejectButton(memory));
  return row;
}

// Moderation: two dropdowns (main monument, discussions). Each discussion is its own dropdown
// with its memories. Memories are grouped by emotion (monument) or slider step (discussions), or
// sorted newest first / by reactions (the "Sort memories" menu).
const reactionTotal = (m) => Object.values(m.reactions || {}).reduce((a, b) => a + b, 0);
const openSections = new Set();         // which dropdowns are open, kept across refreshes
let moderationLoaded = false;

function sortMemories(list) {
  const mode = $('moderation-sort').value;
  const newest = (a, b) => (b.created_at || '').localeCompare(a.created_at || '');
  if (mode === 'reactions') return [...list].sort((a, b) => reactionTotal(b) - reactionTotal(a) || newest(a, b));
  return [...list].sort(newest);
}

/** Group heading with a colour dot, e.g. "● Happy (3)". */
function groupHeading(label, color, count) {
  const h = el('p', 'mod-group');
  const dot = el('span', 'mod-dot');
  dot.style.background = color || 'transparent';
  if (!color) dot.style.border = '1px solid rgba(255,255,255,.4)';
  h.append(dot, document.createTextNode(` ${label} (${count})`));
  return h;
}

/** Memories into `box`: grouped by feeling (emotion or slider step) or as one sorted list. */
function renderMemoryList(box, list, pending, emptyText) {
  box.replaceChildren();
  if (!list.length) { box.appendChild(el('p', 'small muted', emptyText)); return; }
  if ($('moderation-sort').value !== 'feeling') {
    sortMemories(list).forEach((m) => box.appendChild(memoryRow(m, pending)));
    return;
  }
  const groups = new Map();
  for (const m of list) {
    const key = m.scale ? `s${m.scale}` : m.emotion ? `e${m.emotion}` : 'none';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(m);
  }
  const order = (k) => (k[0] === 's' ? Number(k.slice(1))
    : k[0] === 'e' ? 100 + (emotionInfo(k.slice(1))?.sort ?? 99) : 1000);
  for (const key of [...groups.keys()].sort((a, b) => order(a) - order(b))) {
    const items = sortMemories(groups.get(key));
    let label = 'No emotion';
    let color = null;
    if (key[0] === 's') { const info = scaleInfo(Number(key.slice(1))); label = `${key.slice(1)} · ${info?.label || 'Step'}`; color = info?.color; }
    else if (key[0] === 'e') { const info = emotionInfo(key.slice(1)); label = info?.label || key.slice(1); color = info?.color; }
    box.appendChild(groupHeading(label, color, items.length));
    items.forEach((m) => box.appendChild(memoryRow(m, pending)));
  }
}

function keepOpen(details, key, defaultOpen) {
  details.open = moderationLoaded ? openSections.has(key) : defaultOpen;
  if (details.open) openSections.add(key);
  details.addEventListener('toggle', () => { if (details.open) openSections.add(key); else openSections.delete(key); });
}

async function loadModeration() {
  const [mem, disc] = await Promise.all([
    supabase.from('memories').select('*').order('slot_index', { ascending: false }),
    supabase.from('discussions').select('*').order('created_at', { ascending: false }),
  ]);
  if (mem.error || disc.error) { $('monuments-mod').textContent = friendlyError(mem.error || disc.error); return; }
  const memories = mem.data ?? [];
  const discussions = disc.data ?? [];
  discussionTitles = Object.fromEntries(discussions.map((d) => [d.id, d.title]));

  // Main monuments: one dropdown each.
  monuments = await fetchMonuments().catch(() => monuments);
  const main = memories.filter((m) => !m.discussion_id);
  const mainPending = main.filter((m) => m.status === 'pending');
  const mainApproved = main.filter((m) => m.status === 'approved');
  const monBox = $('monuments-mod');
  monBox.replaceChildren();
  const firstId = monuments[0]?.id;
  for (const mon of monuments) {
    const list = main.filter((m) => (m.monument_id ?? firstId) === mon.id);
    const waiting = list.filter((m) => m.status === 'pending');
    const shown = list.filter((m) => m.status === 'approved');
    const box = el('details', 'mod-section mod-discussion mod-monument');
    const summary = el('summary');
    summary.append(el('span', null, mon.title));
    if (waiting.length) summary.append(' ', el('span', 'badge', String(waiting.length)));
    summary.append(' ', el('span', 'small muted', `${shown.length} ${shown.length === 1 ? 'memory' : 'memories'}${mon.mounted ? '' : ' · not mounted'}`));
    box.appendChild(summary);
    box.appendChild(el('h3', null, 'Waiting for review'));
    const w = el('div'); renderMemoryList(w, waiting, true, 'Nothing waiting.'); box.appendChild(w);
    box.appendChild(el('h3', null, 'On the monument'));
    const a = el('div'); renderMemoryList(a, shown, false, 'No memories on this monument yet.'); box.appendChild(a);
    keepOpen(box, `m${mon.id}`, waiting.length > 0 || monuments.length === 1);
    monBox.appendChild(box);
  }
  $('monument-pending-count').textContent = String(mainPending.length);
  $('monument-pending-count').hidden = !mainPending.length;
  $('monument-total').textContent = `${monuments.length} ${monuments.length === 1 ? 'monument' : 'monuments'} · ${mainApproved.length} ${mainApproved.length === 1 ? 'memory' : 'memories'}`;

  // Discussions
  const byDiscussion = {};
  for (const m of memories) if (m.discussion_id) (byDiscussion[m.discussion_id] ||= []).push(m);
  const pendingDisc = discussions.filter((d) => d.status === 'pending');
  // Shrines (enough approved memories) go in the Shrines tab; the rest are altars.
  const shrineAt = (await fetchSettings().catch(() => ({}))).pin_after_memories ?? 10;
  const approvedCount = (d) => (byDiscussion[d.id] || []).filter((m) => m.status === 'approved').length;
  const openAll = discussions.filter((d) => d.status === 'approved');
  const openDisc = openAll.filter((d) => approvedCount(d) < shrineAt);
  const shrineDisc = openAll.filter((d) => approvedCount(d) >= shrineAt);
  const pendingBox = $('discussions-pending');
  pendingBox.replaceChildren();
  if (!pendingDisc.length) pendingBox.appendChild(el('p', 'small muted', 'No discussions waiting.'));
  pendingDisc.forEach((d) => pendingBox.appendChild(discussionRow(d, (byDiscussion[d.id] || []).length)));

  const openBox = $('discussions-open');
  openBox.replaceChildren();
  if (!openDisc.length) openBox.appendChild(el('p', 'small muted', 'No open discussions yet.'));
  const shrineBox = $('shrines-open');
  shrineBox.replaceChildren();
  if (!shrineDisc.length) shrineBox.appendChild(el('p', 'small muted', `No shrines yet. A discussion becomes one at ${shrineAt} memories.`));
  let discMemPending = 0;
  let shrineMemPending = 0;
  for (const d of [...openDisc, ...shrineDisc]) {
    const isShrine = shrineDisc.includes(d);
    const list = byDiscussion[d.id] || [];
    const waiting = list.filter((m) => m.status === 'pending');
    const shown = list.filter((m) => m.status === 'approved');
    if (isShrine) shrineMemPending += waiting.length; else discMemPending += waiting.length;
    const box = el('details', 'mod-section mod-discussion');
    const summary = el('summary');
    summary.append(el('span', null, d.title));
    if (waiting.length) { const b = el('span', 'badge', String(waiting.length)); summary.append(' ', b); }
    const where = isShrine ? (d.latitude != null ? ` · 📍 ${d.indoor ? 'pinned indoors' : 'pinned'}` : ' · not pinned') : '';
    summary.append(' ', el('span', 'small muted', `${shown.length} ${shown.length === 1 ? 'memory' : 'memories'}${where}`));
    box.appendChild(summary);
    box.appendChild(discussionRow(d, list.length));
    if (waiting.length) {
      box.appendChild(el('h3', null, 'Waiting for review'));
      const w = el('div'); renderMemoryList(w, waiting, true, ''); box.appendChild(w);
    }
    box.appendChild(el('h3', null, 'Memories'));
    const a = el('div'); renderMemoryList(a, shown, false, 'No memories yet.'); box.appendChild(a);
    keepOpen(box, `d${d.id}`, waiting.length > 0);
    (isShrine ? shrineBox : openBox).appendChild(box);
  }
  $('shrines-pending-count').textContent = String(shrineMemPending);
  $('shrines-pending-count').hidden = !shrineMemPending;
  const discPending = pendingDisc.length + discMemPending;
  $('discussions-pending-count').textContent = String(discPending);
  $('discussions-pending-count').hidden = !discPending;
  $('discussions-total').textContent = `${openDisc.length} open`;
  tabCounts.monuments = mainPending.length;
  tabCounts.altars = discPending;
  tabCounts.shrines = shrineMemPending;
  updateTabBadges();

  // Top-level dropdowns: open the first time if something is waiting; afterwards keep as left.
  if (!moderationLoaded) {
    keepOpen($('mod-monument'), 'monument', mainPending.length > 0);
    keepOpen($('mod-discussions'), 'discussions', discPending > 0);
  }
  moderationLoaded = true;

  // Blocked and rejected
  const rejectedMem = memories.filter((m) => m.status === 'rejected')
    .sort((a, b) => (b.rejected_at || '').localeCompare(a.rejected_at || ''));
  const rejectedDisc = discussions.filter((d) => d.status === 'rejected')
    .sort((a, b) => (b.rejected_at || '').localeCompare(a.rejected_at || ''));
  const rmBox = $('rejected-memories');
  rmBox.replaceChildren();
  if (!rejectedMem.length) rmBox.appendChild(el('p', 'small muted', 'Nothing rejected.'));
  rejectedMem.forEach((m) => rmBox.appendChild(memoryRow(m, false)));
  const rdBox = $('rejected-discussions');
  rdBox.replaceChildren();
  if (!rejectedDisc.length) rdBox.appendChild(el('p', 'small muted', 'Nothing rejected.'));
  rejectedDisc.forEach((d) => rdBox.appendChild(discussionRow(d, (byDiscussion[d.id] || []).length)));
  $('rejected-memories-total').textContent = String(rejectedMem.length);
  $('rejected-discussions-total').textContent = String(rejectedDisc.length);
  $('rejected-count').textContent = String(rejectedMem.length + rejectedDisc.length);
  $('rejected-count').hidden = !(rejectedMem.length + rejectedDisc.length);

  const total = mainPending.length + discPending + shrineMemPending;
  $('pending-count').textContent = String(total);
  document.title = total ? `(${total}) Owner · Memory Space` : 'Owner · Memory Space';
}
const loadMemories = loadModeration;
const loadDiscussions = loadModeration;
$('moderation-sort').addEventListener('change', loadModeration);

async function loadAddresses() {
  const list = $('address-list');
  list.replaceChildren();
  const { data, error } = await supabase.from('poster_addresses').select('*').gt('strikes', 0).order('last_strike_at', { ascending: false });
  if (error) { list.textContent = friendlyError(error); return; }
  const blocked = data.filter((a) => a.strikes >= 4).length;
  $('addresses-total').textContent = `${data.length}${blocked ? ` · ${blocked} blocked` : ''}`;
  if (!data.length) { list.appendChild(el('p', 'small muted', 'No strikes.')); return; }

  data.forEach((a) => {
    const row = el('div', 'memory-row');
    const info = el('div', 'grow');
    info.appendChild(el('p', null, `Address #${a.ip_hash.slice(0, 8)}`));
    const level = a.strikes >= 4 ? 'blocked from posting' : a.strikes >= 2 ? 'posts wait for review' : 'warning';
    info.appendChild(el('p', 'small muted', `${a.strikes} strike${a.strikes === 1 ? '' : 's'} · ${level} · last ${formatDate(a.last_strike_at)}`));
    const forgive = el('button', 'primary', a.strikes >= 4 ? 'Unblock' : 'Reinstate');
    forgive.title = 'Clear all strikes for this address.';
    forgive.addEventListener('click', () => act(forgive, async () => {
      const { error: e } = await supabase.from('poster_addresses').update({ strikes: 0 }).eq('ip_hash', a.ip_hash);
      if (e) throw e;
    }));
    row.append(info, forgive);
    list.appendChild(row);
  });
}

async function loadBannedWords() {
  const { data, error } = await supabase.from('banned_words').select('word').order('word');
  if (error) { status('words-status', friendlyError(error), 'error'); return; }
  $('banned-words').value = data.map((r) => r.word).join('\n');
}

$('save-words').addEventListener('click', async () => {
  const words = [...new Set($('banned-words').value.split('\n').map((w) => w.trim().toLowerCase()).filter((w) => w.length >= 2 && w.length <= 60))];
  status('words-status', 'Saving...');
  const { error: delError } = await supabase.from('banned_words').delete().neq('word', '');
  if (delError) { status('words-status', friendlyError(delError), 'error'); return; }
  if (words.length) {
    const { error } = await supabase.from('banned_words').insert(words.map((word) => ({ word })));
    if (error) { status('words-status', friendlyError(error), 'error'); return; }
  }
  $('banned-words').value = words.join('\n');
  status('words-status', `Saved ${words.length} words. New memories are checked against them.`, 'ok');
});

// ---------------------------------------------------------------------------
// Emotion colours (owners and moderators)
// ---------------------------------------------------------------------------
async function loadEmotionColors() {
  const list = $('emotion-colors');
  list.replaceChildren();
  let emotions;
  try { emotions = await fetchEmotions({ fresh: true }); }
  catch (err) { status('colors-status', friendlyError(err), 'error'); return; }

  for (const e of emotions) {
    const row = el('div', 'color-row');
    const picker = el('input');
    picker.type = 'color';
    picker.value = e.color.toLowerCase();
    picker.setAttribute('aria-label', `Colour for ${e.label}`);
    const info = el('div', 'grow');
    const name = emotionTag(e.key);
    const hex = el('code', null, e.color.toUpperCase());
    info.append(name);
    picker.addEventListener('input', () => {
      name.style.color = picker.value;
      name.querySelector('.dot').style.background = picker.value;
      hex.textContent = picker.value.toUpperCase();
    });
    picker.addEventListener('change', async () => {
      status('colors-status', `Saving ${e.label}...`);
      try {
        await setEmotionColor(e.key, picker.value.toUpperCase());
        status('colors-status', `${e.label} → ${picker.value.toUpperCase()}. ${DRAFT_NOTE}`, 'ok');
        loadMemories();
      } catch (err) {
        status('colors-status', friendlyError(err), 'error');
      }
    });
    row.append(picker, info, hex);
    list.appendChild(row);
  }
}

// ---------------------------------------------------------------------------
// Site settings (owners and moderators): on/off switches, enforced by the database
// ---------------------------------------------------------------------------
const SETTING_GROUPS = [
  ['Approval', [
    ['approve_photos', 'Photos need approval', 'Memories with a photo wait for the team before they appear.'],
    ['approve_discussions', 'New discussions need approval', 'Every new discussion waits for the team.'],
    ['approve_all_memories', 'All new memories need approval', 'Every memory (with or without a photo) waits for the team.'],
  ]],
  ['Main monument', [
    ['main_monument_visible', 'Show the main monument at its spot', 'Off hides it for visitors everywhere (the team can still preview it).'],
    ['allow_main_memories', 'Visitors can add memories to it', ''],
  ]],
  ['Discussions', [
    ['allow_discussions', 'Visitors can start discussions', ''],
    ['allow_discussion_memories', 'Visitors can add memories to discussions', ''],
    ['allow_pinning', 'Shrines can be pinned to a spot', 'Team members can pin a discussion when they start it; anyone else who started one signed in can pin it once it becomes a shrine (Memory counts, below).'],
    ['allow_nearby_altars', 'Altars can be opened on a table nearby', 'Off: discussions only show at their pinned spot (and in the preview).'],
    ['allow_altar_resize', 'Visitors can resize altars to fit', 'A size slider (and pinch) when an altar is shown through the camera. Off: every altar is the normal size.'],
  ]],
  ['What visitors can do', [
    ['allow_photos', 'Add a photo to a memory', ''],
    ['allow_documents', 'Bring text from a document', ''],
    ['allow_reactions', 'React with emoji', ''],
    ['allow_signups', 'Create accounts', 'Off hides "Create account" on the website. (To stop sign-ups completely, also turn off "Allow new users to sign up" in Supabase.)'],
  ]],
];

// Which tab each group of switches lives in.
const SETTING_TABS = {
  'Approval': 'site',
  'What visitors can do': 'site',
  'Main monument': 'monuments',
  'Discussions': 'altars',
};
// Switches that belong in another tab than their group.
const SETTING_TAB_OVERRIDE = { allow_pinning: 'shrines' };

/** The message line of the settings card a row is in. */
function settingsStatusOf(row) {
  return row.closest('.card')?.querySelector('.settings-status');
}

async function loadSettings() {
  const lists = {};
  document.querySelectorAll('[data-settings]').forEach((card) => {
    lists[card.dataset.settings] = card.querySelector('.settings-list');
    lists[card.dataset.settings].replaceChildren();
  });
  const settings = await fetchSettings({ fresh: true });
  for (const [group, items] of SETTING_GROUPS) {
    const headed = new Set();
    for (const [key, label, help] of items) {
      const tab = SETTING_TAB_OVERRIDE[key] || SETTING_TABS[group] || 'site';
      const list = lists[tab];
      if (!headed.has(tab)) { list.appendChild(el('h3', 'settings-group', tab === 'shrines' ? 'Pinning' : group)); headed.add(tab); }
      const row = el('label', 'switch-row');
      const text = el('span', 'grow');
      text.appendChild(el('span', 'switch-label', label));
      if (help) text.appendChild(el('span', 'small muted switch-help', help));
      const input = el('input');
      input.type = 'checkbox';
      input.className = 'switch';
      input.checked = Boolean(settings[key]);
      input.setAttribute('role', 'switch');
      input.addEventListener('change', async () => {
        input.disabled = true;
        status(settingsStatusOf(row), 'Saving...');
        try {
          await saveSetting(key, input.checked);
          status(settingsStatusOf(row), `${label}: ${input.checked ? 'on' : 'off'}. ${DRAFT_NOTE}`, 'ok');
        } catch (err) {
          input.checked = !input.checked;
          status(settingsStatusOf(row), friendlyError(err), 'error');
        } finally {
          input.disabled = false;
        }
      });
      row.append(text, input);
      list.appendChild(row);
    }
  }
  // Memory counts: when things glow, and when a discussion becomes a shrine.
  lists.monuments.appendChild(el('h3', 'settings-group', 'City and address'));
  lists.monuments.appendChild(numberRow(settings, 'address_within_km', 'Address shows within',
    'How close visitors must be to a monument (its city) to see its address, location hint and exact spot. Farther away they only see the city.', 'km'));
  lists.monuments.appendChild(el('h3', 'settings-group', 'Memory counts'));
  lists.monuments.appendChild(numberRow(settings, 'monument_glow_after', 'Main monument glows after',
    'Memories with an emotion before a main monument glows (and its floating piece is fully raised).'));
  lists.altars.appendChild(el('h3', 'settings-group', 'Memory counts'));
  lists.altars.appendChild(numberRow(settings, 'altar_glow_after', 'Altars and shrines glow after',
    'Memories with a slider colour before a discussion’s altar or shrine glows.'));
  lists.shrines.appendChild(el('h3', 'settings-group', 'Memory counts'));
  lists.shrines.appendChild(numberRow(settings, 'pin_after_memories', 'Becomes a shrine after',
    'Memories a discussion needs to become a shrine (its own models). Whoever started it, signed in, can then pin it where they stand.'));
  const pts = lists.rewards;
  pts.appendChild(numberRow(settings, 'visit_points', 'Points for a visit',
    'For looking at a main monument or a pinned shrine through the camera at its spot (signed in).', 'points'));
  pts.appendChild(numberRow(settings, 'memory_points', 'Bonus for adding a memory',
    'For a memory added in person, at a main monument’s or pinned shrine’s spot (once a day per place, when it’s approved).', 'points'));
  pts.appendChild(numberRow(settings, 'revisit_days', 'Days before a repeat visit counts',
    'Visiting the same place again earns points once this many days have passed.', 'days'));
  pts.appendChild(numberRow(settings, 'reaction_points', 'Points for a reaction',
    'For reacting to someone else’s memory at a main monument or shrine (once per memory; your own memories don’t count).', 'points'));
  pts.appendChild(numberRow(settings, 'max_reaction_points_day', 'Most reaction points a day',
    'The most points anyone can earn from reactions in 24 hours. Visits and in-person memories aren’t limited by this.', 'points'));
}
const NUMBER_SETTINGS = {
  monument_glow_after: 'Main monument glows after',
  altar_glow_after: 'Altars and shrines glow after',
  pin_after_memories: 'Becomes a shrine after',
  visit_points: 'Points for a visit',
  memory_points: 'Bonus for adding a memory',
  revisit_days: 'Days before a repeat visit counts',
  reaction_points: 'Points for a reaction',
  max_reaction_points_day: 'Most reaction points a day',
  address_within_km: 'Address shows within',
};

/** A number setting (memories needed for something). */
function numberRow(settings, key, label, help, unit = 'memories') {
  const row = el('label', 'switch-row');
  const text = el('span', 'grow');
  text.append(el('span', 'switch-label', label), el('span', 'small muted switch-help', help));
  const input = el('input');
  input.type = 'number';
  input.min = '1';
  input.max = '1000';
  input.step = '1';
  input.className = 'number-setting';
  input.value = String(settings[key] ?? { pin_after_memories: 10, visit_points: 10, revisit_days: 7, reaction_points: 1, max_reaction_points_day: 20, address_within_km: 25 }[key] ?? 5);
  input.addEventListener('change', async () => {
    const n = Math.round(Number(input.value));
    if (!(n >= 1 && n <= 1000)) { status(settingsStatusOf(row), 'Pick a whole number from 1 to 1,000.', 'error'); return; }
    input.value = String(n);
    status(settingsStatusOf(row), 'Saving...');
    try { await saveSetting(key, n); status(settingsStatusOf(row), `${label}: ${n} ${unit}. ${DRAFT_NOTE}`, 'ok'); }
    catch (err) { status(settingsStatusOf(row), friendlyError(err), 'error'); }
  });
  row.append(text, input);
  return row;
}

// ---------------------------------------------------------------------------
// Discussion slider colours and reaction emoji (owners and moderators)
// ---------------------------------------------------------------------------
async function loadScaleColors() {
  const list = $('scale-colors');
  list.replaceChildren();
  let levels;
  try { levels = await fetchScaleColors({ fresh: true }); }
  catch (err) { status('scale-status', friendlyError(err), 'error'); return; }
  for (const lv of levels) {
    const row = el('div', 'color-row');
    const picker = el('input');
    picker.type = 'color';
    picker.value = lv.color.toLowerCase();
    picker.setAttribute('aria-label', `Colour for step ${lv.level}`);
    const num = el('strong', null, String(lv.level));
    const name = el('input');
    name.type = 'text';
    name.maxLength = 30;
    name.value = lv.label;
    name.className = 'grow';
    name.setAttribute('aria-label', `Name for step ${lv.level}`);
    const save = async (changes, text) => {
      status('scale-status', 'Saving...');
      try { await setScaleColor(lv.level, changes); status('scale-status', `${text} ${DRAFT_NOTE}`, 'ok'); loadMemories(); }
      catch (err) { status('scale-status', friendlyError(err), 'error'); }
    };
    picker.addEventListener('change', () => save({ color: picker.value.toUpperCase() }, `Step ${lv.level} is now ${picker.value.toUpperCase()}.`));
    name.addEventListener('change', () => { if (name.value.trim()) save({ label: name.value.trim() }, `Step ${lv.level} renamed.`); });
    row.append(num, picker, name);
    list.appendChild(row);
  }
}

const MAX_REACTIONS = 12;

async function loadReactionTypes() {
  const list = $('reaction-types');
  list.replaceChildren();
  let types;
  try { types = await fetchReactionTypes({ fresh: true, includeRemoved: true }); }
  catch (err) { status('reactions-status', friendlyError(err), 'error'); return; }
  reactionEmoji = Object.fromEntries(types.map((t) => [t.key, t.emoji]));
  const kept = types.filter((t) => !t._removed);
  const save = async (fn, ok) => {
    status('reactions-status', 'Saving...');
    try { await fn(); status('reactions-status', `${ok} ${DRAFT_NOTE}`, 'ok'); }
    catch (err) { status('reactions-status', friendlyError(err), 'error'); }
    loadReactionTypes();
    refreshDraftBar();
  };
  for (const t of types) {
    const row = el('div', `color-row reaction-type-row${t._removed ? ' removed' : ''}`);
    const emoji = el('input');
    emoji.type = 'text';
    emoji.value = t.emoji;
    emoji.maxLength = 16;
    emoji.className = 'emoji-input';
    emoji.setAttribute('aria-label', `Emoji for ${t.label || t.key}`);
    const name = el('input');
    name.type = 'text';
    name.value = t.label || '';
    name.maxLength = 30;
    name.placeholder = 'Name';
    name.className = 'grow reaction-name';
    name.setAttribute('aria-label', `Name of the ${t.emoji} reaction`);
    const color = el('input');
    color.type = 'color';
    color.value = t.color || '#ffffff';
    color.title = 'Glow colour (a monument glows in its most-used reaction’s colour)';
    color.setAttribute('aria-label', `Glow colour for ${t.label || t.emoji}`);
    const remove = el('button', null, t._removed ? 'Keep' : 'Remove');
    remove.type = 'button';
    if (t._removed) {
      emoji.disabled = name.disabled = color.disabled = true;
      remove.addEventListener('click', () => save(() => keepReactionType(t.key), `Keeping ${t.emoji}.`));
    } else {
      emoji.addEventListener('change', () => {
        const v = emoji.value.trim();
        if (!v) { emoji.value = t.emoji; return; }
        save(() => (t._new ? setReactionDetails(t.key, { new: true, emoji: v, label: name.value.trim(), color: color.value }) : setReactionEmoji(t.key, v)), `Reaction → ${v}.`);
      });
      name.addEventListener('change', () => save(() => setReactionDetails(t.key, t._new ? { new: true, emoji: t.emoji, label: name.value.trim(), color: color.value } : { label: name.value.trim() }), 'Name saved.'));
      color.addEventListener('change', () => save(() => setReactionDetails(t.key, t._new ? { new: true, emoji: t.emoji, label: name.value.trim(), color: color.value } : { color: color.value }), 'Colour saved.'));
      remove.disabled = kept.length <= 1;
      if (remove.disabled) remove.title = 'Keep at least one reaction.';
      remove.addEventListener('click', () => {
        const counted = !t._new;
        if (counted && !confirm(`Remove the ${t.emoji} ${t.label || ''} reaction? When you publish, it’s taken off every memory, along with its counts.`)) return;
        save(() => removeReactionType(t.key, t._new), t._new ? `Dropped ${t.emoji}.` : `${t.emoji} will be removed when you publish.`);
      });
    }
    row.append(emoji, name, color, remove);
    if (t._new) row.appendChild(el('span', 'status-pill wait', 'new'));
    list.appendChild(row);
  }
  // Add a reaction
  const add = el('div', 'color-row reaction-add');
  const e = el('input'); e.type = 'text'; e.maxLength = 16; e.placeholder = '🙂'; e.className = 'emoji-input'; e.setAttribute('aria-label', 'New reaction emoji');
  const n = el('input'); n.type = 'text'; n.maxLength = 30; n.placeholder = 'Name, e.g. Wave'; n.className = 'grow reaction-name'; n.setAttribute('aria-label', 'New reaction name');
  const c = el('input'); c.type = 'color'; c.value = '#ffffff'; c.setAttribute('aria-label', 'New reaction glow colour');
  const go = el('button', 'primary', 'Add');
  go.type = 'button';
  const full = kept.length >= MAX_REACTIONS;
  go.disabled = full;
  go.addEventListener('click', () => {
    if (!e.value.trim()) { status('reactions-status', 'Type or paste an emoji for the new reaction.', 'error'); e.focus(); return; }
    save(() => addReactionType({ emoji: e.value, label: n.value, color: c.value }), `Added ${e.value.trim()}.`);
  });
  add.append(e, n, c, go);
  list.appendChild(el('p', 'small muted reaction-add-label', full ? `That’s the most (${MAX_REACTIONS}). Remove one to add another.` : 'Add a reaction'));
  list.appendChild(add);
}

// ---------------------------------------------------------------------------
// Discussions review (owners and moderators)
// ---------------------------------------------------------------------------
function discussionRow(d, count) {
  const row = el('div', 'memory-row');
  const info = el('div', 'grow');
  info.appendChild(el('p', null, d.title));
  const bits = [`${count || 0} ${count === 1 ? 'memory' : 'memories'}`, formatDate(d.created_at)];
  if (d.latitude != null) bits.push(d.indoor ? 'pinned indoors' : 'pinned');
  if (d.status === 'pending' && d.review_reason) bits.push(describeReasons(d.review_reason));
  if (d.status === 'approved' && d.report_count) bits.push(`⚑ ${d.report_count}`);
  if (d.status === 'rejected') bits.push(`rejected ${formatDate(d.rejected_at)}${d.struck ? ' (gave a strike)' : ''}`);
  info.appendChild(el('p', 'small muted', bits.join(' · ')));
  row.appendChild(info);

  const read = el('button', null, 'Read');
  read.type = 'button';
  read.addEventListener('click', () => openReader({ id: d.id, title: d.title, body: d.topic, format: 'typed', created_at: d.created_at }, {
    reactions: false,
    extra: (panel) => {
      const links = discussionLinks(d.id);
      const p = el('p', 'small');
      const a = el('a', null, 'Open the altar');
      a.href = links.view;
      p.appendChild(a);
      panel.appendChild(p);
    },
  }));
  row.appendChild(read);
  if (d.status === 'rejected') {
    row.appendChild(restoreButton(() => restoreDiscussion(d.id)));
    const gone = el('button', 'danger', 'Delete forever');
    gone.type = 'button';
    gone.addEventListener('click', () => {
      if (!confirm(`Delete “${d.title}” and all its memories for good? This can't be undone.`)) return;
      act(gone, () => deleteDiscussion(d.id));
    });
    row.appendChild(gone);
    return row;
  }
  if (d.status === 'pending') {
    const ok = el('button', 'primary', 'Approve');
    ok.type = 'button';
    ok.addEventListener('click', () => act(ok, () => approveDiscussion(d.id)));
    row.appendChild(ok);
  }
  const del = el('button', null, 'Delete');
  del.type = 'button';
  del.title = 'Delete it and its memories for good, with no strike.';
  del.addEventListener('click', () => {
    if (!confirm(`Delete “${d.title}” and all its memories for good? No strike is given. This can't be undone.`)) return;
    act(del, () => deleteDiscussion(d.id));
  });
  const no = el('button', 'danger', 'Reject');
  no.type = 'button';
  no.title = 'Hide it and give whoever started it a strike. You can restore it later.';
  no.addEventListener('click', () => {
    if (!confirm(`Reject “${d.title}”? It's hidden (with its memories) and whoever started it gets a strike. You can restore it later from "Blocked and rejected".`)) return;
    act(no, () => rejectDiscussion(d.id));
  });
  row.append(del, no);
  return row;
}

// ---------------------------------------------------------------------------
// Unreal models (owners only)
// ---------------------------------------------------------------------------
const ASSET_DEFAULT = {
  monument: 'Not uploaded: using assets/monument.glb from the website files, or a stand-in plinth.',
  monument_float: 'Not uploaded: using assets/monument-float.glb from the website files, or a stand-in knot sculpture (only when the base is the stand-in too).',
  memory: 'Not uploaded: using assets/memory.glb from the website files, or plain glowing orbs.',
  altar: 'Not uploaded: using assets/altar.glb from the website files, or a stand-in pedestal.',
  altar_float: 'Not uploaded: using assets/altar-float.glb from the website files, or a stand-in crystal (only when the base is the stand-in too).',
  shrine: 'Not uploaded: using the altar base, or a stand-in shrine.',
  shrine_float: 'Not uploaded: using the altar’s floating piece, or a stand-in crystal with a ring.',
  shrine_memory: 'Not uploaded: using the usual memory object.',
};
const ASSET_NAME = {
  monument: 'Monument base', monument_float: 'Monument floating piece', memory: 'Memory object',
  altar: 'Mini altar base', altar_float: 'Mini altar floating piece',
  shrine: 'Shrine base', shrine_float: 'Shrine floating piece', shrine_memory: 'Shrine memory object',
};
const ASSET_NAMES = Object.keys(ASSET_NAME);

function formatSize(bytes) {
  if (!bytes) return '';
  return bytes > 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`;
}

/** Each tab's 3D models card has its own message line. */
function assetStatus(name) {
  return name.startsWith('shrine') ? 'asset-status-shrine' : name.startsWith('altar') ? 'asset-status-altar' : 'asset-status';
}

async function loadAssets() {
  let assets = {};
  let pending = {};
  try { [assets, pending] = await Promise.all([fetchSiteAssets(), draftAssetChanges()]); }
  catch (err) { status('asset-status', friendlyError(err), 'error'); }
  for (const name of ASSET_NAMES) {
    const a = assets[name];
    const state = $(`asset-${name}-state`);
    state.textContent = a
      ? `${a._draft ? 'New upload (not published yet)' : `Uploaded ${formatDate(a.updated_at)}`}${a.size_bytes ? ` · ${formatSize(a.size_bytes)}` : ''}.`
      : (pending[name] === 'removed' ? 'Will go back to the default when published.' : ASSET_DEFAULT[name]);
    if (pending[name]) {
      const undo = el('button', 'link-button', 'Undo');
      undo.type = 'button';
      undo.addEventListener('click', async () => {
        try { await undoAssetDraft(name); status(assetStatus(name), `${ASSET_NAME[name]}: back to the live version.`, 'ok'); }
        catch (err) { status(assetStatus(name), friendlyError(err), 'error'); }
        loadAssets();
      });
      state.append(' ', el('span', 'draft-tag', 'Draft'), ' ', undo);
    }
    document.querySelector(`[data-remove="${name}"]`).hidden = !a;
  }
}

document.querySelectorAll('[data-upload]').forEach((button) => button.addEventListener('click', async () => {
  const name = button.dataset.upload;
  const file = $(`asset-${name}-file`).files?.[0];
  if (!file) { status(assetStatus(name), 'Choose a 3D file first.', 'error'); return; }
  if (file.size > 50 * 1048576) { status(assetStatus(name), `That file is ${formatSize(file.size)}; the limit is 50 MB. Reduce polygons or texture sizes in Unreal and export again.`, 'error'); return; }
  button.disabled = true;
  status(assetStatus(name), `Uploading ${file.name} (${formatSize(file.size)})... Large files can take a minute.`);
  try {
    await uploadSiteAsset(name, file);
    $(`asset-${name}-file`).value = '';
    status(assetStatus(name), `${ASSET_NAME[name]} uploaded to the draft. Use “Preview the site” to check it in the viewer, then Publish.`, 'ok');
  } catch (err) {
    status(assetStatus(name), friendlyError(err), 'error');
  } finally {
    button.disabled = false;
    loadAssets();
  }
}));

document.querySelectorAll('[data-remove]').forEach((button) => button.addEventListener('click', async () => {
  const name = button.dataset.remove;
  if (!confirm(`Remove the uploaded ${ASSET_NAME[name].toLowerCase()}? Once published, the viewer goes back to the default.`)) return;
  button.disabled = true;
  try {
    await removeSiteAsset(name);
    status(assetStatus(name), `Removed in the draft. ${DRAFT_NOTE}`, 'ok');
  } catch (err) {
    status(assetStatus(name), friendlyError(err), 'error');
  } finally {
    button.disabled = false;
    loadAssets();
  }
}));

// ---------------------------------------------------------------------------
// Team (owners only)
// ---------------------------------------------------------------------------
const ROLE_NAME = { owner: 'Owner', moderator: 'Moderator' };

function teamRow(member) {
  const row = el('div', 'memory-row');
  const info = el('div', 'grow');
  info.appendChild(el('p', null, `${member.label}${member.is_me ? ' (you)' : ''}`));
  let detail;
  if (member.joined) {
    detail = `${ROLE_NAME[member.role]} · ${member.account_email || 'account'}${member.last_sign_in_at ? ` · last signed in ${formatDate(member.last_sign_in_at)}` : ''}`;
  } else if (new Date(member.invite_expires) > new Date()) {
    detail = `${ROLE_NAME[member.role]} · invite not used yet (until ${formatDate(member.invite_expires)})`;
  } else {
    detail = `${ROLE_NAME[member.role]} · invite expired`;
  }
  info.appendChild(el('p', 'small muted', detail));
  row.appendChild(info);

  if (member.joined) {
    const other = member.role === 'owner' ? 'moderator' : 'owner';
    const swap = el('button', null, `Make ${ROLE_NAME[other].toLowerCase()}`);
    swap.type = 'button';
    swap.addEventListener('click', async () => {
      if (member.is_me && other === 'moderator' && !confirm('Make yourself a moderator? You will no longer be able to move the monument or manage the team.')) return;
      swap.disabled = true;
      const { error } = await supabase.rpc('set_team_role', { p_id: member.id, p_role: other });
      if (error) { alert(friendlyError(error)); swap.disabled = false; return; }
      if (member.is_me) { location.reload(); return; }
      loadTeam();
    });
    row.appendChild(swap);
  }

  const remove = el('button', 'danger', member.joined ? 'Remove' : 'Cancel invite');
  remove.type = 'button';
  remove.addEventListener('click', async () => {
    const question = member.is_me
      ? 'Remove yourself from the team? You will lose access to this page.'
      : member.joined ? `Remove ${member.label} from the team? Their account stays, but they lose access to this page.` : `Cancel the invite for ${member.label}?`;
    if (!confirm(question)) return;
    remove.disabled = true;
    const { error } = await supabase.rpc('remove_team_member', { p_id: member.id });
    if (error) { alert(friendlyError(error)); remove.disabled = false; return; }
    if (member.is_me) { location.reload(); return; }
    loadTeam();
  });
  row.appendChild(remove);
  return row;
}

async function loadTeam() {
  const list = $('team-list');
  list.replaceChildren();
  const { data, error } = await supabase.rpc('team_overview');
  if (error) { list.textContent = friendlyError(error); return; }
  data.forEach((m) => list.appendChild(teamRow(m)));
}

$('create-invite').addEventListener('click', async () => {
  status('invite-status', '');
  $('invite-result').hidden = true;
  const label = $('invite-label').value.trim();
  if (!label) { status('invite-status', 'Add a name or email so you know who it’s for.', 'error'); return; }
  const roleChoice = $('invite-role').value;
  const { data: code, error } = await supabase.rpc('create_team_invite', { p_label: label, p_role: roleChoice });
  if (error) { status('invite-status', friendlyError(error), 'error'); return; }
  $('invite-code-text').textContent = code;
  $('invite-result').hidden = false;
  $('invite-label').value = '';
  const teamPage = new URL('owner.html', location.href).href;
  const accountPage = new URL('account.html?next=owner.html', location.href).href;
  $('copy-invite').onclick = async () => {
    const message = `You're invited to help run Memory Space as a ${ROLE_NAME[roleChoice].toLowerCase()}.\n\n`
      + `1. Create an account (or sign in): ${accountPage}\n`
      + `2. Open the team page: ${teamPage}\n`
      + `3. Enter this code: ${code}\n\nThe code works once and expires in 7 days.`;
    try { await navigator.clipboard.writeText(message); $('copy-invite').textContent = 'Copied'; }
    catch { prompt('Copy this message:', message); }
  };
  $('copy-invite').textContent = 'Copy invite message';
  loadTeam();
});

// ---------------------------------------------------------------------------
// Connection points rewards (team): add, edit, switch off, delete; claims to mark as given
// ---------------------------------------------------------------------------
async function loadRewards() {
  const list = $('rewards-team-list');
  list.replaceChildren();
  try {
    const rewards = await fetchAllRewards();
    if (!rewards.length) list.appendChild(el('p', 'small muted', 'No rewards yet. Add one below.'));
    for (const r of rewards) {
      const row = el('div', 'reward-edit');
      const title = el('input'); title.type = 'text'; title.maxLength = 80; title.value = r.title; title.setAttribute('aria-label', 'Reward');
      const desc = el('input'); desc.type = 'text'; desc.maxLength = 500; desc.value = r.description || ''; desc.placeholder = 'Details (optional)'; desc.setAttribute('aria-label', 'Details');
      const pts = el('input'); pts.type = 'number'; pts.min = '1'; pts.max = '100000'; pts.value = String(r.points_needed); pts.className = 'number-setting'; pts.setAttribute('aria-label', 'Points needed');
      const badge = el('input'); badge.type = 'text'; badge.maxLength = 8; badge.value = r.badge || ''; badge.placeholder = 'Badge 🏅'; badge.className = 'badge-input'; badge.setAttribute('aria-label', 'Badge emoji (optional)');
      const badgeTitle = el('input'); badgeTitle.type = 'text'; badgeTitle.maxLength = 24; badgeTitle.value = r.badge_title || ''; badgeTitle.placeholder = 'Badge title (optional)'; badgeTitle.className = 'badge-title-input'; badgeTitle.setAttribute('aria-label', 'Badge title (optional)');
      const activeLabel = el('label', 'check small');
      const active = el('input'); active.type = 'checkbox'; active.checked = r.active;
      activeLabel.append(active, ' Available');
      const save = el('button', 'primary', 'Save'); save.type = 'button';
      const del = el('button', 'danger', 'Delete'); del.type = 'button';
      save.addEventListener('click', async () => {
        const n = Math.round(Number(pts.value));
        if (!title.value.trim() || !(n >= 1)) { status('rewards-status', 'Give it a name and a number of points.', 'error'); return; }
        if (badge.value.trim() && !isBadge(badge.value)) { status('rewards-status', 'A badge is an emoji (or a few), with no letters or numbers.', 'error'); return; }
        if (badgeTitle.value.trim() && !badge.value.trim()) { status('rewards-status', 'A badge title goes with a badge emoji: add the emoji too.', 'error'); return; }
        try { await saveReward({ id: r.id, title: title.value.trim(), description: desc.value.trim(), points_needed: n, active: active.checked, badge: badge.value, badge_title: badgeTitle.value }); status('rewards-status', `Saved “${title.value.trim()}”.`, 'ok'); loadRewards(); }
        catch (err) { status('rewards-status', friendlyError(err), 'error'); }
      });
      del.addEventListener('click', async () => {
        if (!confirm(`Delete “${r.title}”? Claims for it are deleted too. To hide it instead, untick Available.`)) return;
        try { await deleteReward(r.id); loadRewards(); } catch (err) { status('rewards-status', friendlyError(err), 'error'); }
      });
      const line = el('div', 'row');
      line.append(pts, el('span', 'small muted', 'points'), badge, badgeTitle, activeLabel, save, del);
      row.append(title, desc, line);
      list.appendChild(row);
    }
  } catch (err) { status('rewards-status', friendlyError(err), 'error'); }
  loadClaims();
}

$('rw-add').addEventListener('click', async () => {
  const n = Math.round(Number($('rw-points').value));
  if (!$('rw-title').value.trim() || !(n >= 1)) { status('rewards-status', 'Give it a name and a number of points.', 'error'); return; }
  if ($('rw-badge').value.trim() && !isBadge($('rw-badge').value)) { status('rewards-status', 'A badge is an emoji (or a few), with no letters or numbers.', 'error'); return; }
  if ($('rw-badge-title').value.trim() && !$('rw-badge').value.trim()) { status('rewards-status', 'A badge title goes with a badge emoji: add the emoji too.', 'error'); return; }
  try {
    await saveReward({ title: $('rw-title').value.trim(), description: $('rw-desc').value.trim(), points_needed: n, badge: $('rw-badge').value, badge_title: $('rw-badge-title').value });
    $('rw-title').value = ''; $('rw-desc').value = ''; $('rw-badge').value = ''; $('rw-badge-title').value = '';
    status('rewards-status', 'Reward added.', 'ok');
    loadRewards();
  } catch (err) { status('rewards-status', friendlyError(err), 'error'); }
});

async function loadClaims() {
  const box = $('claims-list');
  box.replaceChildren();
  let claims = [];
  try { claims = await fetchRewardClaims(); } catch (err) { status('rewards-status', friendlyError(err), 'error'); return; }
  // Claims don't need approval: this is a record of who claimed what (to hand over any physical rewards).
  $('claims-count').textContent = String(claims.length);
  $('claims-count').hidden = !claims.length;
  if (!claims.length) { box.appendChild(el('p', 'small muted', 'No claims yet.')); return; }
  for (const c of claims) {
    const row = el('div', 'memory-row');
    const info = el('div', 'grow');
    info.append(el('p', null, `${c.reward} → ${c.email}`),
      el('p', 'small muted', `${c.points_spent ? `spent ${c.points_spent} points` : 'claimed before points were spent'} · ${formatDate(c.created_at)} · ${c.total} left to spend`));
    row.append(info);
    box.appendChild(row);
  }
}

// ---------------------------------------------------------------------------
// Draft bar: what's waiting to be published, Preview, Publish, Discard
// ---------------------------------------------------------------------------
const SETTING_NAMES = () => Object.fromEntries(SETTING_GROUPS.flatMap(([, items]) => items.map(([k, label]) => [k, label])));

function describeDraft(c) {
  const out = [];
  const names = SETTING_NAMES();
  Object.assign(names, NUMBER_SETTINGS);
  for (const [k, v] of Object.entries(c.settings || {})) out.push(`${names[k] || k}: ${typeof v === 'boolean' ? (v ? 'on' : 'off') : v}`);
  for (const [k, v] of Object.entries(c.emotions || {})) out.push(`${emotionInfo(k)?.label || k} colour → ${v.color}`);
  for (const [k, v] of Object.entries(c.scales || {})) out.push(`Slider step ${k}: ${[v.label && `“${v.label}”`, v.color].filter(Boolean).join(', ')}`);
  for (const [, v] of Object.entries(c.reactions || {})) {
    if (v.removed) out.push('Remove a reaction');
    else if (v.new) out.push(`New reaction ${v.emoji}${v.label ? ` ${v.label}` : ''}`);
    else out.push(v.emoji ? `Reaction → ${v.emoji}` : `Reaction ${v.label != null ? 'name' : 'colour'}`);
  }
  for (const [k, v] of Object.entries(c.assets || {})) out.push(`${ASSET_NAME[k] || k}: ${v.removed ? 'back to the default' : 'new upload'}`);
  for (const [k, v] of Object.entries(c.monuments || {})) {
    const title = v.title || monuments.find((m) => m.id === Number(k))?.title || `Monument ${k}`;
    const bits = [];
    if (v.mounted === true && 'latitude' in v) bits.push('placed / moved');
    else if (v.mounted === false) bits.push('unmounted');
    else if ('heading_deg' in v || 'location_hint' in v || 'indoor' in v) bits.push('placement details');
    if (v.title) bits.push('renamed');
    if ('city' in v || 'address' in v) bits.push('city / address');
    out.push(`${title}: ${bits.join(', ') || 'changed'}`);
  }
  return out;
}

async function refreshDraftBar(changes = null) {
  const c = changes || await fetchDraft();
  const n = draftCount(c);
  $('draft-bar').classList.toggle('has-changes', n > 0);
  $('draft-title').textContent = n ? `${n} unpublished ${n === 1 ? 'change' : 'changes'}` : 'Everything is published';
  $('draft-text').hidden = n > 0;
  const list = $('draft-list');
  list.replaceChildren(...describeDraft(c).map((t) => el('li', null, t)));
  list.hidden = !n;
  $('draft-actions').hidden = !n;
  $('draft-note').hidden = !n;
  draftPending = n;
  $('draft-pill').textContent = `${n} unpublished · Review`;
  updateDraftPill();
}
window.addEventListener('draftchange', (e) => refreshDraftBar(e.detail));

// When the draft bar is scrolled out of view, a small button brings you back to it.
let draftPending = 0;
let draftBarVisible = true;
function updateDraftPill() { $('draft-pill').hidden = !draftPending || draftBarVisible || $('tools').hidden; }
new IntersectionObserver(([entry]) => { draftBarVisible = entry.isIntersecting; updateDraftPill(); }).observe($('draft-bar'));
$('draft-pill').addEventListener('click', () => $('draft-bar').scrollIntoView({ behavior: 'smooth', block: 'start' }));

$('draft-publish').addEventListener('click', async () => {
  if (!confirm('Publish these changes? Everyone will see them.')) return;
  const b = $('draft-publish');
  b.disabled = true;
  status('draft-status', 'Publishing...');
  try {
    await publishDraft();
    status('draft-status', 'Published. Visitors see the changes within about 20 seconds.', 'ok');
    setTimeout(() => location.reload(), 900);
  } catch (err) { status('draft-status', friendlyError(err), 'error'); }
  finally { b.disabled = false; }
});

$('draft-discard').addEventListener('click', async () => {
  if (!confirm('Throw away all unpublished changes? The live site stays as it is.')) return;
  status('draft-status', 'Discarding...');
  try {
    await discardDraft();
    status('draft-status', 'Discarded.', 'ok');
    setTimeout(() => location.reload(), 700);
  } catch (err) { status('draft-status', friendlyError(err), 'error'); }
});

// ---------------------------------------------------------------------------
// Tabs: Monuments, Altars, Shrines, Rewards, Site & team. The open tab is kept in the address (#altars)
// so a reload or a shared link opens the same one.
// ---------------------------------------------------------------------------
const TABS = ['monuments', 'altars', 'shrines', 'rewards', 'site'];
const tabCounts = { monuments: 0, altars: 0, shrines: 0, rewards: 0, site: 0 };

function updateTabBadges() {
  for (const tab of TABS) {
    const b = document.querySelector(`[data-tab-badge="${tab}"]`);
    if (!b) continue;
    b.textContent = String(tabCounts[tab] || 0);
    b.hidden = !tabCounts[tab];
  }
}

function showTab(tab, { remember = true } = {}) {
  if (!TABS.includes(tab)) tab = 'monuments';
  document.querySelectorAll('.team-tabs [data-tab]').forEach((b) => {
    const on = b.dataset.tab === tab;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', String(on));
    b.tabIndex = on ? 0 : -1;
    if (on) b.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });
  document.querySelectorAll('.tab-panel').forEach((p) => { p.hidden = p.dataset.panel !== tab; });
  // One "Sort memories" control, moved to whichever review list is showing.
  const sort = $('moderation-sort')?.closest('.row');
  const slot = document.querySelector(`.tab-panel[data-panel="${tab}"] .sort-slot`) || $('sort-home');
  if (sort && slot && sort.parentElement !== slot) slot.appendChild(sort);
  if (tab === 'monuments' && map) setTimeout(() => map.invalidateSize(), 50);  // the map was hidden
  if (remember) history.replaceState(null, '', `#${tab}`);
}

document.querySelectorAll('.team-tabs [data-tab]').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
document.querySelector('.team-tabs')?.addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
  const current = TABS.findIndex((t) => document.querySelector(`.team-tabs [data-tab="${t}"]`).classList.contains('on'));
  const next = TABS[(current + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length];
  showTab(next);
  document.querySelector(`.team-tabs [data-tab="${next}"]`).focus();
});
showTab(location.hash.slice(1), { remember: false });

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
async function loadTools(user) {
  const isOwner = role === 'owner';
  $('role-line').textContent = `Signed in as ${user.email} · ${ROLE_NAME[role]}`;
  $('mount-card').hidden = !isOwner;
  $('team-card').hidden = !isOwner;
  document.querySelectorAll('.models-card').forEach((c) => { c.hidden = !isOwner; });
  refreshDraftBar();
  loadRewards();
  await loadEmotionColors();
  await Promise.all([loadReactionTypes(), loadScaleColors(), loadSettings()]);

  try {
    monuments = await fetchMonuments();
    statue = monuments[0] || null;
  } catch (err) {
    status('save-status', friendlyError(err), 'error');
  }
  renderMountState();

  if (isOwner) {
    const hasSpot = statue && (statue.latitude || statue.longitude);
    if (!map) {
      if (hasSpot) {
        initMap(statue.latitude, statue.longitude);
      } else {
        initMap(34.0522, -118.2437); // any start point; use "my current location" or drag the pin
        $('use-location').click();
      }
    }
    await selectMonument(statue?.id);
    loadTeam();
    loadAssets();
  }
  loadModeration();
  loadAddresses();
  loadBannedWords();
}

showForSession();
