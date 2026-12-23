// "Add a memory" page: the QR code points here.
import {
  addMemory, preparePhoto, isConfigured, friendlyError, currentUser, fetchEmotions,
  fetchSettings, fetchDiscussion, fetchScaleColors, fetchMonuments, memoryInPerson,
  newEditToken, windowEditKeys, rememberEditKey, forgetEditKey, memoryWithToken, editMemoryWithToken, deleteMemoryWithToken,
} from './backend.js';
import { CONFIG } from './config.js';
import { unlockShrines } from './unlocks.js';

const $ = (id) => document.getElementById(id);
const MAX = CONFIG.limits.maxBodyChars;
let activeTab = 'typed';
// add.html?d=12 adds to discussion 12 (with the slider) instead of the main monument (with emotions).
const discussionId = Number(new URLSearchParams(location.search).get('d')) || null;
let discussionOpen = !discussionId;
let chosenScale = null;
// add.html?m=3 adds to main monument 3. Without it (and with several monuments) there's a menu.
let monumentId = Number(new URLSearchParams(location.search).get('m')) || null;

// add.html?embed=1 inside the viewer: a panel over the camera view, so a placed relic (or the AR
// view) stays where it is. It tells the viewer when a memory is added, and when to close.
const EMBED = new URLSearchParams(location.search).has('embed') && window.parent !== window;
const toViewer = (type, extra = {}) => { if (EMBED) window.parent.postMessage({ type: `memoryspace:${type}`, ...extra }, location.origin); };
if (EMBED) {
  document.documentElement.classList.add('embedded');
  $('done-account').target = '_blank';
  for (const a of document.querySelectorAll('#see-link, #done-view')) {
    a.addEventListener('click', (e) => { e.preventDefault(); toViewer('close'); });
  }
  // Other links (sign in, your memories) open in a new tab, so the panel stays on the form.
  document.addEventListener('click', (e) => {
    const a = e.target.closest?.('a[href]');
    if (a && !a.matches('#see-link, #done-view') && !a.target) a.target = '_blank';
  }, true);
}

// ---------------------------------------------------------------------------
// Tabs, status, counters
// ---------------------------------------------------------------------------
document.querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    activeTab = tab.dataset.tab;
    document.querySelectorAll('.tab').forEach((t) => t.setAttribute('aria-selected', String(t === tab)));
    ['typed', 'document'].forEach((name) => { $(`panel-${name}`).hidden = name !== activeTab; });
    hideStatus();
  });
});

function showStatus(text, kind = '') {
  const s = $('status');
  s.textContent = text;
  s.className = `status ${kind}`;
  s.hidden = false;
}
function hideStatus() { $('status').hidden = true; }

function wireCounter(boxId, counterId) {
  const update = () => {
    const n = $(boxId).value.length;
    $(counterId).textContent = `${n.toLocaleString()} / ${MAX.toLocaleString()}`;
    $(counterId).classList.toggle('over', n >= MAX);
  };
  $(boxId).addEventListener('input', update);
  update();
  return update;
}
const updateTypedCounter = wireCounter('typed-body', 'typed-counter');
const updateDocCounter = wireCounter('doc-body', 'doc-counter');

if (!isConfigured()) showStatus('Setup needed: add your Supabase URL and key in js/config.js.', 'error');

// ---------------------------------------------------------------------------
// Optional account: memories added while signed in can be edited or deleted later
// ---------------------------------------------------------------------------
let signedInUser = null;
async function showAccountLine() {
  if (!isConfigured()) return;
  signedInUser = await currentUser();
  const line = $('account-line');
  line.replaceChildren();
  if (signedInUser) {
    line.append(`Signed in as ${signedInUser.email}. You can edit or delete this memory later in `);
    const a = document.createElement('a'); a.href = 'account.html'; a.textContent = 'Your memories';
    line.append(a, '. (Your email is never shown.)');
  } else {
    line.append('Want to edit or delete it later? ');
    const a = document.createElement('a'); a.href = 'login.html?next=add.html'; a.textContent = 'Sign in or create an account';
    line.append(a, ' first. It’s optional.');
  }
  line.hidden = false;
  $('guest-warning').hidden = Boolean(signedInUser);
  const back = encodeURIComponent(location.pathname.split('/').pop() + location.search);
  $('guest-signin').href = `login.html?next=${back}`;
  showGuestRecent();
}
showAccountLine();

