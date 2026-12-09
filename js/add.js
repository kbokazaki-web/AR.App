// "Add a memory" page: the QR code points here.
import { addMemory, preparePhoto, isConfigured, friendlyError, currentUser, fetchEmotions } from './backend.js';
import { CONFIG } from './config.js';

const $ = (id) => document.getElementById(id);
const MAX = CONFIG.limits.maxBodyChars;
let activeTab = 'typed';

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
    const a = document.createElement('a'); a.href = 'account.html?next=add.html'; a.textContent = 'Sign in or create an account';
    line.append(a, ' first. It’s optional.');
  }
  line.hidden = false;
}
showAccountLine();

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

  const button = $('submit');
  button.disabled = true;
  button.textContent = photoBlob ? 'Uploading your photo...' : 'Adding...';
  try {
    const status = await addMemory({
      format: activeTab,
      title: $('title').value.trim() || titleFrom(body),
      body,
      authorName: $('author').value,
      photoBlob,
      sourceFileName: activeTab === 'document' ? documentFileName : null,
      emotion: chosenEmotion,
    });

    if (status === 'approved') {
      $('done-title').textContent = 'Your memory is on the monument.';
      $('done-text').textContent = 'Thank you for sharing it.';
      $('done-view').textContent = 'See it on the monument';
    } else {
      $('done-title').textContent = 'Thank you. Your memory is waiting for approval.';
      $('done-text').textContent = photoBlob
        ? 'Memories with photos are checked by the owner first. It will appear on the monument once approved.'
        : 'It will appear on the monument after a quick check by the owner.';
      $('done-view').textContent = 'See the monument';
    }
    $('done-account').hidden = !signedInUser;
    $('form-page').hidden = true;
    $('done-page').hidden = false;
    window.scrollTo(0, 0);
  } catch (err) {
    showStatus(`Couldn’t add your memory: ${friendlyError(err)}`, 'error');
  } finally {
    button.disabled = false;
    button.textContent = 'Add to the monument';
  }
});

$('add-another').addEventListener('click', () => window.location.reload());
