// Owner page: mount / move / unmount the monument, and moderate memories.
import { supabase, fetchStatue, isConfigured, friendlyError, approveMemory, rejectMemory, photoUrl } from './backend.js';
import { compassText, moveByMeters } from './geo.js';
import { openReader, closeReader, formatDate, el } from './reader.js';

const $ = (id) => document.getElementById(id);
const L = window.L; // Leaflet (loaded by owner.html)

let statue = null;
let map = null;
let marker = null;
let facingLine = null;

function status(id, text, kind = '') {
  const s = $(id);
  s.textContent = text;
  s.className = `status ${kind}`;
  s.hidden = !text;
}

// ---------------------------------------------------------------------------
// Sign in / out (the session is remembered by the browser)
// ---------------------------------------------------------------------------
async function showForSession() {
  const { data } = await supabase.auth.getSession();
  const signedIn = Boolean(data.session);
  $('signin').hidden = signedIn;
  $('tools').hidden = !signedIn;
  if (signedIn) await loadTools();
}

$('signin-button').addEventListener('click', async () => {
  status('signin-status', '');
  if (!isConfigured()) { status('signin-status', 'Setup needed: add your Supabase URL and key in js/config.js.', 'error'); return; }
  const { error } = await supabase.auth.signInWithPassword({ email: $('email').value.trim(), password: $('password').value });
  if (error) { status('signin-status', 'Wrong email or password.', 'error'); return; }
  showForSession();
});

$('signout').addEventListener('click', async () => {
  await supabase.auth.signOut();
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

$('use-location').addEventListener('click', () => {
  status('save-status', 'Getting your location...');
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const { latitude, longitude, accuracy } = pos.coords;
      marker.setLatLng([latitude, longitude]);
      map.setView([latitude, longitude], 19);
      updateFacing();
      status('save-status', `Pin moved to you (GPS ±${Math.round(accuracy)} m). Fine-tune it on the map if needed.`);
    },
    () => status('save-status', 'Couldn’t get your location. Allow location access, or drag the pin.', 'error'),
    { enableHighAccuracy: true, timeout: 20000 }
  );
});

// ---------------------------------------------------------------------------
// Mount / move / unmount
// ---------------------------------------------------------------------------
async function saveStatue(changes, successText) {
  status('save-status', 'Saving...');
  const { data, error } = await supabase
    .from('statue')
    .update({ ...changes, updated_at: new Date().toISOString() })
    .eq('id', 1)
    .select();
  if (error) { status('save-status', friendlyError(error), 'error'); return; }
  if (!data || data.length === 0) { status('save-status', 'This account isn’t the monument owner (check OWNER_EMAIL in the SQL).', 'error'); return; }
  statue = data[0];
  renderMountState();
  status('save-status', successText, 'ok');
}

$('save').addEventListener('click', () => {
  const { lat, lng } = marker.getLatLng();
  saveStatue({
    mounted: true,
    latitude: lat,
    longitude: lng,
    heading_deg: headingDeg(),
    heading_known: true,
    location_hint: $('hint').value.trim(),
    indoor: $('indoor').checked,
  }, 'Mounted. Visitors will see it here within about 20 seconds.');
});

$('unmount').addEventListener('click', () => {
  if (!confirm('Hide the monument for everyone? Memories are kept and come back when you mount it again.')) return;
  saveStatue({ mounted: false }, 'Unmounted. It no longer appears for visitors.');
});

function renderMountState() {
  $('mount-state').textContent = statue?.mounted
    ? `Mounted at ${statue.latitude.toFixed(5)}, ${statue.longitude.toFixed(5)}, facing ${compassText(statue.heading_deg)}.`
    : 'Not mounted. Place the pin and tap “Mount it here”.';
  $('save').textContent = statue?.mounted ? 'Move it here' : 'Mount it here';
}

// ---------------------------------------------------------------------------
// Moderation: review queue, approved memories, strikes, banned words
// ---------------------------------------------------------------------------
const REASON_TEXT = {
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
  try { await fn(); await loadMemories(); await loadAddresses(); }
  catch (err) { alert(friendlyError(err)); button.disabled = false; }
}

