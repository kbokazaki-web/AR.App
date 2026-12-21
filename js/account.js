// "Your memories" page: optional visitor accounts.
import {
  isConfigured, friendlyError, currentUser, myRole, changePassword, signOut,
  fetchMyMemories, editMyMemory, deleteMyMemory, deleteMyAccount, photoUrl, fetchEmotions,
  fetchScaleColors, fetchMyDiscussions, deleteMyDiscussion, fetchSettings, fetchDiscussionCounts, pinMyDiscussion,
  fetchMyPoints, claimReward, fetchMyBadges, setMyBadge, setBadgeTitleInline,
} from './backend.js';
import { openReader, formatDate, el, feelingTag, badgeTag } from './reader.js';
import { placeSearchBox } from './place-search.js';
import { CONFIG } from './config.js';

const $ = (id) => document.getElementById(id);
let emotions = [];
let scales = [];

// Discussions you started while signed in
async function loadMyDiscussions() {
  const list = $('my-discussions');
  list.replaceChildren();
  status('disc-status', '');
  try {
    const [mine, settings, counts] = await Promise.all([fetchMyDiscussions(), fetchSettings({ fresh: true }), fetchDiscussionCounts()]);
    if (!mine.length) { list.appendChild(el('p', 'small muted', 'None yet. Start one on the Discussions page.')); return; }
    for (const d of mine) {
      const row = el('div', 'memory-row');
      const info = el('div', 'grow');
      info.appendChild(el('p', null, d.title));
      const meta = el('p', 'small muted');
      meta.append(d.status === 'approved' ? el('span', 'status-pill live', 'Open') : el('span', 'status-pill wait', d.status === 'rejected' ? 'Removed by the team' : 'Waiting for review'), ` ${formatDate(d.created_at)}`);
      info.appendChild(meta);
      row.appendChild(info);
      const open = el('a', 'button', 'Open');
      open.href = `view.html?d=${d.id}`;
      const del = el('button', 'danger', 'Delete'); del.type = 'button';
      del.addEventListener('click', async () => {
        if (!confirm(`Delete “${d.title}” and every memory in it, for good?`)) return;
        del.disabled = true;
        try { await deleteMyDiscussion(d.id); loadMyDiscussions(); }
        catch (err) { status('disc-status', friendlyError(err), 'error'); del.disabled = false; }
      });
      row.append(open, del);
      list.appendChild(row);
      if (d.status === 'approved' && settings.allow_pinning) list.appendChild(pinPanel(d, counts[d.id] || 0, settings.pin_after_memories));
    }
  } catch (err) {
    status('disc-status', friendlyError(err), 'error');
  }
}

