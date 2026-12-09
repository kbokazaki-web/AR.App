// "Your memories" page: optional visitor accounts.
import {
  isConfigured, friendlyError, currentUser, myRole, signIn, signUp, signOut, changePassword,
  fetchMyMemories, editMyMemory, deleteMyMemory, deleteMyAccount, photoUrl, fetchEmotions,
} from './backend.js';
import { openReader, formatDate, el, emotionTag } from './reader.js';
import { CONFIG } from './config.js';

const $ = (id) => document.getElementById(id);
const next = new URLSearchParams(location.search).get('next');
const SAFE_NEXT = ['add.html', 'view.html', 'owner.html', 'index.html'];
let mode = 'signin';
let emotions = [];

function status(id, text, kind = '') {
  const s = $(id);
  s.textContent = text;
  s.className = `status ${kind}`;
  s.hidden = !text;
}

// ---------------------------------------------------------------------------
// Sign in / create account
// ---------------------------------------------------------------------------
document.querySelectorAll('[data-mode]').forEach((tab) => {
  tab.addEventListener('click', () => {
    mode = tab.dataset.mode;
    document.querySelectorAll('[data-mode]').forEach((t) => t.setAttribute('aria-selected', String(t === tab)));
    $('confirm-wrap').hidden = mode !== 'signup';
    $('password').autocomplete = mode === 'signup' ? 'new-password' : 'current-password';
    $('auth-button').textContent = mode === 'signup' ? 'Create account' : 'Sign in';
    status('auth-status', '');
  });
});

$('auth-button').addEventListener('click', async () => {
  status('auth-status', '');
  if (!isConfigured()) { status('auth-status', 'Setup needed: add your Supabase URL and key in js/config.js.', 'error'); return; }
  const email = $('email').value.trim();
  const password = $('password').value;
  if (!email || !password) { status('auth-status', 'Enter your email and a password.', 'error'); return; }

  const button = $('auth-button');
  button.disabled = true;
  try {
    if (mode === 'signup') {
      if (password.length < 8) { status('auth-status', 'Use at least 8 characters for your password.', 'error'); return; }
      if (password !== $('password2').value) { status('auth-status', 'The two passwords don’t match.', 'error'); return; }
      const data = await signUp(email, password);
      if (!data.session) {
        status('auth-status', 'Almost there: check your email to confirm your account, then sign in here.', 'ok');
        return;
      }
    } else {
      await signIn(email, password);
    }
    if (next && SAFE_NEXT.includes(next)) { location.href = next; return; }
    await render();
  } catch (err) {
    status('auth-status', friendlyError(err), 'error');
  } finally {
    button.disabled = false;
  }
});

$('signout').addEventListener('click', async () => { await signOut(); render(); });

// ---------------------------------------------------------------------------
// Your memories
// ---------------------------------------------------------------------------
function statusPill(memory) {
  return memory.status === 'approved'
    ? el('span', 'pill live', 'On the monument')
    : el('span', 'pill wait', 'Waiting for review');
}

function editForm(memory, row) {
  const box = el('div', 'edit-box');
  const titleLabel = el('label', null, 'Title');
  const title = el('input'); title.type = 'text'; title.maxLength = CONFIG.limits.maxTitleChars; title.value = memory.title || '';
  const bodyLabel = el('label', null, 'Your memory');
  const body = el('textarea'); body.maxLength = CONFIG.limits.maxBodyChars; body.value = memory.body || '';
  const feelLabel = el('label', null, 'Emotion (optional)');
  const feel = el('select');
  feel.appendChild(new Option('No emotion', ''));
  emotions.forEach((e) => feel.appendChild(new Option(e.label, e.key)));
  feel.value = memory.emotion || '';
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
      const result = await editMyMemory(memory.id, { title: title.value, body: body.value, authorName: name.value, emotion: feel.value });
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
  const feeling = emotionTag(memory.emotion);
  if (feeling) info.appendChild(feeling);
  const meta = el('p', 'small muted');
  meta.append(statusPill(memory), ` ${formatDate(memory.created_at)}${memory.edited_at ? ' · edited' : ''}`);
  info.appendChild(meta);
  row.appendChild(info);

  const read = el('button', null, 'Read'); read.type = 'button';
  read.addEventListener('click', () => openReader(memory));
  const edit = el('button', null, 'Edit'); edit.type = 'button';
  edit.addEventListener('click', () => { row.hidden = true; row.after(editForm(memory, row)); });
  const del = el('button', 'danger', 'Delete'); del.type = 'button';
  del.addEventListener('click', async () => {
    if (!confirm(`Delete “${memory.title || 'this memory'}” for good? It will be removed from the monument.`)) return;
    del.disabled = true;
    try { await deleteMyMemory(memory); await loadMine('Deleted.'); }
    catch (err) { alert(friendlyError(err)); del.disabled = false; }
  });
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
  loadMine();
}

render();
