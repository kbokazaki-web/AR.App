// "Works best in Chrome or Safari": a small line at the bottom of every page (and on the viewer's
// start screen), plus a clearer banner for browsers where the camera, motion or AR often don't work
// (Firefox, Samsung Internet, and the built-in browsers of apps like Instagram or Facebook).

const ua = navigator.userAgent || '';
const isIOS = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isAndroid = /Android/.test(ua);

// Apps' built-in browsers (opened from a link inside the app).
const inApp = /FBAN|FBAV|FB_IAB|Instagram|Line\/|Snapchat|TikTok|musical_ly|Bytedance|LinkedInApp|Twitter|Pinterest|GSA\/|; wv\)/.test(ua);
const isChrome = /CriOS|Chrome\//.test(ua) && !/Edg|OPR|SamsungBrowser|YaBrowser|UCBrowser|Brave/.test(ua) && !inApp;
const isSafari = /Safari\//.test(ua) && !/Chrome|CriOS|FxiOS|EdgiOS|OPiOS|Chromium/.test(ua) && !inApp;
export const recommendedBrowser = isChrome || isSafari;

const best = isIOS ? 'Safari' : isAndroid ? 'Chrome' : 'Chrome or Safari';
const DISMISS_KEY = 'memoryspace.browserNoticeClosed';

function css() {
  if (document.getElementById('browser-notice-style')) return;
  const s = document.createElement('style');
  s.id = 'browser-notice-style';
  s.textContent = `
    .browser-foot { text-align: center; font-size: .78rem; color: var(--muted, #a6a3ab); margin: 28px 0 12px; }
    .browser-foot b { color: var(--text, #f2efe9); font-weight: 600; }
    .browser-warn { position: fixed; left: 50%; transform: translateX(-50%); bottom: max(12px, env(safe-area-inset-bottom));
      z-index: 1500; width: min(94vw, 440px); background: #2a2110; color: #fff3d6; border: 1px solid #ffcf6b;
      border-radius: 16px; padding: 12px 14px; box-shadow: 0 10px 30px rgba(0,0,0,.45);
      font: 14px/1.4 ui-sans-serif, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; }
    .browser-warn strong { display: block; margin-bottom: 2px; color: #ffcf6b; }
    .browser-warn .row-b { display: flex; gap: 8px; margin-top: 10px; flex-wrap: wrap; }
    .browser-warn button, .browser-warn a { flex: 1; text-align: center; border-radius: 10px; padding: 8px 10px; font: inherit; font-weight: 600;
      border: 1px solid #ffcf6b; background: transparent; color: #ffcf6b; text-decoration: none; cursor: pointer; }
    .browser-warn .go { background: #ffcf6b; color: #231a05; }
    .start-browser { text-align: center; font-size: .82rem; color: var(--muted, #a6a3ab); margin: 10px 0 0; }
    .start-browser.warn { color: #ffcf6b; }
    body.fullscreen .browser-warn { display: none; }`;
  document.head.appendChild(s);
}

async function copyLink(button) {
  try { await navigator.clipboard.writeText(location.href); button.textContent = 'Link copied'; }
  catch { prompt(`Copy this link and open it in ${best}:`, location.href); }
}

function warningBanner() {
  try { if (sessionStorage.getItem(DISMISS_KEY)) return; } catch {}
  const box = document.createElement('div');
  box.className = 'browser-warn';
  box.setAttribute('role', 'status');
  const why = inApp
    ? `You’re in an app’s built-in browser, where the camera and AR often don’t work. Open this page in ${best} for the full experience.`
    : `Memory Space works best in ${best}. In this browser the camera view or AR may not work.`;
  box.innerHTML = `<strong>Works best in ${best}</strong><span></span><div class="row-b"></div>`;
  box.querySelector('span').textContent = why;
  const row = box.querySelector('.row-b');
  // On Android, Chrome can be opened straight from a link.
  if (isAndroid && !isChrome) {
    const open = document.createElement('a');
    open.className = 'go';
    open.textContent = 'Open in Chrome';
    open.href = `intent://${location.host}${location.pathname}${location.search}#Intent;scheme=https;package=com.android.chrome;end`;
    row.appendChild(open);
  }
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = row.children.length ? '' : 'go';
  copy.textContent = 'Copy link';
  copy.addEventListener('click', () => copyLink(copy));
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = 'Continue anyway';
  close.addEventListener('click', () => { box.remove(); try { sessionStorage.setItem(DISMISS_KEY, '1'); } catch {} });
  row.append(copy, close);
  document.body.appendChild(box);
}

function footerLine() {
  if (document.querySelector('.browser-foot') || document.body.dataset.noBrowserFoot !== undefined) return;
  const host = document.querySelector('main.page') || document.querySelector('main');
  if (!host) return;
  const p = document.createElement('p');
  p.className = 'browser-foot';
  p.innerHTML = 'Works best in <b>Chrome</b> or <b>Safari</b>.';
  host.appendChild(p);
}

/** Viewer: a line on the start screen, right under the buttons. */
function startScreenLine() {
  const start = document.getElementById('start');
  if (!start) return;
  const anchor = start.querySelector('#start-links') || start.querySelector('#start-share');
  const p = document.createElement('p');
  p.className = `start-browser${recommendedBrowser ? '' : ' warn'}`;
  p.textContent = recommendedBrowser
    ? 'The camera view works best in Chrome or Safari.'
    : `⚠ The camera view works best in ${best}. It may not work in this browser.`;
  (anchor?.parentNode || start).insertBefore(p, anchor || null);
}

function init() {
  css();
  footerLine();
  startScreenLine();
  if (!recommendedBrowser) warningBanner();
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