// ---------------------------------------------------------------------------
// Not signed in: memories added in this window can be edited or deleted until it's closed
// ---------------------------------------------------------------------------
let editing = null;   // { token, memory } while the edit page is open
let lastToken = null;

async function showGuestRecent() {
  const box = $('guest-recent');
  const keys = signedInUser ? [] : windowEditKeys();
  if (!keys.length) { box.hidden = true; return; }
  const list = $('guest-recent-list');
  list.replaceChildren();
  let shown = 0;
  for (const k of keys.slice().reverse()) {
    let m = null;
    try { m = await memoryWithToken(k.token); } catch { continue; }
    if (!m) { forgetEditKey(k.token); continue; }
    const row = document.createElement('div');
    row.className = 'row guest-recent-row';
    const t = document.createElement('span');
    t.className = 'grow';
    t.textContent = m.title || m.body.slice(0, 40);
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = 'Edit';
    b.addEventListener('click', () => openGuestEdit(k.token, m));
    row.append(t, b);
    list.appendChild(row);
    shown += 1;
  }
  box.hidden = !shown;
}

function showEditStatus(text, kind = '') {
  const s = $('edit-status');
  s.textContent = text;
  s.className = `status ${kind}`;
  s.hidden = !text;
}

async function openGuestEdit(token, memory = null) {
  try { memory = memory || await memoryWithToken(token); } catch (err) { memory = null; }
  if (!memory) {
    forgetEditKey(token);
    alert('This memory can’t be edited any more.');
    return;
  }
  editing = { token, memory };
  $('edit-title').value = memory.title || '';
  $('edit-body').value = memory.body || '';
  $('edit-author').value = memory.author_name || '';
  showEditStatus('');
  $('form-page').hidden = true;
  $('done-page').hidden = true;
  $('guest-edit-page').hidden = false;
  window.scrollTo(0, 0);
}

$('edit-save').addEventListener('click', async () => {
  if (!editing) return;
  const body = $('edit-body').value.trim();
  if (!body) { showEditStatus('Write something first.', 'error'); return; }
  const button = $('edit-save');
  button.disabled = true;
  showEditStatus('Saving...');
  try {
    const status = await editMemoryWithToken(editing.token, {
      title: $('edit-title').value.trim() || titleFrom(body), body, authorName: $('edit-author').value,
      emotion: editing.memory.emotion, scale: editing.memory.scale,
    });
    editing.memory = { ...editing.memory, title: $('edit-title').value.trim(), body, author_name: $('edit-author').value.trim() };
    showEditStatus(status === 'pending'
      ? 'Saved. It will show again after a quick check by the team.'
      : 'Saved. Remember: you can only change it until you close this window.', 'ok');
    if (EMBED) toViewer('added', { status });
  } catch (err) {
    showEditStatus(friendlyError(err), 'error');
  } finally {
    button.disabled = false;
  }
});

$('edit-delete').addEventListener('click', async () => {
  if (!editing || !confirm('Delete this memory for good? This can’t be undone.')) return;
  try {
    await deleteMemoryWithToken(editing.token);
    forgetEditKey(editing.token);
    editing = null;
    if (EMBED) toViewer('added', { status: 'deleted' });
    alert('Your memory was deleted.');
    window.location.reload();
  } catch (err) {
    showEditStatus(friendlyError(err), 'error');
  }
});

$('edit-cancel').addEventListener('click', () => {
  editing = null;
  $('guest-edit-page').hidden = true;
  $('form-page').hidden = false;
  showGuestRecent();
  window.scrollTo(0, 0);
});

$('guest-edit-latest').addEventListener('click', () => { if (lastToken) openGuestEdit(lastToken); });

// ---------------------------------------------------------------------------
// Emotion (optional): sets the colour of the memory on the monument
// ---------------------------------------------------------------------------
let chosenEmotion = null;
async function showEmotionPicker() {
  const picker = $('emotion-picker');
  let emotions = [];
  try { emotions = isConfigured() ? await fetchEmotions() : []; } catch { /* offline: no picker */ }
  if (!emotions.length) { picker.hidden = true; $('emotion-label').hidden = true; return; }
  picker.replaceChildren();
  for (const e of emotions) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'emotion-chip';
    chip.setAttribute('role', 'radio');
    chip.setAttribute('aria-checked', 'false');
    chip.style.color = e.color;
    const dot = document.createElement('span'); dot.className = 'dot'; dot.style.background = e.color;
    const label = document.createElement('span'); label.className = 'label'; label.textContent = e.label;
    chip.append(dot, label);
    chip.addEventListener('click', () => {
      chosenEmotion = chosenEmotion === e.key ? null : e.key;
      picker.querySelectorAll('.emotion-chip').forEach((c) => c.setAttribute('aria-checked', 'false'));
      if (chosenEmotion) chip.setAttribute('aria-checked', 'true');
    });
    picker.appendChild(chip);
  }
}
showEmotionPicker();

