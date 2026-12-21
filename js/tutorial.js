// "How it works": a short step-by-step tour for new visitors. Opens by itself on the first visit
// to the home page, and from any "How it works" button (data-tutorial) on the site.
// Words live in STEPS below, so they're easy to change.

const SEEN_KEY = 'memoryspace.tutorialSeen';

const STEPS = [
  {
    kicker: 'Welcome',
    title: 'This is Memory Space',
    text: 'A third space to connect with others: not home, not work, but a shared place where people leave memories and feelings for each other to find.',
    art: 'welcome',
  },
  {
    kicker: 'The main monument',
    title: 'Remember important events together',
    text: 'The main monument stands at a real place. Go there and look through your phone’s camera to see it. It holds the memories people leave about the moments that matter.',
    tip: 'Tap “See the monument”. Not there? Use the preview to look at it from anywhere.',
    art: 'monument',
  },
  {
    kicker: 'Leave a memory',
    title: 'Add your story',
    text: 'Write a memory (or bring it from a document), add a photo if you like, and pick how it makes you feel. It joins the monument as a glowing light that drifts around it like a firefly, in the colour of its feeling.',
    tip: 'Scanning a monument’s QR code takes you straight to adding a memory.',
    art: 'memory',
  },
  {
    kicker: 'Read and react',
    title: 'Tap a light to read it',
    text: 'Every firefly is someone’s memory. Tap one to read it, then react with ❤️ 🫂 😢 🤯 or 😓. The memories with the most reactions shine brighter.',
    art: 'react',
  },
  {
    kicker: 'The glow',
    title: 'Feelings light it up',
    text: 'Once more than 4 memories share their feelings, the monument glows in the colour people feel most, and the piece floating at its top rises higher with each one.',
    art: 'glow',
  },
  {
    kicker: 'Discussions',
    title: 'Create a discussion with a relic',
    text: 'Start a discussion about any topic and it becomes a small relic: open it on a table near you, or pin it to a spot. People tap the relic to see the topic, then add a memory and slide to show how they feel, from very positive to very negative.',
    tip: 'Make one from “Discussions”, then share its QR code so others can join in.',
    art: 'relic',
  },
  {
    kicker: 'Share and keep',
    title: 'Bring others in',
    text: 'Use Share to send a link or save a QR code to print. Create an account if you want to edit or delete your memories later; it’s optional.',
    tip: 'Be kind. The team reviews reports, and anything hurtful is removed.',
    art: 'share',
  },
];

// Small drawings for each step (SVG, coloured with the site's palette).
const FIREFLIES = (n, cx, cy, r) => Array.from({ length: n }, (_, i) => {
  const a = (i / n) * Math.PI * 2 + 0.4;
  const colors = ['#ff6b9a', '#6bb6ff', '#ffd36b', '#8ce99a', '#c8a7ff', '#ff9f5a'];
  const x = cx + Math.cos(a) * r;
  const y = cy + Math.sin(a) * r * 0.45;
  return `<g class="tut-fly" style="animation-delay:${(i * 0.7).toFixed(1)}s">
    <circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="9" fill="${colors[i % colors.length]}" opacity=".25"/>
    <circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="4" fill="${colors[i % colors.length]}"/></g>`;
}).join('');

const MONUMENT = (cx, base, scale = 1, glow = '') => `
  <g transform="translate(${cx} ${base}) scale(${scale})">
    ${glow ? `<ellipse cx="0" cy="-70" rx="70" ry="80" fill="url(#tutGlow)" class="tut-pulse"/>` : ''}
    <ellipse cx="0" cy="0" rx="40" ry="8" fill="#000" opacity=".35"/>
    <path d="M-34 0 L-28 -26 L28 -26 L34 0 Z" fill="#d8d2c6"/>
    <rect x="-28" y="-30" width="56" height="6" rx="2" fill="#efe9dd"/>
    <g class="tut-float">
      <path d="M0 -112 L18 -82 L0 -52 L-18 -82 Z" fill="${glow || '#ffe7b0'}" opacity=".95"/>
      <path d="M0 -112 L18 -82 L0 -82 Z" fill="#fff" opacity=".35"/>
    </g>
  </g>`;

const PHONE = (inner) => `
  <rect x="96" y="14" width="128" height="152" rx="16" fill="#22252e" stroke="#2f323c" stroke-width="3"/>
  <rect x="104" y="24" width="112" height="132" rx="9" fill="#0f1014"/>
  ${inner}`;

