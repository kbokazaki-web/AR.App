// Sharing a monument or discussion: QR codes (saved as labelled PNGs, good for printing) and links,
// with buttons to Share (the phone's share sheet), Save the QR, Copy the link and Copy the QR image.
import { el, closeReader } from './reader.js';

let qrLib = null;
const cache = new Map();

/** A labelled QR picture as a PNG data URL: the code, then the label and title underneath. */
export async function qrPoster(url, label = '', title = '') {
  const key = `${url}|${label}|${title}`;
  if (cache.has(key)) return cache.get(key);
  try {
    qrLib ||= (await import('https://cdn.jsdelivr.net/npm/qrcode@1.5.4/+esm')).default;
    const size = 600;
    const qr = document.createElement('canvas');
    await qrLib.toCanvas(qr, url, { margin: 2, width: size, color: { dark: '#111111', light: '#ffffff' } });
    const lines = [label, title].filter(Boolean);
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size + (lines.length ? 30 + lines.length * 44 : 0);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(qr, 0, 0, size, size);
    ctx.fillStyle = '#111111';
    ctx.textAlign = 'center';
    lines.forEach((text, i) => {
      ctx.font = `${i === 0 ? '700 34px' : '28px'} system-ui, -apple-system, Segoe UI, sans-serif`;
      let t = text;
      while (ctx.measureText(t).width > size - 40 && t.length > 4) t = `${t.slice(0, -2)}…`;
      ctx.fillText(t, size / 2, size + 20 + (i + 1) * 40);
    });
    const data = canvas.toDataURL('image/png');
    cache.set(key, data);
    return data;
  } catch {
    return '';
  }
}

const safeName = (s) => (s || 'memory-space').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'memory-space';
const pngFile = async (dataUrl, name) => new File([await (await fetch(dataUrl)).blob()], name, { type: 'image/png' });

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { prompt('Copy this link:', text); return false; }
}

function flash(button, text) {
  const was = button.dataset.label || button.textContent;
  button.dataset.label = was;
  button.textContent = text;
  setTimeout(() => { button.textContent = was; }, 1800);
}

/**
 * One QR with its buttons. item: { url, label ("Add a memory"), title (monument/discussion name) }.
 * Returns the element; the QR fills in when ready.
 */
export function qrBlock({ url, label, title }) {
  const fig = el('figure', 'qr-block');
  const img = el('img');
  img.alt = `QR code: ${label}`;
  const cap = el('figcaption', 'small');
  const link = el('a', null, label);
  link.href = url;
  cap.appendChild(link);
  const buttons = el('div', 'qr-buttons');
  const name = `${safeName(title)}-${safeName(label)}.png`;

  const share = el('button', 'primary', 'Share');
  share.type = 'button';
  share.addEventListener('click', async () => {
    const data = await qrPoster(url, label, title);
    const text = `${title ? `${title}: ` : ''}${label}`;
    try {
      const file = data ? await pngFile(data, name) : null;
      if (file && navigator.canShare?.({ files: [file] })) await navigator.share({ title: text, text: `${text}\n${url}`, url, files: [file] });
      else if (navigator.share) await navigator.share({ title: text, text, url });
      else if (await copyText(url)) flash(share, 'Link copied');
    } catch (err) {
      if (err?.name !== 'AbortError') { if (await copyText(url)) flash(share, 'Link copied'); }
    }
  });

  const save = el('a', 'button', 'Save QR');
  save.download = name;
  save.href = '#';

  const copyLink = el('button', null, 'Copy link');
  copyLink.type = 'button';
  copyLink.addEventListener('click', async () => { if (await copyText(url)) flash(copyLink, 'Copied'); });

  const copyQr = el('button', null, 'Copy QR');
  copyQr.type = 'button';
  copyQr.hidden = !(window.ClipboardItem && navigator.clipboard?.write);
  copyQr.addEventListener('click', async () => {
    try {
      const data = await qrPoster(url, label, title);
      const blob = await (await fetch(data)).blob();
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      flash(copyQr, 'Copied');
    } catch { flash(copyQr, 'Can’t copy here'); }
  });

  buttons.append(share, save, copyLink, copyQr);
  fig.append(img, cap, buttons);
  qrPoster(url, label, title).then((data) => {
    if (!data) { img.hidden = true; save.hidden = true; copyQr.hidden = true; return; }
    img.src = data;
    save.href = data;
  });
  return fig;
}

/** Fill a container with QR blocks (side by side on wide screens). */
export function renderQrs(container, items) {
  container.replaceChildren(...items.map(qrBlock));
}

/** A pop-up with the QR codes and links, e.g. "Share this monument". */
export function openShareSheet({ title, intro = '', items }) {
  closeReader();
  document.querySelectorAll('.share-overlay').forEach((o) => o.remove());
  const overlay = el('div', 'reader-overlay share-overlay');
  const panel = el('div', 'reader');
  overlay.appendChild(panel);
  const openedAt = performance.now();
  const hide = () => overlay.remove();
  overlay.addEventListener('click', (e) => { if (e.target === overlay && performance.now() - openedAt > 400) hide(); });
  const close = el('button', 'reader-close', '×');
  close.type = 'button';
  close.setAttribute('aria-label', 'Close');
  close.addEventListener('click', hide);
  panel.append(close, el('p', 'tag', 'Share'), el('h2', null, title));
  if (intro) panel.appendChild(el('p', 'small muted', intro));
  const grid = el('div', 'share-grid');
  renderQrs(grid, items.map((i) => ({ ...i, title })));
  panel.appendChild(grid);
  document.body.appendChild(overlay);
}