// ---------------------------------------------------------------------------
// Dictation: speech becomes typed words (built into Chrome and Safari). Nothing is recorded.
// ---------------------------------------------------------------------------
const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
if (SpeechRecognition) {
  const dictate = $('dictate');
  dictate.hidden = false;
  let recognition = null;

  dictate.addEventListener('click', () => {
    if (recognition) { recognition.stop(); return; }
    recognition = new SpeechRecognition();
    recognition.lang = navigator.language || 'en-US';
    recognition.continuous = true;
    recognition.interimResults = false;
    recognition.onresult = (event) => {
      const box = $('typed-body');
      for (let i = event.resultIndex; i < event.results.length; i++) {
        if (event.results[i].isFinal) {
          const text = event.results[i][0].transcript.trim();
          box.value = ((box.value ? box.value.trimEnd() + ' ' : '') + text).slice(0, MAX);
        }
      }
      updateTypedCounter();
    };
    recognition.onend = () => { recognition = null; dictate.textContent = '🎤 Speak and it types for you'; };
    recognition.onerror = (e) => showStatus(`Dictation stopped (${e.error}). You can keep typing.`, 'error');
    recognition.start();
    dictate.textContent = '■ Stop';
  });
}

// ---------------------------------------------------------------------------
// Document: read its text in the browser
// ---------------------------------------------------------------------------
let documentFileName = null;

async function readPdf(arrayBuffer) {
  const pdfjs = await import('https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs';
  const pdf = await pdfjs.getDocument({ data: arrayBuffer }).promise;
  const pages = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const content = await (await pdf.getPage(i)).getTextContent();
    pages.push(content.items.map((item) => item.str).join(' '));
  }
  return pages.join('\n\n');
}

$('doc-file').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  documentFileName = file.name;
  const ext = file.name.split('.').pop().toLowerCase();

  try {
    showStatus('Reading your document...');
    let text = '';
    if (ext === 'docx') {
      if (!window.mammoth) throw new Error('The Word reader is still loading. Try again in a moment.');
      text = (await window.mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() })).value;
    } else if (ext === 'pdf') {
      text = await readPdf(await file.arrayBuffer());
    } else if (['txt', 'md', 'text'].includes(ext) || file.type.startsWith('text/')) {
      text = await file.text();
    } else {
      throw new Error('That file type isn’t supported. Use .txt, .md, .docx or .pdf, or paste the text.');
    }

    text = text.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    if (!text) throw new Error('No text found in that file. (Scanned PDFs are pictures of text, so paste it instead.)');
    if (text.length > MAX) {
      text = text.slice(0, MAX);
      showStatus(`Memories can be up to ${MAX.toLocaleString()} characters, so only the start was kept. Edit it to keep the part you want.`);
    } else {
      hideStatus();
    }
    $('doc-body').value = text;
    updateDocCounter();
    if (!$('title').value.trim()) $('title').value = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').slice(0, 120);
  } catch (err) {
    showStatus(err.message || String(err), 'error');
  }
});

// ---------------------------------------------------------------------------
// Optional photo
// ---------------------------------------------------------------------------
let photoBlob = null;

$('photo-file').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  hideStatus();
  try {
    photoBlob = await preparePhoto(file);
    $('photo-preview').src = URL.createObjectURL(photoBlob);
    $('photo-preview').hidden = false;
    $('photo-remove').hidden = false;
  } catch (err) {
    photoBlob = null;
    $('photo-file').value = '';
    showStatus(err.message || String(err), 'error');
  }
});

$('photo-remove').addEventListener('click', () => {
  photoBlob = null;
  $('photo-file').value = '';
  $('photo-preview').hidden = true;
  $('photo-remove').hidden = true;
});