const ART = {
  welcome: `
    ${MONUMENT(160, 150, 0.95)}
    ${FIREFLIES(6, 160, 95, 92)}
    <g fill="#f2efe9" opacity=".9">
      <circle cx="58" cy="132" r="9"/><rect x="50" y="143" width="16" height="24" rx="7"/>
      <circle cx="262" cy="132" r="9"/><rect x="254" y="143" width="16" height="24" rx="7"/>
    </g>`,
  monument: PHONE(`
    <rect x="104" y="118" width="112" height="38" fill="#1c2a22"/>
    ${MONUMENT(160, 140, 0.62)}
    <path d="M150 40 h20 M160 30 v20" stroke="#ffcf6b" stroke-width="2" opacity=".6"/>`)
    + `<circle cx="56" cy="70" r="16" fill="none" stroke="#ffcf6b" stroke-width="3"/>
       <path d="M56 86 L56 104 M44 98 L56 108 L68 98" stroke="#ffcf6b" stroke-width="3" fill="none" stroke-linecap="round"/>
       <text x="56" y="128" text-anchor="middle" font-size="11" fill="#a6a3ab">at its spot</text>`,
  memory: `
    <rect x="40" y="30" width="130" height="120" rx="14" fill="#22252e"/>
    <rect x="54" y="46" width="70" height="8" rx="4" fill="#f2efe9" opacity=".8"/>
    <rect x="54" y="64" width="100" height="6" rx="3" fill="#a6a3ab"/>
    <rect x="54" y="78" width="88" height="6" rx="3" fill="#a6a3ab"/>
    <g>${['#ffd36b', '#ff6b9a', '#6bb6ff', '#8ce99a'].map((c, i) => `<circle cx="${62 + i * 22}" cy="112" r="8" fill="${c}"${i === 1 ? ' stroke="#fff" stroke-width="3"' : ''}/>`).join('')}</g>
    <rect x="54" y="128" width="56" height="14" rx="7" fill="#ffcf6b"/>
    <path d="M178 90 C200 90 205 70 222 64" stroke="#ff6b9a" stroke-width="2" stroke-dasharray="4 5" fill="none"/>
    <g class="tut-fly"><circle cx="236" cy="58" r="14" fill="#ff6b9a" opacity=".25"/><circle cx="236" cy="58" r="6" fill="#ff6b9a"/></g>
    ${MONUMENT(250, 158, 0.6)}`,
  react: `
    ${MONUMENT(90, 158, 0.75)}
    ${FIREFLIES(4, 90, 92, 62)}
    <rect x="160" y="34" width="140" height="112" rx="14" fill="#22252e"/>
    <rect x="174" y="50" width="70" height="8" rx="4" fill="#f2efe9" opacity=".85"/>
    <rect x="174" y="68" width="110" height="6" rx="3" fill="#a6a3ab"/>
    <rect x="174" y="82" width="96" height="6" rx="3" fill="#a6a3ab"/>
    <text x="230" y="124" text-anchor="middle" font-size="16">❤️ 🫂 😢 🤯 😓</text>
    <circle cx="148" cy="70" r="6" fill="#fff" class="tut-pulse"/>`,
  glow: `
    <g class="tut-rays" stroke="#ff6b9a" stroke-width="3" opacity=".55">
      ${Array.from({ length: 12 }, (_, i) => { const a = (i / 12) * Math.PI * 2; return `<line x1="${(160 + Math.cos(a) * 46).toFixed(1)}" y1="${(78 + Math.sin(a) * 46).toFixed(1)}" x2="${(160 + Math.cos(a) * 78).toFixed(1)}" y2="${(78 + Math.sin(a) * 78).toFixed(1)}"/>`; }).join('')}
    </g>
    ${MONUMENT(160, 160, 1, '#ff6b9a')}
    ${FIREFLIES(5, 160, 110, 110).replace(/#(6bb6ff|ffd36b|8ce99a|c8a7ff|ff9f5a)/g, '#ff6b9a')}`,
  relic: `
    <rect x="30" y="124" width="260" height="12" rx="4" fill="#5a4636"/>
    <rect x="44" y="136" width="10" height="34" fill="#4a3a2d"/><rect x="266" y="136" width="10" height="34" fill="#4a3a2d"/>
    <g transform="translate(120 124) scale(.55)">
      <path d="M-34 0 L-28 -26 L28 -26 L34 0 Z" fill="#e6e0d4"/>
      <g class="tut-float"><path d="M0 -100 L16 -74 L0 -48 L-16 -74 Z" fill="#dfefff"/></g>
    </g>
    ${FIREFLIES(3, 120, 88, 44)}
    <rect x="176" y="26" width="118" height="62" rx="12" fill="#22252e"/>
    <text x="235" y="48" text-anchor="middle" font-size="12" fill="#f2efe9" font-weight="700">Our new park?</text>
    <rect x="190" y="62" width="90" height="8" rx="4" fill="url(#tutSlider)"/>
    <circle cx="210" cy="66" r="7" fill="#fff"/>
    <defs><linearGradient id="tutSlider"><stop offset="0" stop-color="#ff6bb5"/><stop offset=".5" stop-color="#c8a7ff"/><stop offset="1" stop-color="#e5484d"/></linearGradient></defs>`,
  share: `
    <rect x="52" y="30" width="96" height="96" rx="10" fill="#fff"/>
    ${[[62, 40], [118, 40], [62, 96]].map(([x, y]) => `<rect x="${x}" y="${y}" width="20" height="20" fill="none" stroke="#111" stroke-width="5"/>`).join('')}
    ${Array.from({ length: 22 }, (_, i) => `<rect x="${92 + (i * 37) % 48}" y="${44 + (i * 23) % 72}" width="7" height="7" fill="#111"/>`).join('')}
    <text x="100" y="146" text-anchor="middle" font-size="11" fill="#a6a3ab">Save QR · Copy link</text>
    <path d="M190 92 L230 60 M230 60 L214 60 M230 60 L230 76" stroke="#ffcf6b" stroke-width="4" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
    <g fill="#f2efe9" opacity=".9">
      <circle cx="252" cy="54" r="9"/><rect x="244" y="65" width="16" height="22" rx="7"/>
      <circle cx="276" cy="96" r="9"/><rect x="268" y="107" width="16" height="22" rx="7"/>
      <circle cx="232" cy="118" r="9"/><rect x="224" y="129" width="16" height="22" rx="7"/>
    </g>`,
};

