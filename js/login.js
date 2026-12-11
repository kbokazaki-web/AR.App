// One sign-in page for visitors and the team: sign in, create an account, reset a password.
import {
  supabase, isConfigured, friendlyError, currentUser, myRole, signIn, signUp, signOut, changePassword, requestPasswordReset,
  fetchSettings,
} from './backend.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const SAFE_NEXT = ['add.html', 'view.html', 'owner.html', 'account.html', 'index.html'];
const next = SAFE_NEXT.includes(params.get('next')) ? params.get('next') : null;
const link = window.__authLink || {};
let mode = params.get('mode') === 'signup' ? 'signup' : 'signin';

function show(section) {
  ['already', 'form', 'reset', 'newpass'].forEach((id) => { $(id).hidden = id !== section; });
}

function status(id, text, kind = '') {
  const s = $(id);
  s.textContent = text;
  s.className = `status ${kind}`;
  s.hidden = !text;
}

/** Where to go after signing in: the page they came from, else the team page for the team, else their memories. */
async function destination() {
  if (next) return next;
  return (await myRole()) ? 'owner.html' : 'account.html';
}

// ---------------------------------------------------------------------------
// Sign in / create account
// ---------------------------------------------------------------------------
function setMode(m) {
  mode = m;
  document.querySelectorAll('[data-mode]').forEach((t) => t.setAttribute('aria-selected', String(t.dataset.mode === m)));
  $('confirm-wrap').hidden = m !== 'signup';
  $('password').autocomplete = m === 'signup' ? 'new-password' : 'current-password';
  $('form-title').textContent = m === 'signup' ? 'Create an account' : 'Sign in';
  $('submit').textContent = m === 'signup' ? 'Create account' : 'Sign in';
  $('forgot').parentElement.hidden = m === 'signup';
  status('status', '');
}
document.querySelectorAll('[data-mode]').forEach((tab) => tab.addEventListener('click', () => setMode(tab.dataset.mode)));

async function submit() {
  status('status', '');
  if (!isConfigured()) { status('status', 'Setup needed: add your Supabase URL and key in js/config.js.', 'error'); return; }
  const email = $('email').value.trim();
  const password = $('password').value;
  if (!email || !password) { status('status', 'Enter your email and password.', 'error'); return; }

  const button = $('submit');
  button.disabled = true;
  try {
    if (mode === 'signup') {
      if (password.length < 8) { status('status', 'Use at least 8 characters for your password.', 'error'); return; }
      if (password !== $('password2').value) { status('status', 'The two passwords don’t match.', 'error'); return; }
      const data = await signUp(email, password);
      if (!data.session) { status('status', 'Almost there: check your email to confirm your account, then sign in here.', 'ok'); return; }
    } else {
      await signIn(email, password);
    }
    location.href = await destination();
  } catch (err) {
    status('status', friendlyError(err), 'error');
  } finally {
    button.disabled = false;
  }
}
$('submit').addEventListener('click', submit);
[$('email'), $('password'), $('password2')].forEach((input) => input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); }));

// ---------------------------------------------------------------------------
// Forgot password
// ---------------------------------------------------------------------------
$('forgot').addEventListener('click', () => {
  $('reset-email').value = $('email').value;
  status('reset-status', '');
  show('reset');
});
$('reset-back').addEventListener('click', () => show('form'));
$('reset-send').addEventListener('click', async () => {
  const email = $('reset-email').value.trim();
  if (!email) { status('reset-status', 'Enter your email.', 'error'); return; }
  const button = $('reset-send');
  button.disabled = true;
  try {
    await requestPasswordReset(email, new URL('login.html', location.href).href);
    status('reset-status', 'If there’s an account with that email, a reset link is on its way. Open it on this device and click it once.', 'ok');
  } catch (err) {
    status('reset-status', friendlyError(err), 'error');
  } finally {
    button.disabled = false;
  }
});

// ---------------------------------------------------------------------------
// New password (arrived from a reset link)
// ---------------------------------------------------------------------------
$('newpass-save').addEventListener('click', async () => {
  const a = $('np1').value;
  const b = $('np2').value;
  if (a.length < 8) { status('newpass-status', 'Use at least 8 characters.', 'error'); return; }
  if (a !== b) { status('newpass-status', 'The two passwords don’t match.', 'error'); return; }
  try {
    await changePassword(a);
    status('newpass-status', 'Password saved. Taking you on...', 'ok');
    setTimeout(async () => { location.href = await destination(); }, 900);
  } catch (err) {
    status('newpass-status', friendlyError(err), 'error');
  }
});

// ---------------------------------------------------------------------------
// Already signed in
// ---------------------------------------------------------------------------
$('already-signout').addEventListener('click', async () => { await signOut(); location.replace('login.html'); });

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
async function boot() {
  // The team can switch off account creation (Site settings).
  if (isConfigured() && !(await fetchSettings()).allow_signups) {
    mode = 'signin';
    document.querySelector('[data-mode="signup"]').hidden = true;
    document.querySelector('.tabs').style.gridTemplateColumns = '1fr';
  }
  setMode(mode);

  // An email link that didn't work (expired or already used).
  if (link.error || link.error_description) {
    show('form');
    status('status', /expired|invalid/i.test(link.error_description || '')
      ? 'That email link has expired or was already used. Each link works once. Use “Forgot your password?” to get a new one.'
      : (link.error_description || 'That email link didn’t work.').replace(/\+/g, ' '), 'error');
    return;
  }

  // Wait until the library has read any sign-in link in the address bar.
  if (isConfigured()) await supabase.auth.getSession();
  const user = isConfigured() ? await currentUser() : null;

  if (user && link.type === 'recovery') {
    $('newpass-who').textContent = `For ${user.email}`;
    show('newpass');
    return;
  }
  if (user && link.type) {           // magic link or email confirmation: just go on
    location.replace(await destination());
    return;
  }
  if (user) {
    const role = await myRole();
    $('already-who').textContent = `As ${user.email}${role ? ` (${role === 'owner' ? 'owner' : 'moderator'})` : ''}.`;
    $('already-team').hidden = !role;
    $('already-continue').href = await destination();
    show('already');
    return;
  }
  show('form');
}

boot();
