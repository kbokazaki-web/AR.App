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
.tour-tip .tour-list { margin: 0 0 12px; padding-left: 18px; line-height: 1.4; font-size: .9rem; max-height: 46vh; overflow: auto; }
.tour-tip .tour-list li { margin: 4px 0; }
.tour-tip .tour-list[hidden], .tour-tip .tour-text[hidden] { display: none; }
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
const ANDROID = /Android/.test(navigator.userAgent);
// While placing a relic, the viewer marks how: 'xr' (AR with surface finding, Android Chrome) or 'camera'.
const placingHow = () => document.body.dataset.placing || (ANDROID ? 'xr' : 'camera');

const PLACING_TIPS = [
  'Use good light, and a surface with some texture (wood, a tablecloth, a rug). Plain white or shiny tables are hard for a phone to see.',
  'Stand about an arm’s length back, around 1 m (3 ft), with the surface in view.',
  'Move your phone slowly and give it a few seconds to find the surface.',
  'Too big or small for the table? Use Size, or pinch with two fingers.',
  'Once it’s set down it stays put, like a real object: walk around it to see every side and the memories behind it. Turning your phone won’t spin it.',
  'Tap the relic to read the topic, and tap a light to read a memory.',
];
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
        text: 'Welcome to Memory Space! This is a place for people to connect in a more intimate way, both online and in person.' },
      { target: '#monuments-card', shape: 'box', title: 'Monuments',
        text: 'These are monuments placed at real spots. Go there in person and experience it with others in AR on your phone. Can’t be there? Look at them from home on your device, in the web browser. (You can collect connection points when you visit in person.)' },
      { target: 'a[href="add.html"]', title: 'Add a memory',
        text: 'Been moved, or inspired to speak about a moment related to the monument? Add a memory to it. It can be text, a thought or a photo!' },
      { target: '#altars-card', shape: 'box', title: 'Altars',
        text: 'Have something you’re dying to talk about? Start a discussion! It becomes a small altar people can open on a table near them. (Tip: if enough memories are added to a discussion, something special might happen. 👀)' },
      { target: '#signin-card', shape: 'box', title: 'Your account (optional)',
        text: 'Create an account if you’d like to edit or delete your memories later. You don’t need one to take part.' },
    ],
    next: { href: 'monuments.html', label: 'Next: the monuments' },
  },
  monuments: {
    label: 'Monuments',
    steps: [
      { target: 'h1', shape: 'box', title: 'Pick a monument',
        text: 'Every monument is listed here, each at its own real spot. Pick the one you want to see.' },
      { target: '.monument-place', title: 'Where it is',
        text: 'You can always see which city a monument is in. Once you’re in that city, its address shows too.' },
      { target: '#use-location', title: 'Nearest first',
        text: 'Allow your location to see how far away each one is, nearest first. Your location isn’t stored.' },
      { target: '.monument-card .button.primary', title: 'See it',
        text: 'Open the monument: through your camera at its spot, or as a preview from anywhere.' },
    ],
    next: { href: 'view.html', label: 'Next: the monument' },
  },

  view: {
    label: 'The monument',
    steps: [
      { target: '#start-heading', shape: 'box', title: 'The main monument',
        text: 'This is the main monument, used to remember important events. Every memory people leave floats around it.' },
      { target: '#start-place', title: 'Where it is',
        text: 'The city it’s in. Once you’re in that city, you’ll see its address and the way there.' },
      { target: '#start-monuments', shape: 'box', title: 'More than one monument',
        text: 'There can be several. The nearest one is chosen for you; tap here to pick another.' },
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
      { target: '#nearby-button', title: 'How placing works',
        text: () => (ANDROID
          ? 'Tap “Place it near me” and allow the camera. Move your phone slowly over a table or the floor: when a ring appears on the surface, tap the screen to set the relic down there.'
          : 'Tap “Place it near me” and allow the camera and motion. Aim at the table or the floor in front of you, then tap “Place here”: the relic appears about 1 m (3 ft) in front of you.') },
      { target: '#nearby-button', title: 'Tips for placing', list: PLACING_TIPS },
      { target: '#start-button', title: 'At its spot', text: 'If it’s pinned to a place, see it standing there.' },
      { target: '#demo-button', title: 'Preview', text: 'Or look at it from anywhere.' },
      { target: '#start-share', title: 'Bring others in', text: 'Share the relic’s link or QR code so people can join the discussion.' },
    ],
  },

  // While placing a relic near you (opens by itself the first time, and from the ? button).
  placing: {
    label: 'Placing the relic',
    steps: [
      { target: '#banner', shape: 'box', title: 'Follow the steps here',
        text: 'This bar tells you what to do next, and changes as you go.' },
      { target: () => centreBox(0.55, 0.05), title: 'Find a surface',
        text: () => (placingHow() === 'xr'
          ? 'Point your phone at a table or the floor and move it slowly. When a ring appears flat on the surface, tap the screen to set the relic down there.'
          : 'Aim at the spot on a table or the floor in front of you, about 1 m (3 ft) away, and hold steady.') },
      { target: '#xr-replace', title: () => (placingHow() === 'xr' ? 'Move it' : 'Place here'),
        text: () => (placingHow() === 'xr'
          ? 'Not quite right? Tap Move it, then tap a new spot on the ring.'
          : 'Tap Place here to set it down. Tap it again (it says Move it) to put it somewhere else.') },
      { target: '#altar-size', shape: 'box', title: 'Make it fit',
        text: 'Drag to make the relic bigger or smaller for your table or space, or pinch with two fingers. Reset brings back the normal size.' },
      { target: () => centreBox(0.5, 0.05), title: 'Walk around it',
        text: 'Once it’s placed, the altar stays where you set it, like a real object on the table or floor. To see its other sides, and the memories floating behind it, walk around it with your phone. Turning or tilting the phone on its own won’t spin it. (The Preview is different: there you drag to look around.)' },
      { target: () => centreBox(0.5, 0.02), title: 'Tips', list: PLACING_TIPS },
      { target: '#xr-exit', title: 'Done?', text: 'Tap here to leave the camera view.' },
      { target: '#help-button', title: 'Need this again?', text: 'Tap ? any time to see these tips again.' },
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
      { target: '#start-open', title: 'Altars',
        text: 'Have something you’re dying to talk about? Start a discussion! It becomes a small altar people can open on a table near them. (Tip: if enough memories are added to a discussion, something special might happen. 👀)' },
      // Only when there's an unlocked shrine in the list.
      { target: '.discussion-item.is-shrine', shape: 'box', title: 'This is a shrine ✨',
        text: 'A beloved discussion that became a shrine: just like a monument. Whoever started it, if logged in, can place it wherever they like. Visit it in person for a special prize, or view it from home.' },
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
      <ul class="tour-list" hidden></ul>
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
  const val = (v) => (typeof v === 'function' ? v() : v);
  ui.querySelector('.tour-title').textContent = val(step.title);
  ui.querySelector('.tour-text').textContent = val(step.text) || '';
  ui.querySelector('.tour-text').hidden = !step.text;
  const list = ui.querySelector('.tour-list');
  list.replaceChildren(...(val(step.list) || []).map((t) => Object.assign(document.createElement('li'), { textContent: t })));
  list.hidden = !step.list;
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
  const placing = page === 'view' && isDiscussionView && document.body.dataset.placing;
  const tour = placing ? 'placing' : page === 'view' && isDiscussionView ? 'viewRelic' : (TOURS[page] ? page : null);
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
      <p>Welcome to Memory Space! This is a place for people to connect in a more intimate way, both online and in person. Want a quick walkthrough of how it works?</p>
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

// The first time someone places a relic on this device, walk them through it.
const PLACING_SEEN = 'memoryspace.placingTipsSeen';
window.addEventListener('placementstart', () => {
  let seenBefore = false;
  try { seenBefore = localStorage.getItem(PLACING_SEEN) === '1'; localStorage.setItem(PLACING_SEEN, '1'); } catch {}
  if (!seenBefore && !run) setTimeout(() => startTour({ chain: false }), 900);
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