// Connection points: visits and memory bonuses at main monuments and pinned shrines; rewards.
async function loadPoints() {
  try {
    const [p, settings] = await Promise.all([fetchMyPoints(), fetchSettings({ fresh: true })]);
    if (!p) return;
    $('points-total').textContent = `✨ ${p.total.toLocaleString()} ${p.total === 1 ? 'point' : 'points'} to spend`;
    $('points-earned').textContent = p.earned.toLocaleString();
    $('points-spent').textContent = p.spent.toLocaleString();
    $('points-left').textContent = p.total.toLocaleString();
    $('points-summary').hidden = false;
    $('points-how').textContent = `Collect ${settings.visit_points} points each time you look at a main monument or a pinned shrine through your camera at its spot (again every ${settings.revisit_days} ${settings.revisit_days === 1 ? 'day' : 'days'} per place), ${settings.memory_points} bonus points for adding a memory while you’re there (once a day per place), and ${settings.reaction_points} ${settings.reaction_points === 1 ? 'point' : 'points'} for each of someone else’s memories you react to (up to ${settings.max_reaction_points_day} reaction points a day).`;
    const list = $('rewards-list');
    list.replaceChildren();
    if (!p.rewards.length) list.appendChild(el('p', 'small muted', 'No rewards yet. The team will add some soon.'));
    const claimed = Object.fromEntries(p.claims.map((c) => [c.reward_id, c]));
    for (const r of p.rewards) {
      const reached = p.total >= r.points_needed;
      const row = el('div', `reward-row${reached ? '' : ' locked'}`);
      const info = el('div', 'grow');
      info.appendChild(el('p', null, `${reached ? '🎁' : '🔒'} ${r.title}${r.badge ? ` · badge ${r.badge}${r.badge_title ? ` ${r.badge_title}` : ''}` : ''}`));
      info.appendChild(el('p', 'small muted', `${r.points_needed.toLocaleString()} points${r.description ? ` · ${r.description}` : ''}`));
      if (!reached) {
        const bar = el('div', 'pin-progress');
        const fill = el('span');
        fill.style.width = `${Math.min(100, (p.total / r.points_needed) * 100)}%`;
        bar.appendChild(fill);
        info.appendChild(bar);
      }
      row.appendChild(info);
      if (claimed[r.id]) row.appendChild(el('span', 'status-pill live', 'Yours ✓'));
      else if (reached) {
        const b = el('button', 'primary', `Claim · ${r.points_needed.toLocaleString()}`);
        b.type = 'button';
        b.addEventListener('click', async () => {
          if (!confirm(`Spend ${r.points_needed.toLocaleString()} points on “${r.title}”? You’ll have ${(p.total - r.points_needed).toLocaleString()} left.`)) return;
          b.disabled = true;
          try {
            await claimReward(r.id); await loadPoints();
            status('points-status', r.badge
              ? `“${r.title}” is yours (${r.points_needed.toLocaleString()} points spent): your badge ${r.badge}${r.badge_title ? ` ${r.badge_title}` : ''} is ready. Pick which badge to wear above.`
              : `“${r.title}” is yours (${r.points_needed.toLocaleString()} points spent).`, 'ok');
          }
          catch (err) { status('points-status', friendlyError(err), 'error'); b.disabled = false; }
        });
        row.appendChild(b);
      }
      list.appendChild(row);
    }
    loadBadges();
    const history = $('points-history');
    // Earned and spent, newest first.
    const titles = Object.fromEntries(p.rewards.map((r) => [r.id, r.title]));
    const lines = [
      ...p.events.map((e) => {
        const where = e.place_type === 'shrine' ? 'shrine' : 'monument';
        const what = e.kind === 'visit' ? `Visited a ${where}` : e.kind === 'reaction' ? `Reacted to a memory at a ${where}` : `Added a memory at a ${where}, in person`;
        return { at: e.created_at, what, points: `+${e.points}`, cls: null };
      }),
      ...p.claims.filter((c) => c.points_spent).map((c) => ({
        at: c.created_at, what: `Spent on “${titles[c.reward_id] || 'a reward'}”`, points: `−${c.points_spent}`, cls: 'spent',
      })),
    ].sort((x, y) => (y.at || '').localeCompare(x.at || '')).slice(0, 60);
    history.replaceChildren(...lines.map((l) => {
      const li = el('li', l.cls);
      li.append(el('span', null, `${l.what} · ${formatDate(l.at)}`), el('strong', null, l.points));
      return li;
    }));
    if (!p.events.length) history.appendChild(el('li', 'muted', 'Nothing yet: visit a monument and look at it through your camera.'));
  } catch (err) {
    status('points-status', friendlyError(err), 'error');
  }
}