// ---------------------------------------------------------------------------
// Submit
// ---------------------------------------------------------------------------
function titleFrom(text) {
  const first = (text || '').trim().split('\n')[0].trim();
  if (!first) return '';
  return first.length > 48 ? `${first.slice(0, 45).trimEnd()}...` : first;
}

$('submit').addEventListener('click', async () => {
  hideStatus();
  if (!isConfigured()) { showStatus('Setup needed: add your Supabase URL and key in js/config.js.', 'error'); return; }

  const body = (activeTab === 'typed' ? $('typed-body') : $('doc-body')).value.trim();
  if (!body) {
    showStatus(activeTab === 'typed' ? 'Write something first.' : 'Pick a document or paste its text first.', 'error');
    return;
  }
  if (body.length > MAX) { showStatus(`Please shorten it to ${MAX.toLocaleString()} characters.`, 'error'); return; }
  if (!$('consent').checked) { showStatus('Please tick the box to confirm your memory will be public.', 'error'); return; }

  if (!discussionOpen) { showStatus('This discussion isn’t open right now.', 'error'); return; }
  if (discussionId && chosenScale === null) {
    showStatus('Move the slider to show how you feel about it.', 'error');
    $('scale-section').scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }
  const button = $('submit');
  button.disabled = true;
  button.textContent = photoBlob ? 'Uploading your photo...' : 'Adding...';
  // Not signed in: an edit key, kept only for this window.
  const editToken = signedInUser ? null : newEditToken();
  try {
    const status = await addMemory({
      editToken,
      format: activeTab,
      title: $('title').value.trim() || titleFrom(body),
      body,
      authorName: $('author').value,
      photoBlob,
      sourceFileName: activeTab === 'document' ? documentFileName : null,
      emotion: discussionId ? null : chosenEmotion,
      discussionId,
      scale: discussionId ? chosenScale : null,
      monumentId: discussionId ? null : monumentId,
    });

    if (status === 'approved') {
      $('done-title').textContent = 'Your memory is on the monument.';
      $('done-text').textContent = 'Thank you for sharing it.';
      $('done-view').textContent = 'See it on the monument';
    } else {
      $('done-title').textContent = 'Thank you. Your memory is waiting for approval.';
      $('done-text').textContent = photoBlob
        ? 'Memories with photos are checked by the team first. It will appear once approved.'
        : 'It will appear after a quick check by the team.';
      $('done-view').textContent = 'See the monument';
    }
    $('done-account').hidden = !signedInUser;
    if (editToken) {
      rememberEditKey(editToken, $('title').value.trim() || titleFrom(body));
      lastToken = editToken;
    }
    $('guest-done').hidden = !editToken;
    if (!discussionId && monumentId) $('done-view').href = `view.html?m=${monumentId}`;
    if (discussionId) {
      $('done-view').href = `view.html?d=${discussionId}`;
      if (status === 'approved') { $('done-title').textContent = 'Your memory is part of the discussion.'; $('done-view').textContent = 'See it at the altar'; }
      else $('done-view').textContent = 'See the discussion';
    }
    if (signedInUser) {
      memoryInPerson().then((r) => {
        if (r?.in_person && r.points > 0) $('done-text').textContent += ` ✨ +${r.points} connection points for adding it in person.`;
        else if (r?.in_person && r.pending) $('done-text').textContent += ' ✨ You’ll get connection points for adding it in person once it’s approved.';
      }).catch(() => {});
    }
    $('form-page').hidden = true;
    $('done-page').hidden = false;
    // Joining a discussion unlocks shrines (in the viewer's add sheet, the viewer shows the pop-up).
    const firstUnlock = discussionId ? await unlockShrines({ celebrate: !EMBED, discussionId }) : false;
    if (EMBED) {
      toViewer('added', { status, unlockedShrines: firstUnlock });
      $('done-view').textContent = discussionId ? 'Back to the relic' : 'Back to the monument';
    }
    window.scrollTo(0, 0);
  } catch (err) {
    showStatus(`Couldn’t add your memory: ${friendlyError(err)}`, 'error');
  } finally {
    button.disabled = false;
    button.textContent = 'Add to the monument';
  }
});

$('add-another').addEventListener('click', () => window.location.reload());

// ---------------------------------------------------------------------------
// Discussions, the slider, and what the team has switched on or off
// ---------------------------------------------------------------------------
function closeForm(message) {
  discussionOpen = false;
  $('closed').textContent = message;
  $('closed').hidden = false;
  $('submit').disabled = true;
}

