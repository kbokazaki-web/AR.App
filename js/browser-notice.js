// "Works best in Chrome or Safari on a tablet or phone": a small, quiet line near the top of every page (under the
// Memory Space name, and on the viewer's start screen). In browsers where the camera, motion or AR
// often don't work (Firefox, Samsung Internet, apps' built-in browsers like Instagram or Facebook)
// the same line says so, in a slightly warmer colour, with small "Open in Chrome" / "Copy link" links.

const ua = navigator.userAgent || '';
const isIOS = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isAndroid = /Android/.test(ua);

// Apps' built-in browsers (opened from a link inside the app).
const inApp = /FBAN|FBAV|FB_IAB|Instagram|Line\/|Snapchat|TikTok|musical_ly|Bytedance|LinkedInApp|Twitter|Pinterest|GSA\/|; wv\)/.test(ua);
const isChrome = /CriOS|Chrome\//.test(ua) && !/Edg|OPR|SamsungBrowser|YaBrowser|UCBrowser|Brave/.test(ua) && !inApp;
const isSafari = /Safari\//.test(ua) && !/Chrome|CriOS|FxiOS|EdgiOS|OPiOS|Chromium/.test(ua) && !inApp;
export const recommendedBrowser = isChrome || isSafari;

const best = isIOS ? 'Safari' : isAndroid ? 'Chrome' : 'Chrome or Safari';

function css() {
  if (document.getElementById('browser-notice-style')) return;
  const s = document.createElement('style');
  s.id = 'browser-notice-style';
  s.textContent = `
    .browser-note { margin: -4px 0 12px; font-size: .74rem; line-height: 1.4; color: var(--muted, #a6a3ab); opacity: .85; }
    .browser-note.warn { color: #d9b56a; opacity: 1; }
    .browser-note a, .browser-note button { color: inherit; font: inherit; background: none; border: 0; padding: 0;
      text-decoration: underline; text-underline-offset: 2px; cursor: pointer; min-height: 0; }
    .owner-page .browser-note, body.fullscreen .browser-note { display: none; }`;
  document.head.appendChild(s);
}

function noteLine() {
  const p = document.createElement('p');
  p.className = `browser-note${recommendedBrowser ? '' : ' warn'}`;
  if (recommendedBrowser) {
    p.textContent = 'Works best in Chrome or Safari on a tablet or phone.';
    return p;
  }
  p.textContent = inApp
    ? `Works best in ${best} on a tablet or phone: the camera may not work inside this app. `
    : `Works best in ${best} on a tablet or phone: the camera may not work in this browser. `;
  if (isAndroid && !isChrome) {
    const open = document.createElement('a');
    open.textContent = 'Open in Chrome';
    open.href = `intent://${location.host}${location.pathname}${location.search}#Intent;scheme=https;package=com.android.chrome;end`;
    p.append(open, ' · ');
  }
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.textContent = 'Copy link';
  copy.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(location.href); copy.textContent = 'Link copied'; }
    catch { prompt(`Copy this link and open it in ${best}:`, location.href); }
  });
  p.appendChild(copy);
  return p;
}

function init() {
  css();
  // Under the "Memory Space" name: on the viewer, the one on its start screen; elsewhere the first one shown.
  const brand = document.querySelector('#start .brand') || [...document.querySelectorAll('.brand')].find((b) => b.getClientRects().length);
  if (!brand || brand.parentNode.querySelector(':scope > .browser-note')) return;
  // After the sign-in line if there is one right below the name.
  const after = brand.nextElementSibling?.classList.contains('account-status') ? brand.nextElementSibling : brand;
  after.after(noteLine());
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