function artFor(key) {
  const glow = key === 'glow' ? '#ff6b9a' : '#ffcf6b';
  return `<svg viewBox="0 0 320 180" role="img" aria-hidden="true" class="tut-art">
    <defs><radialGradient id="tutGlow"><stop offset="0" stop-color="${glow}" stop-opacity=".55"/><stop offset="1" stop-color="${glow}" stop-opacity="0"/></radialGradient></defs>
    ${ART[key] || ''}</svg>`;
}

let overlay = null;

export function closeTutorial() {
  overlay?.remove();
  overlay = null;
  document.removeEventListener('keydown', onKey);
  try { localStorage.setItem(SEEN_KEY, '1'); } catch {}
}

function onKey(e) {
  if (!overlay) return;
  if (e.key === 'Escape') closeTutorial();
  if (e.key === 'ArrowRight') overlay.querySelector('[data-next]')?.click();
  if (e.key === 'ArrowLeft') overlay.querySelector('[data-back]')?.click();
}

/** Opens the tour. options.start: step number; options.finish: extra buttons on the last step. */
export function openTutorial({ start = 0 } = {}) {
  closeTutorial();
  overlay = document.createElement('div');
  overlay.className = 'tut-overlay';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', 'How Memory Space works');
  document.body.appendChild(overlay);
  document.addEventListener('keydown', onKey);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) closeTutorial(); });

  // Swipe left/right between steps.
  let touchX = null;
  overlay.addEventListener('touchstart', (e) => { touchX = e.touches[0].clientX; }, { passive: true });
  overlay.addEventListener('touchend', (e) => {
    if (touchX === null) return;
    const dx = e.changedTouches[0].clientX - touchX;
    touchX = null;
    if (Math.abs(dx) > 50) overlay.querySelector(dx < 0 ? '[data-next]' : '[data-back]')?.click();
  });

  const show = (i) => {
    const step = STEPS[i];
    const last = i === STEPS.length - 1;
    const here = (page) => new URL(page, document.baseURI).href;
    overlay.innerHTML = `
      <div class="tut-card">
        <button type="button" class="tut-skip" data-close>${last ? 'Close' : 'Skip'}</button>
        <div class="tut-art-wrap">${artFor(step.art)}</div>
        <p class="tag">${step.kicker} · ${i + 1} of ${STEPS.length}</p>
        <h2>${step.title}</h2>
        <p>${step.text}</p>
        ${step.tip ? `<p class="small muted tut-tip">${step.tip}</p>` : ''}
        <div class="tut-dots">${STEPS.map((_, k) => `<button type="button" class="tut-dot${k === i ? ' on' : ''}" data-go="${k}" aria-label="Step ${k + 1}"></button>`).join('')}</div>
        <div class="tut-nav">
          ${i > 0 ? '<button type="button" data-back>Back</button>' : '<span></span>'}
          ${last
            ? `<a class="button" href="${here('discuss.html')}">Discussions</a><a class="button primary" href="${here('view.html')}" data-close-link>See the monument</a>`
            : '<button type="button" class="primary" data-next>Next</button>'}
        </div>
      </div>`;
    overlay.querySelector('[data-close]').addEventListener('click', closeTutorial);
    overlay.querySelector('[data-next]')?.addEventListener('click', () => show(i + 1));
    overlay.querySelector('[data-back]')?.addEventListener('click', () => show(i - 1));
    overlay.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => show(Number(b.dataset.go))));
    overlay.querySelectorAll('a.button').forEach((a) => a.addEventListener('click', () => { try { localStorage.setItem(SEEN_KEY, '1'); } catch {} }));
    overlay.querySelector('[data-next], [data-close-link]')?.focus({ preventScroll: true });
  };
  show(Math.min(Math.max(start, 0), STEPS.length - 1));
}

export function tutorialSeen() {
  try { return localStorage.getItem(SEEN_KEY) === '1'; } catch { return true; }
}

// Any element with data-tutorial opens it.
document.addEventListener('click', (e) => {
  const trigger = e.target.closest?.('[data-tutorial]');
  if (!trigger) return;
  e.preventDefault();
  openTutorial();
});

// First visit to a page that asks for it (<body data-tutorial-auto>): open by itself.
if (document.body?.hasAttribute('data-tutorial-auto') && !tutorialSeen()) {
  setTimeout(() => openTutorial(), 350);
}