function approveButton(memory) {
  const b = el('button', 'primary', 'Approve');
  b.addEventListener('click', () => act(b, async () => { await approveMemory(memory.id); closeReader(); }));
  return b;
}

function rejectButton(memory) {
  const b = el('button', 'danger', 'Reject');
  b.addEventListener('click', () => {
    if (!confirm(`Delete “${memory.title || 'this memory'}” permanently and add a strike to the address that posted it?`)) return;
    act(b, async () => { await rejectMemory(memory); closeReader(); });
  });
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
  const metaBits = [memory.author_name || 'Anonymous', formatDate(memory.created_at)];
  if (pending && memory.review_reason) metaBits.push(describeReasons(memory.review_reason));
  if (!pending && memory.report_count) metaBits.push(`⚑ ${memory.report_count}`);
  info.appendChild(el('p', 'small muted', metaBits.join(' · ')));
  row.appendChild(info);

  const read = el('button', null, 'Read');
  read.addEventListener('click', () => openReader(memory, {
    extra: (panel) => {
      const buttons = el('div', 'row');
      buttons.style.marginTop = '14px';
      if (pending) buttons.appendChild(approveButton(memory));
      buttons.appendChild(rejectButton(memory));
      panel.appendChild(buttons);
    },
  }));
  row.appendChild(read);
  if (pending) row.appendChild(approveButton(memory));
  row.appendChild(rejectButton(memory));
  return row;
}

async function loadMemories() {
  const { data, error } = await supabase.from('memories').select('*').order('slot_index', { ascending: false });
  const pendingList = $('pending-list');
  const approvedList = $('approved-list');
  pendingList.replaceChildren();
  approvedList.replaceChildren();
  if (error) { pendingList.textContent = friendlyError(error); return; }

  const pending = data.filter((m) => m.status === 'pending');
  const approved = data.filter((m) => m.status === 'approved');
  $('pending-count').textContent = String(pending.length);
  document.title = pending.length ? `(${pending.length}) Owner · Memory Space` : 'Owner · Memory Space';

  if (!pending.length) pendingList.appendChild(el('p', 'small muted', 'Nothing waiting.'));
  pending.forEach((m) => pendingList.appendChild(memoryRow(m, true)));

  if (!approved.length) approvedList.appendChild(el('p', 'small muted', 'No memories on the monument yet.'));
  approved.forEach((m) => approvedList.appendChild(memoryRow(m, false)));
}

async function loadAddresses() {
  const list = $('address-list');
  list.replaceChildren();
  const { data, error } = await supabase.from('poster_addresses').select('*').gt('strikes', 0).order('last_strike_at', { ascending: false });
  if (error) { list.textContent = friendlyError(error); return; }
  if (!data.length) { list.appendChild(el('p', 'small muted', 'No strikes.')); return; }

  data.forEach((a) => {
    const row = el('div', 'memory-row');
    const info = el('div', 'grow');
    info.appendChild(el('p', null, `Address #${a.ip_hash.slice(0, 8)}`));
    const level = a.strikes >= 4 ? 'blocked from posting' : a.strikes >= 2 ? 'posts wait for review' : 'warning';
    info.appendChild(el('p', 'small muted', `${a.strikes} strike${a.strikes === 1 ? '' : 's'} · ${level} · last ${formatDate(a.last_strike_at)}`));
    const forgive = el('button', null, 'Forgive');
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
// Boot
// ---------------------------------------------------------------------------
async function loadTools() {
  try {
    statue = await fetchStatue();
  } catch (err) {
    status('save-status', friendlyError(err), 'error');
  }
  renderMountState();

  const hasSpot = statue && (statue.latitude || statue.longitude);
  if (hasSpot) {
    $('heading').value = Math.round(statue.heading_deg || 0);
    $('hint').value = statue.location_hint || '';
    $('indoor').checked = Boolean(statue.indoor);
  }
  if (!map) {
    if (hasSpot) {
      initMap(statue.latitude, statue.longitude);
    } else {
      initMap(34.0522, -118.2437); // any start point; use "my current location" or drag the pin
      $('use-location').click();
    }
  }
  loadMemories();
  loadAddresses();
  loadBannedWords();
}

showForSession();
