// Discussions page: list the open discussions, start a new one, share one (link + QR codes).
import {
  isConfigured, friendlyError, fetchSettings, fetchDiscussions, fetchDiscussionCounts, createDiscussion,
  reportDiscussion, discussionLinks, myRole, currentUser,
} from './backend.js';
import { el } from './reader.js';
import { renderQrs } from './share.js';
import { shrineAccess } from './unlocks.js';

const $ = (id) => document.getElementById(id);
const REPORTED_KEY = 'memoryspace.reportedDiscussions';
let pinned = null; // { lat, lon, accuracy } when "pin it here" is ticked

function status(id, text, kind = '') {
  const s = $(id);
  s.textContent = text;
  s.className = `status ${kind}`;
  s.hidden = !text;
}

// ---------------------------------------------------------------------------
// Sharing: link + QR codes
// ---------------------------------------------------------------------------
async function showShare(d, intro) {
  const links = discussionLinks(d.id);
  $('share-title').textContent = d.title;
  $('share-text').textContent = intro;
  $('share-open').href = `view.html?d=${d.id}`;
  renderQrs($('share-qrs'), [
    { url: links.view, label: 'Open the altar', title: d.title },
    { url: links.add, label: 'Add a memory', title: d.title },
  ]);
  $('share-card').hidden = false;
  $('share-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
$('share-close').addEventListener('click', () => { $('share-card').hidden = true; });

// ---------------------------------------------------------------------------
// List
// ---------------------------------------------------------------------------
function reportedList() {
  try { return JSON.parse(localStorage.getItem(REPORTED_KEY) || '[]'); } catch { return []; }
}

// A shrine someone hasn't unlocked yet: a locked teaser (no topic, spot or way in).
function lockedShrineCard(d) {
  const card = el('div', 'card discussion-item shrine-locked');
  const h = el('h3', null, d.title);
  h.append(' ', el('span', 'shrine-tag locked', '🔒 Shrine'));
  card.appendChild(h);
  card.appendChild(el('p', 'small muted', 'A beloved discussion became a shrine. Add a memory to any discussion to unlock shrines.'));
  return card;
}

function discussionCard(d, count, settings, canSeeShrines) {
  const shrine = (count || 0) >= (settings.pin_after_memories ?? 10);
  if (shrine && !canSeeShrines) return lockedShrineCard(d);
  const card = el('div', `card discussion-item${shrine ? ' is-shrine' : ''}`);
  const h = el('h3', null, d.title);
  if (shrine) h.append(' ', el('span', 'shrine-tag', '✨ Shrine'));
  card.appendChild(h);
  const topic = d.topic.length > 220 ? `${d.topic.slice(0, 217).trimEnd()}...` : d.topic;
  card.appendChild(el('p', 'discussion-topic small', topic));
  const meta = [`${count || 0} ${count === 1 ? 'memory' : 'memories'}`];
  if (d.latitude != null) meta.push(d.indoor ? '📍 pinned indoors' : '📍 pinned to a spot');
  card.appendChild(el('p', 'small muted', meta.join(' · ')));

  const row = el('div', 'row');
  const open = el('a', 'button primary', shrine ? 'Open the shrine' : 'Open the altar');
  open.href = `view.html?d=${d.id}`;
  row.appendChild(open);
  if (settings.allow_discussion_memories) {
    const add = el('a', 'button', 'Add a memory');
    add.href = `add.html?d=${d.id}`;
    row.appendChild(add);
  }
  const share = el('button', null, 'Share');
  share.type = 'button';
  share.addEventListener('click', () => showShare(d, 'Scan or send these so others can open the altar or add a memory.'));
  row.appendChild(share);
  card.appendChild(row);

  const report = el('button', 'report-button', reportedList().includes(d.id) ? 'Reported. Thank you.' : '⚑ Report');
  report.type = 'button';
  report.disabled = reportedList().includes(d.id);
  report.addEventListener('click', async () => {
    if (!confirm('Report this discussion as inappropriate? The team will review it.')) return;
    report.disabled = true;
    try {
      await reportDiscussion(d.id);
      try { localStorage.setItem(REPORTED_KEY, JSON.stringify([...reportedList(), d.id].slice(-300))); } catch { /* fine */ }
      report.textContent = 'Reported. Thank you.';
    } catch (err) {
      report.disabled = false;
      alert(friendlyError(err));
    }
  });
  card.appendChild(report);
  return card;
}

async function loadList(settings) {
  const list = $('discussion-list');
  list.replaceChildren();
  try {
    const [discussions, counts, canSeeShrines] = await Promise.all([fetchDiscussions(), fetchDiscussionCounts(), shrineAccess()]);
    if (!discussions.length) {
      list.appendChild(el('p', 'small muted', settings.allow_discussions ? 'No discussions yet. Start the first one!' : 'No discussions yet.'));
      return;
    }
    discussions.forEach((d) => list.appendChild(discussionCard(d, counts[d.id], settings, canSeeShrines)));
  } catch (err) {
    status('list-status', friendlyError(err), 'error');
  }
}

// ---------------------------------------------------------------------------
// Start a discussion
// ---------------------------------------------------------------------------
$('start-open').addEventListener('click', () => {
  $('start-open').hidden = true; $('start-blurb').hidden = true;
  $('start-form').hidden = false;
  $('d-title').focus();
});
$('d-cancel').addEventListener('click', () => {
  $('start-form').hidden = true;
  $('start-open').hidden = false; $('start-blurb').hidden = false;
});
$('d-topic').addEventListener('input', () => {
  $('d-counter').textContent = `${$('d-topic').value.length.toLocaleString()} / 1,500`;
});

$('d-pin').addEventListener('change', () => {
  pinned = null;
  $('d-indoor-wrap').hidden = !$('d-pin').checked;
  $('d-pin-warning').hidden = !$('d-pin').checked;
  const note = $('d-pin-status');
  if (!$('d-pin').checked) { note.hidden = true; return; }
  note.hidden = false;
  note.textContent = 'Getting your location...';
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const { latitude, longitude, accuracy } = pos.coords;
      pinned = { lat: latitude, lon: longitude, accuracy };
      note.textContent = accuracy > 25
        ? `Got it, but only to ±${Math.round(accuracy)} m (common indoors). It will be placed roughly here.`
        : `Got it (±${Math.round(accuracy)} m).`;
    },
    () => {
      $('d-pin').checked = false;
      $('d-indoor-wrap').hidden = true;
      note.textContent = 'Couldn’t get your location. Allow location access to pin it, or leave it unpinned.';
    },
    { enableHighAccuracy: true, timeout: 20000 }
  );
});