/** Badges you've earned (from rewards) and which one you wear next to your name. */
async function loadBadges() {
  let mine;
  try { mine = await fetchMyBadges(); } catch { return; }
  $('badge-box').hidden = !mine.badges.length;
  if (!mine.badges.length) return;
  const picks = $('badge-picks');
  const choose = async (rewardId, button) => {
    picks.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    try {
      const now = await setMyBadge(rewardId);
      status('points-status', now?.badge ? `You’re wearing ${now.badge}${now.badge_title ? ` ${now.badge_title}` : ''} on your memories.` : 'No badge: your name shows on its own.', 'ok');
    } catch (err) { status('points-status', friendlyError(err), 'error'); }
    loadBadges();
  };
  const options = [{ reward_id: null, badge: 'None', title: 'No badge' }, ...mine.badges];
  picks.replaceChildren(...options.map((b) => {
    const on = (mine.wearing ?? null) === b.reward_id;
    const button = el('button', `badge-pick${on ? ' on' : ''}`, b.badge);
    if (b.badge_title) button.append(el('span', 'badge-pick-title', b.badge_title));
    button.type = 'button';
    button.title = b.title;
    button.setAttribute('aria-pressed', String(on));
    button.setAttribute('aria-label', b.reward_id ? `Wear ${b.badge}${b.badge_title ? ` ${b.badge_title}` : ''} (${b.title})` : 'No badge');
    button.addEventListener('click', () => { if (!on) choose(b.reward_id, button); });
    return button;
  }));
  const worn = mine.badges.find((b) => b.reward_id === mine.wearing);
  const inline = mine.title_inline !== false;
  $('badge-inline-wrap').hidden = !worn?.badge_title;
  $('badge-inline').checked = inline;
  $('badge-preview').replaceChildren();
  if (worn) {
    $('badge-preview').append('Looks like: by Your name ', badgeTag(worn.badge, worn.badge_title, inline),
      ', or Anonymous ', badgeTag(worn.badge, worn.badge_title, inline), ' if you leave your name blank.');
    if (worn.badge_title && !inline) $('badge-preview').append(' Tap the emoji to see the title.');
  }
}

$('badge-inline').addEventListener('change', async (e) => {
  const inline = e.target.checked;
  e.target.disabled = true;
  try {
    await setBadgeTitleInline(inline);
    status('points-status', inline ? 'Your badge title shows next to the emoji.' : 'Your badge title shows when someone taps the emoji.', 'ok');
  } catch (err) { status('points-status', friendlyError(err), 'error'); }
  e.target.disabled = false;
  loadBadges();
});

