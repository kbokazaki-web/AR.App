// "How it works": a guided walkthrough on the real pages. A circle highlights each button or area,
// with a short note next to it. On someone's first visit to the home page a pop-up asks whether
// they'd like the tour (anyone not signed in counts as new; signed-in people aren't asked). It carries on from page to page: home → monument viewer → add a memory →
// discussions. Any "How it works" link or ? button (data-tutorial) starts the tour for that page.
// Words live in TOURS below, so they're easy to change.

const ASKED_KEY = 'memoryspace.tourAsked';   // asked already this visit (per browser tab session)
const CONTINUE_KEY = 'memoryspace.tourContinue';
const page = (location.pathname.split('/').pop() || 'index.html').replace(/\.html$/, '') || 'index';
const isDiscussionView = new URLSearchParams(location.search).has('d');

// The tour's look lives here (not in style.css), so it shows right even if a phone has an old
// copy of the stylesheet cached.
const STYLE = `.tour-layer { position: fixed; inset: 0; z-index: 1000; }
.tour-blocker { position: absolute; inset: 0; }
.tour-spot { position: fixed; pointer-events: none; border-radius: 50%;
  box-shadow: 0 0 0 9999px rgba(5,6,9,.72), 0 0 0 3px var(--accent, #ffcf6b), 0 0 26px 6px rgba(255,207,107,.55);
  transition: left .35s ease, top .35s ease, width .35s ease, height .35s ease, border-radius .35s ease; }
.tour-spot::after { content: ''; position: absolute; inset: -8px; border-radius: inherit; border: 2px solid var(--accent, #ffcf6b);
  animation: tour-ring 1.8s ease-out infinite; }
.tour-tip { position: fixed; background: var(--panel, #191b22); color: var(--text, #f2efe9); border: 1px solid var(--line, #2f323c); border-radius: 16px;
  padding: 14px 16px 12px; box-shadow: 0 16px 40px rgba(0,0,0,.5); transition: top .35s ease, left .35s ease; }
.tour-tip h3 { margin: 2px 0 6px; font-size: 1.1rem; }
.tour-tip .tour-text { margin: 0 0 12px; line-height: 1.45; }
.tour-tip .tag { margin: 0; }
.tour-nav { display: flex; align-items: center; gap: 8px; }
.tour-nav .tour-skip { margin-right: auto; color: var(--muted, #a6a3ab); padding-left: 0; }
.tour-nav button { padding: 8px 16px; }
.tour-nav [hidden] { display: none; }
.tour-welcome { position: fixed; inset: 0; z-index: 1000; background: rgba(5,6,9,.65); backdrop-filter: blur(3px);
  display: flex; align-items: center; justify-content: center; padding: 16px; }
.tour-welcome-card, .tour-tip { color: var(--text, #f2efe9); font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; text-align: left; }
.tour-welcome-card { width: 100%; max-width: 380px; background: var(--panel, #191b22); border: 1px solid var(--line, #2f323c); border-radius: 20px;
  padding: 20px; box-shadow: 0 20px 60px rgba(0,0,0,.5); animation: tour-in .25s ease-out; }
.tour-welcome-card h2 { margin: 2px 0 8px; }
.tour-welcome-card .tour-nav { justify-content: flex-end; margin-top: 14px; }
.tour-welcome-card .tour-nav button { flex: 1; }
@keyframes tour-ring { from { opacity: .9; transform: scale(1); } to { opacity: 0; transform: scale(1.18); } }
@keyframes tour-in { from { opacity: 0; transform: translateY(10px) scale(.98); } }
@media (prefers-reduced-motion: reduce) { .tour-spot, .tour-tip { transition: none; } .tour-spot::after, .tour-welcome-card { animation: none; } }
.tour-welcome-card .tag { margin: 0; font-size: .72rem; letter-spacing: .08em; text-transform: uppercase; color: var(--accent, #ffcf6b); font-weight: 700; }
.tour-welcome-card p { line-height: 1.45; }
.tour-welcome button, .tour-layer button { font: inherit; border-radius: 12px; border: 1px solid var(--line, #2f323c); background: var(--panel-2, #22252e); color: var(--text, #f2efe9); padding: 10px 16px; cursor: pointer; }
.tour-welcome button.primary, .tour-layer button.primary { background: var(--accent, #ffcf6b); color: var(--accent-ink, #231a05); border-color: transparent; font-weight: 700; }
.tour-layer .link-button { background: none; border: 0; text-decoration: underline; }
`;
function addStyle() {
  if (document.getElementById('tour-style')) return;
  const el = document.createElement('style');
  el.id = 'tour-style';
  el.textContent = STYLE;
  document.head.appendChild(el);
}
addStyle();