$('d-submit').addEventListener('click', async () => {
  status('d-status', '');
  const title = $('d-title').value.trim();
  const topic = $('d-topic').value.trim();
  if (!title) { status('d-status', 'Give your discussion a title.', 'error'); return; }
  if (!topic) { status('d-status', 'Explain the topic in a sentence or two.', 'error'); return; }
  if ($('d-pin').checked && !pinned) { status('d-status', 'Still getting your location: try again in a moment.', 'error'); return; }
  if (!$('d-consent').checked) { status('d-status', 'Please tick the box to confirm it will be public.', 'error'); return; }
  const button = $('d-submit');
  button.disabled = true;
  try {
    const result = await createDiscussion({
      title, topic,
      latitude: pinned?.lat ?? null, longitude: pinned?.lon ?? null,
      indoor: $('d-pin').checked && $('d-indoor').checked,
    });
    $('start-form').hidden = true;
    $('start-open').hidden = false; $('start-blurb').hidden = false;
    ['d-title', 'd-topic'].forEach((id) => { $(id).value = ''; });
    $('d-pin').checked = false; $('d-consent').checked = false; pinned = null;
    $('d-indoor-wrap').hidden = true; $('d-pin-status').hidden = true; $('d-pin-warning').hidden = true;
    if (result.status === 'approved') {
      await showShare({ id: result.id, title }, 'Your discussion is open. Share these so others can open the altar or add a memory.');
      loadList(await fetchSettings());
    } else {
      status('closed-note', 'Thank you! Your discussion is waiting for the team to approve it. It will appear here once approved.', 'ok');
    }
  } catch (err) {
    status('d-status', friendlyError(err), 'error');
  } finally {
    button.disabled = false;
  }
});

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
async function boot() {
  if (!isConfigured()) { status('list-status', 'Setup needed: add your Supabase URL and key in js/config.js.', 'error'); return; }
  const settings = await fetchSettings();
  $('start-card').hidden = !settings.allow_discussions;
  if (!settings.allow_discussions) status('closed-note', 'Starting new discussions is paused right now.');
  // Only the team can pin a discussion when it's made. Anyone else earns it: once it has enough
  // memories, whoever started it (signed in) can pin it from their account page.
  const [role, user] = await Promise.all([myRole().catch(() => null), currentUser().catch(() => null)]);
  const team = role === 'owner' || role === 'moderator';
  $('pin-wrap').hidden = !settings.allow_pinning || !team;
  const later = $('pin-later-note');
  later.hidden = !settings.allow_pinning || team;
  later.textContent = user
    ? `Once it has ${settings.pin_after_memories} memories it becomes a shrine, and you can pin it to a spot from Your account.`
    : `Once it has ${settings.pin_after_memories} memories it becomes a shrine, and whoever started it can pin it to a spot if they were signed in. Sign in first if you’d like that option.`;
  if (settings.approve_discussions) $('d-approval-note').textContent = 'New discussions are checked by the team before they appear.';
  loadList(settings);
}
boot();
