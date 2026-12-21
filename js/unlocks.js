// "You've unlocked Shrines!": the first time someone comes across a shrine (on the Discussions
// page or opening one in the viewer), a pop-up celebrates it. Before that, the site only hints
// that "something special might happen". Remembered per browser, so it shows once.
// After it, the home page shows a Shrines card and the home tour includes a Shrines step.

const KEY = 'memoryspace.shrinesUnlocked';

export function shrinesUnlocked() {
  try { return localStorage.getItem(KEY) === '1'; } catch { return false; }
}

function markUnlocked() {
  try { localStorage.setItem(KEY, '1'); } catch {}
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
.unlock-card button { font: inherit; width: 100%; margin-top: 6px; border-radius: 12px; border: 1px solid var(--accent, #ffcf6b);
  background: var(--accent, #ffcf6b); color: #1a1407; font-weight: 700; padding: 11px 16px; cursor: pointer; }
@keyframes unlock-in { from { transform: scale(.9); opacity: 0; } to { transform: none; opacity: 1; } }
@media (prefers-reduced-motion: reduce) { .unlock-card { animation: none; } }`;

/** Show the "You've unlocked Shrines!" pop-up once, the first time someone comes across a shrine. */
export async function celebrateShrines({ signedIn = false } = {}) {
  if (shrinesUnlocked() || document.querySelector('.unlock-pop')) return;
  markUnlocked();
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
}
