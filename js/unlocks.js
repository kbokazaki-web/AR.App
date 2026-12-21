// Shrines are hidden until someone has joined a discussion (added a memory to one). Until then a
// shrine shows as a locked teaser and its spot stays hidden. Unlocking is remembered on the device,
// and for signed-in people on their account too (so it follows them to other devices). When it
// happens, a pop-up celebrates: "Congratulations, you've unlocked Shrines!"
import {
  isConfigured, currentUser, shrinesUnlockedForMe, unlockShrinesForMe, fetchSettings, fetchDiscussions, fetchDiscussionCounts,
} from './backend.js';

const KEY = 'memoryspace.joinedDiscussion';
const SEEN_KEY = 'memoryspace.shrinePopupSeen';   // shown the "you've unlocked Shrines" pop-up on this device

function popupSeen() {
  try { return localStorage.getItem(SEEN_KEY) === '1'; } catch { return false; }
}

/** This device has unlocked shrines (quick, no network). */
export function shrinesUnlocked() {
  try { return localStorage.getItem(KEY) === '1'; } catch { return false; }
}

function markUnlocked() {
  try { localStorage.setItem(KEY, '1'); } catch {}
}

/**
 * Can this person see shrines? This device, or (signed in) their account. Also carries a device's
 * unlock over to the account, and an account's unlock onto this device.
 */
export async function shrineAccess({ celebrate = false } = {}) {
  const here = shrinesUnlocked();
  let user = null;
  let ok = here;
  if (isConfigured()) {
    try { user = await currentUser(); } catch {}
    if (user && here) unlockShrinesForMe().catch(() => {});
    if (user && !here) {
      ok = await shrinesUnlockedForMe().catch(() => false);
      if (ok) markUnlocked();
    }
  }
  // Unlocked, but this device hasn't shown the pop-up yet (unlocked elsewhere, or before it existed).
  if (ok && celebrate && !popupSeen()) celebrateShrines({ signedIn: Boolean(user) });
  return ok;
}

/** Someone just added a memory to a discussion: unlock shrines (with the pop-up the first time). */
export async function unlockShrines({ celebrate = true, discussionId = null } = {}) {
  markUnlocked();
  let user = null;
  try { user = isConfigured() ? await currentUser() : null; } catch {}
  if (user) unlockShrinesForMe().catch(() => {});
  if (celebrate && !popupSeen()) celebrateShrines({ signedIn: Boolean(user), discussionId });
  return !popupSeen();   // true: the viewer (add sheet) should show the pop-up
}

const STYLE = `.unlock-pop { position: fixed; inset: 0; z-index: 1001; background: rgba(5,6,9,.65); backdrop-filter: blur(3px);
  display: flex; align-items: center; justify-content: center; padding: 20px; }
.unlock-card { width: 100%; max-width: 380px; background: var(--panel, #191b22); color: var(--text, #f2efe9);
  border: 1px solid var(--accent, #ffcf6b); border-radius: 20px; padding: 22px 20px 18px; text-align: center;
  box-shadow: 0 0 40px rgba(255,207,107,.35), 0 20px 50px rgba(0,0,0,.55); animation: unlock-in .45s ease-out;
  font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; }
.unlock-card .unlock-icon { font-size: 2.4rem; line-height: 1; margin: 0 0 6px; }
.unlock-card .tag { margin: 0; font-size: .72rem; letter-spacing: .08em; text-transform: uppercase; color: var(--accent, #ffcf6b); font-weight: 700; }
.unlock-card h2 { margin: 4px 0 10px; }
.unlock-card p { line-height: 1.45; margin: 0 0 10px; }
.unlock-card .unlock-progress { margin: 4px 0 12px; padding: 10px 12px; border-radius: 12px; background: rgba(255,207,107,.12); font-weight: 600; }
.unlock-card .unlock-progress[hidden] { display: none; }
.unlock-card button { font: inherit; width: 100%; margin-top: 6px; border-radius: 12px; border: 1px solid var(--accent, #ffcf6b);
  background: var(--accent, #ffcf6b); color: #1a1407; font-weight: 700; padding: 11px 16px; cursor: pointer; }
@keyframes unlock-in { from { transform: scale(.9); opacity: 0; } to { transform: none; opacity: 1; } }
@media (prefers-reduced-motion: reduce) { .unlock-card { animation: none; } }`;

