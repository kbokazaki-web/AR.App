// Monuments page: every main monument to pick from. Shows each one's city; with the visitor's
// location (if they allow it), the distance and, for monuments in their city, the address.
import {
  isConfigured, friendlyError, fetchMonuments, fetchMonumentSpots, fetchMonumentCounts, fetchSettings, myRole,
} from './backend.js';
import { distanceMeters, formatDistance } from './geo.js';
import { el } from './reader.js';

const $ = (id) => document.getElementById(id);
let here = null;   // { lat, lon, accuracy } once the visitor allows it

function status(text, kind = '') {
  const s = $('list-status');
  s.textContent = text;
  s.className = `status ${kind}`;
  s.hidden = !text;
}

function card(m, count, settings, isTeam) {
  const c = el('div', `card monument-card${m.mounted ? '' : ' not-mounted'}`);
  c.appendChild(el('h2', 'card-title', m.title));
  const near = m.latitude != null;
  const where = near && m.address ? [m.address, m.city].filter(Boolean).join(', ') : m.city;
  if (where) c.appendChild(el('p', 'monument-place', `📍 ${where}`));
  if (near && m.location_hint) c.appendChild(el('p', 'small muted', m.location_hint));
  const bits = [`${count || 0} ${count === 1 ? 'memory' : 'memories'}`];
  if (!m.mounted) bits.push('not on display (team preview)');
  else if (here && near) bits.push(`${formatDistance(distanceMeters(here.lat, here.lon, m.latitude, m.longitude))} away`);
  else if (here && m.city) bits.push(`not in your area`);
  c.appendChild(el('p', 'small muted', bits.join(' · ')));
  if (!near && m.city && m.mounted && !isTeam) {
    c.appendChild(el('p', 'small muted', `The address shows once you’re in ${m.city}.`));
  }
  const row = el('div', 'row');
  const see = el('a', 'button primary', 'See it');
  see.href = `view.html?m=${m.id}`;
  row.appendChild(see);
  if (settings.allow_main_memories !== false && m.mounted) {
    const add = el('a', 'button', 'Add a memory');
    add.href = `add.html?m=${m.id}`;
    row.appendChild(add);
  }
  c.appendChild(row);
  return c;
}

async function load() {
  const list = $('monument-list');
  if (!isConfigured()) { status('The site isn’t connected yet.', 'error'); return; }
  try {
    const [all, counts, settings, role] = await Promise.all([
      fetchMonuments(), fetchMonumentCounts(), fetchSettings(), myRole().catch(() => null),
    ]);
    const isTeam = Boolean(role);
    let shown = all.filter((m) => isTeam || (m.mounted && settings.main_monument_visible !== false));
    // Spots (and addresses) of the monuments in the visitor's city; the team gets them all.
    const spots = (here || isTeam) ? await fetchMonumentSpots(here?.lat ?? null, here?.lon ?? null, here?.accuracy ?? null).catch(() => []) : [];
    const byId = Object.fromEntries(spots.map((s) => [s.id, s]));
    shown = shown.map((m) => ({ ...m, ...(byId[m.id] || {}) }));
    // Nearest first when we know where you are; otherwise in the order the team made them.
    if (here) {
      const far = Number.MAX_VALUE;
      const d = (m) => (m.latitude != null ? distanceMeters(here.lat, here.lon, m.latitude, m.longitude) : far);
      shown.sort((a, b) => d(a) - d(b));
    }
    list.replaceChildren();
    if (!shown.length) { list.appendChild(el('p', 'muted', 'No monuments are on display right now.')); return; }
    shown.forEach((m) => list.appendChild(card(m, counts[m.id], settings, isTeam)));
    $('near-card').hidden = Boolean(here) || !navigator.geolocation;
    status('');
  } catch (err) {
    status(friendlyError(err), 'error');
  }
}

function locate({ quiet = false } = {}) {
  if (!navigator.geolocation) return;
  if (!quiet) { $('use-location').disabled = true; status('Getting your location...'); }
  navigator.geolocation.getCurrentPosition((pos) => {
    here = { lat: pos.coords.latitude, lon: pos.coords.longitude, accuracy: pos.coords.accuracy };
    $('use-location').disabled = false;
    load();
  }, () => {
    $('use-location').disabled = false;
    if (!quiet) status('Couldn’t get your location. You can still pick any monument.', 'error');
  }, { enableHighAccuracy: false, maximumAge: 60000, timeout: 15000 });
}

$('use-location').addEventListener('click', () => locate());
load();
// If location is already allowed, use it straight away (no prompt).
navigator.permissions?.query({ name: 'geolocation' }).then((p) => { if (p.state === 'granted') locate({ quiet: true }); }).catch(() => {});