const $ = (sel) => document.querySelector(sel);
const visible = (el) => Boolean(el) && !el.closest('[hidden]') && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Each step: target (CSS selector, or a function returning a box {x, y, w, h}), title, text,
// shape ('circle' | 'box'), before (run first, e.g. open the preview). Steps whose target isn't
// on screen are skipped. `next`: the page the tour carries on to.
const TOURS = {
  index: {
    label: 'Home',
    steps: [
      { target: 'h1', shape: 'box', title: 'Welcome to Memory Space',
        text: 'A third space to connect with others: a shared place where people leave memories and feelings for each other to find.' },
      { target: 'a[href="view.html"]', title: 'The main monument',
        text: 'This is the main monument, used to remember important events. Tap here to see it through your camera at its spot, or preview it from anywhere.' },
      { target: 'a[href="add.html"]', title: 'Leave a memory',
        text: 'Write a memory (or bring it from a document), add a photo if you like, and pick how it made you feel.' },
      { target: 'a[href="discuss.html"]', title: 'Discussions',
        text: 'Start a discussion about any topic with a relic: a small altar people can open on a table or find at a pinned spot.' },
      { target: '#signin-card', shape: 'box', title: 'Your account (optional)',
        text: 'Create an account if you’d like to edit or delete your memories later. You don’t need one to take part.' },
    ],
    next: { href: 'view.html', label: 'Next: the monument' },
  },

  view: {
    label: 'The monument',
    steps: [
      { target: '#start-heading', shape: 'box', title: 'The main monument',
        text: 'This is the main monument, used to remember important events. Every memory people leave floats around it.' },
      { target: '#start-monuments', shape: 'box', title: 'More than one monument',
        text: 'There can be several. The nearest one is chosen for you; tap another to switch.' },
      { target: '#start-button', title: 'At the monument?',
        text: 'Tap here when you’re at its spot. Your phone’s camera shows the monument standing there.' },
      { target: '#demo-button', title: 'Not there?',
        text: 'Preview it from anywhere. Tap Next and we’ll open the preview.' },
      { before: openPreview, target: () => centreBox(0.62), title: 'Memories are lights',
        text: 'Each coloured light drifting around is someone’s memory, in the colour of its feeling. Tap one to read it and react with ❤️ 🫂 😢 🤯 😓.' },
      { target: () => centreBox(0.45, -0.1), title: 'The glow',
        text: 'When more than 4 memories share their feelings, the monument glows in the colour people feel most, and its floating top piece rises.' },
      { target: '#list-button', title: 'All memories', text: 'See every memory on the monument as a list.' },
      { target: '#hud-add', title: 'Add yours', text: 'Leave your own memory on this monument.' },
      { target: '#share-button', title: 'Share', text: 'Send a link or save a QR code so others can find the monument.' },
      { target: '#fullscreen-button', title: 'Full screen', text: 'Hide everything except the monument.' },
      { target: '#help-button', title: 'Need this again?', text: 'Tap ? any time to replay this tour.' },
    ],
    next: { href: 'add.html', label: 'Next: add a memory' },
  },

  // A discussion's relic in the viewer (view.html?d=…).
  viewRelic: {
    label: 'A relic',
    steps: [
      { target: '#start-discussion', shape: 'box', title: 'A relic',
        text: 'Each discussion is a small relic with a topic. Tap the relic to read its topic.' },
      { target: '#nearby-button', title: 'Put it on a table',
        text: 'Open the relic on a table or the floor in front of you, anywhere.' },
      { target: '#start-button', title: 'At its spot', text: 'If it’s pinned to a place, see it standing there.' },
      { target: '#demo-button', title: 'Preview', text: 'Or look at it from anywhere.' },
      { target: '#start-share', title: 'Bring others in', text: 'Share the relic’s link or QR code so people can join the discussion.' },
    ],
  },

  add: {
    label: 'Adding a memory',
    steps: [
      { target: '#add-heading', shape: 'box', title: 'Leave a memory',
        text: 'Your memory joins the monument as a glowing light.' },
      { target: '#monument-field', shape: 'box', title: 'Which monument', text: 'Pick where your memory goes.' },
      { target: '#format-tabs', shape: 'box', title: 'Write or bring a document',
        text: 'Type it here, or bring the text in from a document.' },
      { target: '#emotion-section', shape: 'box', title: 'How it made you feel',
        text: 'Your feeling sets the colour of your memory’s light, and of the monument’s glow.' },
      { target: '#scale-section', shape: 'box', title: 'How you feel about it',
        text: 'In a discussion, slide from very positive to very negative. The relic glows in the colour most people pick.' },
      { target: '#photo-section', shape: 'box', title: 'A photo (optional)', text: 'Photos are checked by the team before they show.' },
      { target: '#author', title: 'Your name (optional)', text: 'Any name you like, or leave it blank to stay anonymous.' },
      { target: '#submit', title: 'Send it', text: 'Tick the box to agree it can be shown, then send. Be kind: hurtful posts are removed.' },
    ],
    next: { href: 'discuss.html', label: 'Next: discussions' },
  },

  discuss: {
    label: 'Discussions',
    steps: [
      { target: '#start-open', title: 'Create a discussion with a relic',
        text: 'Start a discussion about any topic. It becomes a small relic people can open on a table or find at a spot you pin.' },
      { target: '#discussion-list', shape: 'box', title: 'Open discussions',
        text: 'Open a relic to see its topic and the memories around it, add your own, or share it with its QR code.' },
      { target: '.brand [data-tutorial]', title: 'That’s it!',
        text: 'Tap “How it works” on any page to see its tour again. Welcome to Memory Space.' },
    ],
  },
};

