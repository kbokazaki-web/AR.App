// A small sign-in line under the "Memory Space" title on every page:
//   signed out: "Sign in · Create account"
//   signed in:  "Signed in as you@email (Owner) · Your memories · Team page · Sign out"
// Pages add <p class="account-status"></p> (one or more) and load this file.
// The home page's Sign in card (id="signin-card") also switches to the signed-in view.
import { supabase, isConfigured, currentUser, myRole, signOut, fetchSettings } from './backend.js';

const ROLE_NAME = { owner: 'Owner', moderator: 'Moderator' };
const here = location.pathname.split('/').pop() || 'index.html';

function link(href, text) {
  const a = document.createElement('a');
  a.href = href;
  a.textContent = text;
  return a;
}

function signOutLink() {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'link-button';
  b.textContent = 'Sign out';
  b.addEventListener('click', async () => { await signOut(); location.reload(); });
  return b;
}

/** Puts items in a line with " · " between them. */
function fill(line, items) {
  line.replaceChildren();
  items.forEach((item, i) => {
    if (i) line.append(' · ');
    line.append(item);
  });
}

async function render() {
  const user = isConfigured() ? await currentUser() : null;
  const role = user ? await myRole() : null;
  const settings = isConfigured() ? await fetchSettings() : { allow_signups: true };
  // The team can switch off account creation (Site settings): hide every "Create account" link.
  document.querySelectorAll('.signup-link').forEach((a) => { a.hidden = !settings.allow_signups; });
  const next = ['index.html', 'login.html'].includes(here) ? '' : `?next=${encodeURIComponent(here)}`;

  for (const line of document.querySelectorAll('.account-status')) {
    if (!user) {
      const items = [link(`login.html${next}`, 'Sign in')];
      if (settings.allow_signups) items.push(link(`login.html?mode=signup${next ? `&next=${encodeURIComponent(here)}` : ''}`, 'Create account'));
      fill(line, items);
    } else {
      const who = document.createElement('span');
      who.textContent = `Signed in as ${user.email}${role ? ` (${ROLE_NAME[role]})` : ''}`;
      const items = [who];
      if (here !== 'account.html') items.push(link('account.html', 'Your memories'));
      if (role && here !== 'owner.html') items.push(link('owner.html', 'Team page'));
      items.push(signOutLink());
      fill(line, items);
    }
    line.hidden = false;
  }

  // Home page card
  const card = document.getElementById('signin-card');
  if (card) {
    document.getElementById('signin-out').hidden = Boolean(user);
    document.getElementById('signin-in').hidden = !user;
    if (user) {
      document.getElementById('signin-who').textContent = `Signed in as ${user.email}${role ? ` · ${ROLE_NAME[role]}` : ''}`;
      document.getElementById('signin-team').hidden = !role;
    }
  }
}

render();
if (isConfigured()) {
  supabase.auth.onAuthStateChange((event) => {
    if (['SIGNED_IN', 'SIGNED_OUT', 'USER_UPDATED'].includes(event)) setTimeout(render, 0);
  });
  const out = document.getElementById('signin-signout');
  if (out) out.addEventListener('click', async () => { await signOut(); location.reload(); });
}