async function setUpSlider() {
  let levels = [];
  try { levels = await fetchScaleColors(); } catch { /* defaults below */ }
  const slider = $('scale-slider');
  if (levels.length === 8) {
    // A bar of the 8 colours, left (very positive) to right (very negative).
    const stops = levels.map((l, i) => `${l.color} ${(i / 8) * 100}% ${((i + 1) / 8) * 100}%`).join(', ');
    slider.style.setProperty('--scale-gradient', `linear-gradient(90deg, ${stops})`);
  }
  const show = () => {
    const l = levels.find((x) => x.level === chosenScale);
    slider.classList.toggle('unset', chosenScale === null);
    $('scale-clear').hidden = chosenScale === null;
    const out = $('scale-value');
    out.replaceChildren();
    if (chosenScale === null) { out.textContent = 'Not set: drag or tap the bar to choose.'; return; }
    slider.style.setProperty('--scale-thumb', l?.color || '#fff');
    const dot = document.createElement('span');
    dot.className = 'scale-dot';
    dot.style.background = l?.color || '#fff';
    out.append(dot, `${l?.label || ''} (${chosenScale} of 8)`);
  };
  slider.classList.add('unset');
  slider.addEventListener('input', () => { chosenScale = Number(slider.value); show(); });
  slider.addEventListener('pointerdown', () => { if (chosenScale === null) { chosenScale = Number(slider.value); show(); } });
  $('scale-clear').addEventListener('click', () => { chosenScale = null; slider.value = 4; show(); });
  show();
}

/** Several main monuments: show which one (from ?m=), or a menu to pick when the link didn't say. */
async function setUpMonuments() {
  let list = [];
  try { list = (await fetchMonuments()).filter((m) => m.mounted || m.id === monumentId); } catch { return; }
  const current = list.find((m) => m.id === monumentId);
  if (current) {
    $('add-heading').textContent = `Leave a memory at ${current.title}`;
    $('see-link').href = `view.html?m=${current.id}`;
    $('see-link').textContent = `See ${current.title}`;
    return;
  }
  if (list.length < 2) { monumentId = list[0]?.id ?? null; return; }
  const select = $('monument-select');
  select.replaceChildren(...list.map((m) => new Option(m.city ? `${m.title} (${m.city})` : m.title, String(m.id))));
  monumentId = list[0].id;
  select.addEventListener('change', () => { monumentId = Number(select.value); $('see-link').href = `view.html?m=${monumentId}`; });
  $('see-link').href = `view.html?m=${monumentId}`;
  $('monument-field').hidden = false;
}

async function applyMode() {
  if (!isConfigured()) return;
  const settings = await fetchSettings();

  if (discussionId) {
    $('emotion-section').hidden = true;
    $('scale-section').hidden = false;
    $('add-heading').textContent = 'Join the discussion';
    $('add-intro').textContent = 'Share your thoughts, a memory or your reaction to this topic, then slide to show how you feel about it. It floats around the discussion’s relic for everyone who opens it.';
    $('submit').textContent = 'Add to the discussion';
    $('see-link').href = `view.html?d=${discussionId}`;
    $('see-link').textContent = 'See the altar';
    let d = null;
    try { d = await fetchDiscussion(discussionId); } catch { /* shown below */ }
    if (!d) { closeForm('This discussion doesn’t exist or isn’t available.'); return; }
    $('discussion-card').hidden = false;
    $('discussion-title').textContent = d.title;
    $('discussion-topic').textContent = d.topic;
    if (d.status !== 'approved') closeForm('This discussion is waiting for the team to approve it.');
    else discussionOpen = true;
    if (!settings.allow_discussion_memories) closeForm('Adding memories to discussions is paused right now.');
    setUpSlider();
  } else {
    await setUpMonuments();
    if (!settings.allow_main_memories) closeForm('Adding memories to the monument is paused right now.');
  }

  if (!settings.allow_photos) $('photo-section').hidden = true;
  if (!settings.approve_photos) $('photo-approval-note').hidden = true;
  if (!settings.allow_documents) {
    $('format-tabs').hidden = true;
    $('panel-document').hidden = true;
    $('panel-typed').hidden = false;
    activeTab = 'typed';
  }
  if (settings.approve_all_memories) {
    $('add-intro').textContent += ' Every memory is checked by the team before it appears.';
  }
}
applyMode();