function centreBox(size = 0.6, dy = 0) {
  const s = Math.min(innerWidth, innerHeight) * size;
  return { x: innerWidth / 2 - s / 2, y: innerHeight / 2 - s / 2 + innerHeight * dy, w: s, h: s };
}

async function openPreview() {
  const demo = $('#demo-button');
  if (visible(demo)) { demo.click(); await wait(1200); }
}

// ---------------------------------------------------------------------------
// Drawing: a dark layer with a lit circle around the target, and a note bubble beside it.
// ---------------------------------------------------------------------------
let ui = null;
let run = null;   // { tour, index, steps, chain }

function buildUi() {
  ui = document.createElement('div');
  ui.className = 'tour-layer';
  ui.innerHTML = `
    <div class="tour-blocker"></div>
    <div class="tour-spot"></div>
    <div class="tour-tip" role="dialog" aria-live="polite">
      <p class="tag tour-count"></p>
      <h3 class="tour-title"></h3>
      <p class="tour-text"></p>
      <div class="tour-nav">
        <button type="button" class="link-button tour-skip">Skip tour</button>
        <button type="button" class="tour-back">Back</button>
        <button type="button" class="primary tour-next">Next</button>
      </div>
    </div>`;
  document.body.appendChild(ui);
  ui.querySelector('.tour-skip').addEventListener('click', () => endTour());
  ui.querySelector('.tour-back').addEventListener('click', () => go(run.index - 1, -1));
  ui.querySelector('.tour-next').addEventListener('click', () => go(run.index + 1, 1));
  addEventListener('resize', place);
  addEventListener('scroll', place, { passive: true });
  document.addEventListener('keydown', onKey);
}