/** Pinning your discussion: unlocked once it has enough memories; uses where you're standing. */
function pinPanel(d, count, needed) {
  const box = el('div', 'pin-panel small');
  const pinned = d.latitude != null;
  if (!pinned && count < needed) {
    box.appendChild(el('p', 'muted', `✨ ${count} of ${needed} memories. At ${needed} it becomes a shrine, and you can pin it to a spot.`));
    const bar = el('div', 'pin-progress');
    const fill = el('span');
    fill.style.width = `${Math.min(100, (count / needed) * 100)}%`;
    bar.appendChild(fill);
    box.appendChild(bar);
    return box;
  }
  box.appendChild(el('p', null, pinned
    ? `📍 Pinned at ${Number(d.latitude).toFixed(5)}, ${Number(d.longitude).toFixed(5)}${d.indoor ? ' (indoors)' : ''}.`
    : `✨ It’s a shrine now (${count} memories): you can pin it to a spot. Stand where you want it, then pin it.`));
  const indoorLabel = el('label', 'check');
  const indoor = el('input');
  indoor.type = 'checkbox';
  indoor.checked = Boolean(d.indoor);
  indoorLabel.append(indoor, ' This spot is indoors');
  const row = el('div', 'row');
  const pin = el('button', 'primary', pinned ? 'Move it to where I’m standing' : 'Pin it where I’m standing');
  pin.type = 'button';
  pin.addEventListener('click', () => {
    if (!navigator.geolocation) { status('disc-status', 'This browser can’t share your location.', 'error'); return; }
    if (!confirm('Everyone who visits the site will be able to find this spot. Is it a public place where anyone is welcome?')) return;
    pin.disabled = true;
    status('disc-status', 'Getting your location...');
    navigator.geolocation.getCurrentPosition(async ({ coords }) => {
      if (coords.accuracy > 60 && !confirm(`Your location is only accurate to about ${Math.round(coords.accuracy)} m. Pin it anyway?`)) {
        pin.disabled = false; status('disc-status', ''); return;
      }
      try {
        await pinMyDiscussion(d.id, { lat: coords.latitude, lon: coords.longitude, indoor: indoor.checked });
        await loadMyDiscussions();
        status('disc-status', `“${d.title}” is pinned here. People can now find it at this spot too.`, 'ok');
      } catch (err) { status('disc-status', friendlyError(err), 'error'); pin.disabled = false; }
    }, () => { status('disc-status', 'Couldn’t get your location. Allow location access and try again.', 'error'); pin.disabled = false; },
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
  });
  row.appendChild(pin);
  if (pinned) {
    const unpin = el('button', null, 'Unpin');
    unpin.type = 'button';
    unpin.addEventListener('click', async () => {
      if (!confirm('Unpin it? People can still open it on a table near them.')) return;
      try { await pinMyDiscussion(d.id, null); await loadMyDiscussions(); status('disc-status', 'Unpinned.', 'ok'); }
      catch (err) { status('disc-status', friendlyError(err), 'error'); }
    });
    row.appendChild(unpin);
  }
  // Or type a location instead of standing there.
  const typed = placeSearchBox({
    label: pinned ? 'Or move it to an address' : 'Or type a location',
    placeholder: 'Street address or place name',
    button: 'Find',
    onPick: async (p) => {
      if (!confirm(`Pin “${d.title}” at ${p.label}?\n\nEveryone who visits the site will be able to find this spot. Is it a public place where anyone is welcome?`)) return;
      status('disc-status', 'Pinning...');
      try {
        await pinMyDiscussion(d.id, { lat: p.lat, lon: p.lon, indoor: indoor.checked });
        await loadMyDiscussions();
        status('disc-status', `“${d.title}” is pinned at ${p.label}. People can now find it there too.`, 'ok');
      } catch (err) { status('disc-status', friendlyError(err), 'error'); }
    },
  });
  box.append(el('p', 'small pin-warning', '⚠ Everyone who visits the site will be able to find this location, so pick it wisely: a public place where anyone is welcome, never a home or private address. It must also be at least 15 m from a main monument.'), indoorLabel, row, typed);
  return box;
}

function status(id, text, kind = '') {
  const s = $(id);
  s.textContent = text;
  s.className = `status ${kind}`;
  s.hidden = !text;
}

$('signout').addEventListener('click', async () => { await signOut(); render(); });

// ---------------------------------------------------------------------------
// Your memories
// ---------------------------------------------------------------------------
function statusPill(memory) {
  if (memory.status === 'rejected') return el('span', 'status-pill wait', 'Removed by the team');
  return memory.status === 'approved'
    ? el('span', 'status-pill live', 'On the monument')
    : el('span', 'status-pill wait', 'Waiting for review');
}

function editForm(memory, row) {
  const box = el('div', 'edit-box');
  const titleLabel = el('label', null, 'Title');
  const title = el('input'); title.type = 'text'; title.maxLength = CONFIG.limits.maxTitleChars; title.value = memory.title || '';
  const bodyLabel = el('label', null, 'Your memory');
  const body = el('textarea'); body.maxLength = CONFIG.limits.maxBodyChars; body.value = memory.body || '';
  // Main-monument memories have an emotion; discussion memories have a 1-8 slider value.
  const inDiscussion = Boolean(memory.discussion_id);
  const feelLabel = el('label', null, inDiscussion ? 'How you feel about it (optional)' : 'Emotion (optional)');
  const feel = el('select');
  feel.appendChild(new Option(inDiscussion ? 'Not set' : 'No emotion', ''));
  if (inDiscussion) scales.forEach((sc) => feel.appendChild(new Option(`${sc.level}: ${sc.label}`, String(sc.level))));
  else emotions.forEach((e) => feel.appendChild(new Option(e.label, e.key)));
  feel.value = inDiscussion ? String(memory.scale || '') : (memory.emotion || '');
  const nameLabel = el('label', null, 'Username (optional)');
  const name = el('input'); name.type = 'text'; name.maxLength = CONFIG.limits.maxNameChars; name.value = memory.author_name || '';
  const note = el('p', 'small muted', 'Edits are checked the same way as new memories. If something gets flagged, it waits for review before it shows again.');
  const msg = el('div', 'status'); msg.hidden = true;

  const save = el('button', 'primary', 'Save'); save.type = 'button';
  const cancel = el('button', null, 'Cancel'); cancel.type = 'button';
  const buttons = el('div', 'row'); buttons.style.marginTop = '10px';
  buttons.append(save, cancel);

  cancel.addEventListener('click', () => { box.remove(); row.hidden = false; });
  save.addEventListener('click', async () => {
    if (!body.value.trim()) { msg.textContent = 'Write something first.'; msg.className = 'status error'; msg.hidden = false; return; }
    save.disabled = true;
    try {
      const result = await editMyMemory(memory.id, {
        title: title.value, body: body.value, authorName: name.value,
        emotion: inDiscussion ? null : feel.value, scale: inDiscussion && feel.value ? Number(feel.value) : null,
      });
      await loadMine(result === 'pending' && memory.status === 'approved'
        ? 'Saved. Your edit was flagged, so the memory is hidden until the team checks it.'
        : 'Saved.');
    } catch (err) {
      msg.textContent = friendlyError(err); msg.className = 'status error'; msg.hidden = false;
      save.disabled = false;
    }
  });

  box.append(titleLabel, title, bodyLabel, body, feelLabel, feel, nameLabel, name, note, msg, buttons);
  return box;
}

function memoryRow(memory) {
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
  const meta = el('p', 'small muted');
  meta.append(statusPill(memory), ` ${formatDate(memory.created_at)}${memory.edited_at ? ' · edited' : ''}`);
  info.appendChild(meta);
  row.appendChild(info);

  const read = el('button', null, 'Read'); read.type = 'button';
  read.addEventListener('click', () => openReader(memory, { reactions: 'counts' }));
  const edit = el('button', null, 'Edit'); edit.type = 'button';
  edit.addEventListener('click', () => { row.hidden = true; row.after(editForm(memory, row)); });
  const del = el('button', 'danger', 'Delete'); del.type = 'button';
  del.addEventListener('click', async () => {
    if (!confirm(`Delete “${memory.title || 'this memory'}” for good? It will be removed from the monument.`)) return;
    del.disabled = true;
    try { await deleteMyMemory(memory); await loadMine('Deleted.'); }
    catch (err) { alert(friendlyError(err)); del.disabled = false; }
  });
  if (memory.status === 'rejected') edit.hidden = true;   // the team removed it
  row.append(read, edit, del);
  return row;
}

async function loadMine(message = '') {
  const list = $('my-list');
  list.replaceChildren();
  status('list-status', message, message ? 'ok' : '');
  try {
    const mine = await fetchMyMemories();
    if (!mine.length) {
      list.appendChild(el('p', 'small muted', 'Nothing yet. Memories you add while signed in will show up here.'));
      return;
    }
    mine.forEach((m) => list.appendChild(memoryRow(m)));
  } catch (err) {
    status('list-status', friendlyError(err), 'error');
  }
}

// ---------------------------------------------------------------------------
// Password and account
// ---------------------------------------------------------------------------
$('save-password').addEventListener('click', async () => {
  const a = $('new-password').value;
  const b = $('new-password2').value;
  if (a.length < 8) { status('password-status', 'Use at least 8 characters.', 'error'); return; }
  if (a !== b) { status('password-status', 'The two passwords don’t match.', 'error'); return; }
  try {
    await changePassword(a);
    $('new-password').value = ''; $('new-password2').value = '';
    status('password-status', 'Password changed.', 'ok');
  } catch (err) {
    status('password-status', friendlyError(err), 'error');
  }
});

$('delete-account').addEventListener('click', async () => {
  if (!confirm('Delete your account and all the memories you added with it? This can’t be undone.')) return;
  const button = $('delete-account');
  button.disabled = true;
  try {
    await deleteMyAccount();
    await render();
    status('auth-status', 'Your account and its memories were deleted.', 'ok');
  } catch (err) {
    status('delete-status', friendlyError(err), 'error');
    button.disabled = false;
  }
});

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
async function render() {
  const user = isConfigured() ? await currentUser() : null;
  $('signed-out').hidden = Boolean(user);
  $('signed-in').hidden = !user;
  if (!user) return;
  $('who').textContent = `Signed in as ${user.email}`;
  $('team-link').hidden = !(await myRole());
  try { emotions = await fetchEmotions(); } catch { emotions = []; }
  try { scales = await fetchScaleColors(); } catch { scales = []; }
  loadMine();
  loadMyDiscussions();
  loadPoints();
}

render();