/** The "You've unlocked Shrines!" pop-up. */
/**
 * How far from a shrine: the discussion they just joined (if given), else the open discussion
 * closest to becoming one. "“Our garden” needs 4 more memories to become a shrine."
 */
async function shrineProgress(discussionId) {
  if (!isConfigured()) return '';
  try {
    const [settings, discussions, counts] = await Promise.all([fetchSettings(), fetchDiscussions(), fetchDiscussionCounts()]);
    const need = settings.pin_after_memories ?? 10;
    const more = (d) => Math.max(0, need - (counts[d.id] || 0));
    const words = (n) => `${n} more ${n === 1 ? 'memory' : 'memories'}`;
    const shrines = discussions.filter((d) => more(d) === 0).length;
    const already = shrines ? ` ${shrines === 1 ? 'One discussion is' : `${shrines} discussions are`} already a shrine.` : '';
    const mine = discussionId && discussions.find((d) => d.id === Number(discussionId));
    if (mine) {
      return more(mine)
        ? `“${mine.title}” needs ${words(more(mine))} to become a shrine.${already}`
        : `“${mine.title}” is a shrine!${shrines > 1 ? ` (${shrines} shrines so far.)` : ''}`;
    }
    const growing = discussions.filter((d) => more(d) > 0).sort((a, b) => more(a) - more(b));
    if (growing.length) {
      return `${shrines ? '' : 'No shrines yet. '}The closest, “${growing[0].title}”, needs ${words(more(growing[0]))} to become one.${already}`;
    }
    return shrines ? already.trim() : `A discussion becomes a shrine once it has ${need} memories. Start one!`;
  } catch { return ''; }
}

export async function celebrateShrines({ signedIn = false, discussionId = null } = {}) {
  if (document.querySelector('.unlock-pop')) return;
  try { localStorage.setItem(SEEN_KEY, '1'); } catch {}
  // Don't cover the tour or its welcome question: wait for them to finish.
  for (let i = 0; i < 600 && document.querySelector('.tour-layer, .tour-welcome'); i++) {
    await new Promise((r) => setTimeout(r, 500));
  }
  if (!document.getElementById('unlock-style')) {
    const s = document.createElement('style');
    s.id = 'unlock-style';
    s.textContent = STYLE;
    document.head.appendChild(s);
  }
  const pop = document.createElement('div');
  pop.className = 'unlock-pop';
  pop.innerHTML = `
    <div class="unlock-card" role="dialog" aria-modal="true" aria-labelledby="unlock-title">
      <p class="unlock-icon">✨</p>
      <p class="tag">Unlocked</p>
      <h2 id="unlock-title">Congratulations, you’ve unlocked Shrines!</h2>
      <p>They’re just like a monument, but made from beloved discussions.</p>
      <p class="unlock-progress" hidden></p>
      <p>The creator, if logged in, can place the shrine wherever they like. Visit one in person for a special prize
        (connection points${signedIn ? '' : ' when you’re signed in'}), or view it from the comfort of your own home.</p>
      <button type="button">Amazing!</button>
    </div>`;
  const close = () => pop.remove();
  pop.querySelector('button').addEventListener('click', close);
  pop.addEventListener('click', (e) => { if (e.target === pop) close(); });
  document.addEventListener('keydown', function esc(e) {
    if (e.key === 'Escape') { close(); document.removeEventListener('keydown', esc); }
  });
  document.body.appendChild(pop);
  pop.querySelector('button').focus();
  const line = await shrineProgress(discussionId);
  const progress = pop.querySelector('.unlock-progress');
  progress.textContent = line;
  progress.hidden = !line;
}