function onKey(e) {
  if (!run) return;
  if (e.key === 'Escape') endTour();
  if (e.key === 'ArrowRight') ui.querySelector('.tour-next').click();
  if (e.key === 'ArrowLeft' && run.index > 0) ui.querySelector('.tour-back').click();
}

function targetBox(step) {
  if (typeof step.target === 'function') return step.target();
  const el = $(step.target);
  if (!visible(el)) return null;
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, w: r.width, h: r.height };
}

function place() {
  if (!run || !ui) return;
  const step = run.steps[run.index];
  const box = targetBox(step);
  if (!box) return;
  const spot = ui.querySelector('.tour-spot');
  const tip = ui.querySelector('.tour-tip');
  const pad = 10;
  let { x, y, w, h } = box;
  if (step.shape === 'box') {
    x -= pad; y -= pad; w += pad * 2; h += pad * 2;
    spot.style.borderRadius = '18px';
  } else if (w > h * 1.5) {
    // Wide buttons: a pill-shaped ring around them.
    x -= pad; y -= pad; w += pad * 2; h += pad * 2;
    spot.style.borderRadius = '999px';
  } else {
    // A circle around the target.
    const d = Math.max(Math.hypot(w, h) + pad, 56);
    x += w / 2 - d / 2; y += h / 2 - d / 2; w = d; h = d;
    spot.style.borderRadius = '50%';
  }
  Object.assign(spot.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` });

  // The note: below the circle if there's room, otherwise above; kept on screen.
  const tw = Math.min(340, innerWidth - 24);
  tip.style.width = `${tw}px`;
  const th = tip.offsetHeight;
  const below = y + h + 14;
  const above = y - th - 14;
  // No room beside it (a big area in the middle): at the bottom of the screen.
  const top = below + th < innerHeight - 8 ? below : (above > 8 ? above : Math.max(8, innerHeight - th - 16));
  const left = Math.min(Math.max(12, x + w / 2 - tw / 2), innerWidth - tw - 12);
  tip.style.top = `${top}px`;
  tip.style.left = `${left}px`;
}

async function go(index, dir = 1) {
  if (!run || index < 0) return;
  // The end of this page's tour: carry on to the next page, or finish.
  if (index >= run.steps.length) {
    const next = TOURS[run.tour].next;
    if (next && run.chain) {
      try { sessionStorage.setItem(CONTINUE_KEY, next.href.replace(/\.html.*$/, '')); } catch {}
      location.href = next.href;
    } else endTour();
    return;
  }
  const step = run.steps[index];
  if (step.before && dir > 0) await step.before();
  // Skip steps whose target isn't on this screen (e.g. the slider outside a discussion).
  if (typeof step.target === 'string') {
    const el = $(step.target);
    if (!visible(el)) { go(index + dir, dir); return; }
    const r = el.getBoundingClientRect();
    if (r.top < 70 || r.bottom > innerHeight - 220) {
      el.scrollIntoView({ block: 'center', behavior: 'auto' });
      await wait(60);
    }
  }
  run.index = index;
  const last = index === run.steps.length - 1;
  const next = TOURS[run.tour].next;
  ui.querySelector('.tour-count').textContent = `Tour · ${TOURS[run.tour].label}`;
  ui.querySelector('.tour-title').textContent = step.title;
  ui.querySelector('.tour-text').textContent = step.text;
  ui.querySelector('.tour-back').hidden = index === 0;
  ui.querySelector('.tour-next').textContent = last ? (next && run.chain ? `${next.label} →` : 'Done') : 'Next';
  ui.querySelector('.tour-skip').hidden = last && !(next && run.chain);
  ui.querySelector('.tour-skip').textContent = last ? 'End tour' : 'Skip tour';
  place();
  requestAnimationFrame(place);
  ui.querySelector('.tour-next').focus({ preventScroll: true });
}

/** Starts the walkthrough for this page. chain: carry on to the next pages afterwards. */
export function startTour({ chain = true } = {}) {
  closeWelcome();
  const tour = page === 'view' && isDiscussionView ? 'viewRelic' : (TOURS[page] ? page : null);
  if (!tour) { location.href = 'index.html'; return; }
  if (!ui) buildUi();
  run = { tour, index: 0, steps: TOURS[tour].steps, chain };
  try { sessionStorage.setItem(ASKED_KEY, '1'); sessionStorage.removeItem(CONTINUE_KEY); } catch {}
  go(0, 1);
}

export function endTour() {
  run = null;
  try { sessionStorage.removeItem(CONTINUE_KEY); } catch {}
  ui?.remove();
  ui = null;
  removeEventListener('resize', place);
  removeEventListener('scroll', place);
  document.removeEventListener('keydown', onKey);
}

// ---------------------------------------------------------------------------
// First visit: a pop-up asking whether they'd like the tour.
// ---------------------------------------------------------------------------
let welcome = null;
function closeWelcome() { welcome?.remove(); welcome = null; }

export function askToTour() {
  closeWelcome();
  welcome = document.createElement('div');
  welcome.className = 'tour-welcome';
  welcome.innerHTML = `
    <div class="tour-welcome-card" role="dialog" aria-modal="true" aria-labelledby="tour-welcome-title">
      <p class="tag">Welcome</p>
      <h2 id="tour-welcome-title">New to Memory Space?</h2>
      <p>A third space to connect with others. Want a quick walkthrough of how it works?</p>
      <div class="tour-nav">
        <button type="button" class="tour-no">Not now</button>
        <button type="button" class="primary tour-yes">Show me around</button>
      </div>
      <p class="small muted" style="margin:10px 0 0">You can start it later from “How it works”.</p>
    </div>`;
  document.body.appendChild(welcome);
  const done = () => { try { sessionStorage.setItem(ASKED_KEY, '1'); } catch {} };
  welcome.querySelector('.tour-yes').addEventListener('click', () => { done(); startTour(); });
  welcome.querySelector('.tour-no').addEventListener('click', () => { done(); closeWelcome(); });
  welcome.querySelector('.tour-yes').focus({ preventScroll: true });
}

/** Not signed in = a new visitor. (If the sign-in can't be checked, assume new.) */
async function isNewVisitor() {
  try {
    const { currentUser, isConfigured } = await import('./backend.js');
    if (!isConfigured()) return true;
    return !(await currentUser());
  } catch { return true; }
}

function askedThisVisit() {
  try { return sessionStorage.getItem(ASKED_KEY) === '1'; } catch { return false; }
}

// Any element with data-tutorial starts this page's tour.
document.addEventListener('click', (e) => {
  const trigger = e.target.closest?.('[data-tutorial]');
  if (!trigger || trigger.closest('.tour-layer')) return;
  e.preventDefault();
  startTour();
});

// Carrying on from the previous page, or a first visit to the home page.
// (The flag names the page the tour continues on, and is cleared once read.)
let continuing = false;
try {
  continuing = sessionStorage.getItem(CONTINUE_KEY) === page;
  sessionStorage.removeItem(CONTINUE_KEY);
} catch {}
if (continuing) {
  setTimeout(() => startTour(), page === 'view' ? 1200 : 500);
} else if (document.body?.hasAttribute('data-tutorial-auto') && !askedThisVisit()) {
  // Ask anyone who isn't signed in (once per visit, so coming back to the home page doesn't ask again).
  isNewVisitor().then((isNew) => { if (isNew && !askedThisVisit() && !run) setTimeout(askToTour, 400); });
}
