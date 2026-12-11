// The "read a memory" panel, shared by the viewer and the owner page.
import { photoUrl, hasReported, emotionInfo } from './backend.js';

const FORMAT_LABEL = { typed: 'Written', document: 'Document' };

export function formatDate(iso) {
  try {
    return new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  } catch {
    return '';
  }
}

export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text; // textContent: visitor text is never treated as HTML
  return node;
}

/** A coloured dot + emotion name, or null if the memory has no emotion. */
export function emotionTag(key) {
  const e = key ? emotionInfo(key) : null;
  if (!e) return null;
  const tag = el('span', 'emotion-tag');
  tag.style.color = e.color;
  const dot = el('span', 'dot');
  dot.style.background = e.color;
  tag.append(dot, e.label);
  return tag;
}

let current = null;

export function closeReader() {
  current?.remove();
  current = null;
}

/**
 * Opens a memory.
 * options.onReport(memory) -> Promise: shows a Report button (visitors).
 * options.extra(panel): lets the owner page add its own buttons.
 */
export function openReader(memory, options = {}) {
  closeReader();

  const overlay = el('div', 'reader-overlay');
  const panel = el('div', 'reader');
  overlay.appendChild(panel);
  // Tapping outside the panel closes it, but not in the first moment after opening (so the tap
  // that opened it can't also close it).
  const openedAt = performance.now();
  overlay.addEventListener('click', (e) => { if (e.target === overlay && performance.now() - openedAt > 400) closeReader(); });

  const close = el('button', 'reader-close', '×');
  close.setAttribute('aria-label', 'Close');
  close.addEventListener('click', closeReader);
  panel.appendChild(close);

  panel.appendChild(el('p', `tag tag-${memory.image_path ? 'photo' : memory.format}`,
    `${FORMAT_LABEL[memory.format] || 'Memory'}${memory.image_path ? ' + photo' : ''}`));
  const feeling = emotionTag(memory.emotion);
  if (feeling) panel.appendChild(feeling);
  panel.appendChild(el('h2', null, memory.title || 'Untitled memory'));

  const meta = [memory.author_name ? `by ${memory.author_name}` : 'Anonymous', formatDate(memory.created_at)];
  if (memory.source_file_name) meta.push(memory.source_file_name);
  panel.appendChild(el('p', 'meta', meta.filter(Boolean).join(' · ')));

  if (memory.image_path) {
    const img = el('img', 'reader-photo');
    img.alt = memory.title ? `Photo: ${memory.title}` : 'Photo shared with this memory';
    photoUrl(memory.image_path).then((url) => { if (url) img.src = url; else img.remove(); });
    panel.appendChild(img);
  }

  const body = el('div', 'reader-body');
  (memory.body || '').split(/\n{2,}/).forEach((para) => body.appendChild(el('p', null, para)));
  panel.appendChild(body);

  if (options.extra) options.extra(panel);

  if (options.onReport) {
    const reportBox = el('div', 'report-box');
    if (hasReported(memory.id)) {
      reportBox.appendChild(el('p', 'small muted', 'You reported this memory. Thank you.'));
    } else {
      const report = el('button', 'report-button', '⚑ Report this memory');
      report.type = 'button';
      report.addEventListener('click', async () => {
        if (!confirm('Report this memory as inappropriate? The owner will review it.')) return;
        report.disabled = true;
        report.textContent = 'Reporting...';
        try {
          await options.onReport(memory);
          reportBox.replaceChildren(el('p', 'small muted', 'Thanks for letting us know. The owner will review it.'));
        } catch (err) {
          report.disabled = false;
          report.textContent = '⚑ Report this memory';
          alert(`Couldn’t send the report: ${err?.message || err}`);
        }
      });
      reportBox.appendChild(report);
    }
    panel.appendChild(reportBox);
  }

  document.body.appendChild(overlay);
  current = overlay;
}
