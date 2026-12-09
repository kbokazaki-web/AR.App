// The navigation bar at the top of every page: page links, plus "Sign in" or the account menu.
// Pages include <header id="site-nav"></header> and load this file.
import { supabase, isConfigured, currentUser, myRole, signOut } from './backend.js';

const ROLE_NAME = { owner: 'Owner', moderator: 'Moderator' };
const here = location.pathname.split('/').pop() || 'index.html';

function link(href, text) {
  const a = document.createElement('a');
  a.href = href;
  a.textContent = text;
  if (href === here) a.setAttribute('aria-current', 'page');
  return a;
}

/** login.html?next=<this page>, so people come back where they were. */
export function signInHref(next = here) {
  // From the home page, let the sign-in page decide (team page for the team, your memories for visitors).
  return next && !['login.html', 'index.html', ''].includes(next) ? `login.html?next=${encodeURIComponent(next)}` : 'login.html';
}

async function render(nav) {
  const user = isConfigured() ? await currentUser() : null;
  const role = user ? await myRole() : null;

  const bar = document.createElement('nav');
  bar.className = 'site-nav';
  bar.setAttribute('aria-label', 'Main');

  const brand = document.createElement('a');
  brand.className = 'brand';
  brand.href = 'index.html';
  brand.textContent = 'Memory Space';

  const links = document.createElement('div');
  links.className = 'nav-links';
  links.append(link('index.html', 'Home'), link('view.html', 'See the monument'), link('add.html', 'Add a memory'));
  if (user) links.append(link('account.html', 'Your memories'));
  if (role) links.append(link('owner.html', 'Team'));

  let right;
  if (!user) {
    right = document.createElement('a');
    right.className = 'button primary nav-signin';
    right.href = signInHref();
    right.textContent = 'Sign in';
  } else {
    right = document.createElement('details');
    right.className = 'account-menu';
    const summary = document.createElement('summary');
    const avatar = document.createElement('span');
    avatar.className = 'avatar';
    avatar.textContent = (user.email || '?')[0].toUpperCase();
    summary.append(avatar, role ? ROLE_NAME[role] : 'Account');
    const menu = document.createElement('div');
    menu.className = 'menu';
    const who = document.createElement('p');
    who.textContent = `Signed in as ${user.email}`;
    menu.append(who, link('account.html', 'Your memories & password'));
    if (role) menu.append(link('owner.html', 'Team page'));
    const out = document.createElement('button');
    out.type = 'button';
    out.textContent = 'Sign out';
    out.addEventListener('click', async () => { await signOut(); location.href = 'index.html'; });
    menu.append(out);
    right.append(summary, menu);
    // Close the menu when tapping elsewhere.
    document.addEventListener('click', (e) => { if (!right.contains(e.target)) right.open = false; });
  }

  bar.append(brand, right, links);
  nav.replaceChildren(bar);
}

const nav = document.getElementById('site-nav');
if (nav) {
  render(nav);
  // Keep it right after signing in or out (also in another tab).
  if (isConfigured()) supabase.auth.onAuthStateChange((event) => {
    if (['SIGNED_IN', 'SIGNED_OUT', 'USER_UPDATED'].includes(event)) setTimeout(() => render(nav), 0);
  });
}
