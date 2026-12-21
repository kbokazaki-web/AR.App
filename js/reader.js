// The "read a memory" panel, shared by the viewer and the owner page.
import {
  photoUrl, hasReported, emotionInfo, scaleInfo, fetchReactionTypes, fetchSettings, myReactions, reactToMemory, friendlyError,
} from './backend.js';

const FORMAT_LABEL = { typed: 'Written', document: 'Document' };

export function formatDate(iso) {
  try {
    return new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  } catch {
    return '';
  }
}

/** A badge (a reward emoji) shown next to someone's name. */
export function badgeTag(badge, title, inline = true) {
  if (!title || inline) {
    const b = el('span', 'name-badge', title ? `${badge} ${title}` : badge);
    b.title = title ? `Badge: ${title}` : 'Badge';
    b.setAttribute('aria-label', `badge ${badge}${title ? ` ${title}` : ''}`);
    return b;
  }
  // Title hidden: tap the emoji to see it (tap again to hide).
  const b = el('span', 'name-badge tap', badge);
  const reveal = el('span', 'badge-reveal', title);
  reveal.hidden = true;
  b.appendChild(reveal);
  b.setAttribute('role', 'button');
  b.tabIndex = 0;
  b.title = 'Tap to see the badge’s title';
  b.setAttribute('aria-label', `badge ${badge}: tap to see its title`);
  b.setAttribute('aria-expanded', 'false');
  const toggle = (e) => {
    e.preventDefault();
    e.stopPropagation();
    reveal.hidden = !reveal.hidden;
    b.classList.toggle('open', !reveal.hidden);
    b.setAttribute('aria-expanded', String(!reveal.hidden));
  };
  b.addEventListener('click', toggle);
  b.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') toggle(e); });
  return b;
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

/** A coloured dot + slider label (discussion memories), or null. Call fetchScaleColors() first. */
export function scaleTag(level) {
  const sc = level ? scaleInfo(level) : null;
  if (!sc) return null;
  const tag = el('span', 'emotion-tag');
  tag.style.color = sc.color;
  const dot = el('span', 'dot');
  dot.style.background = sc.color;
  tag.append(dot, `${sc.label} (${sc.level})`);
  return tag;
}

/** The emotion (main monument) or slider (discussions) tag for a memory, or null. */
export function feelingTag(memory) {
  return memory.scale ? scaleTag(memory.scale) : emotionTag(memory.emotion);
}

/**
 * The emoji reaction row. interactive: tap to add/take back your reaction (viewer);
 * otherwise it just shows the counts (team page, your memories).
 */
export async function reactionRow(memory, { interactive = true } = {}) {
  const row = el('div', 'reactions');
  let types = [];
  let settings = { allow_reactions: true };
  try { [types, settings] = await Promise.all([fetchReactionTypes(), fetchSettings()]); } catch { return row; }
  if (!types.length) return row;
  const canReact = interactive && settings.allow_reactions && memory.status !== 'pending';
  const mine = canReact ? await myReactions([memory.id]) : new Set();
  const counts = { ...(memory.reactions || {}) };

  for (const t of types) {
    const b = el('button', 'reaction');
    b.type = 'button';
    b.title = t.label || t.key;
    b.setAttribute('aria-label', `${t.label || t.key}: ${counts[t.key] || 0}`);
    const draw = () => {
      b.replaceChildren(el('span', 'reaction-emoji', t.emoji), el('span', 'reaction-count', String(counts[t.key] || 0)));
      b.classList.toggle('mine', mine.has(`${memory.id}:${t.key}`));
      b.setAttribute('aria-pressed', String(mine.has(`${memory.id}:${t.key}`)));
    };
    draw();
    if (canReact) {
      b.addEventListener('click', async () => {
        b.disabled = true;
        try {
          const result = await reactToMemory(memory.id, t.key);
          Object.keys(counts).forEach((k) => delete counts[k]);
          Object.assign(counts, result.counts || {});
          memory.reactions = { ...counts };
          if (result.mine) mine.add(`${memory.id}:${t.key}`); else mine.delete(`${memory.id}:${t.key}`);
          if (result.points > 0) {
            const plus = el('span', 'reaction-points', `+${result.points} ✨`);
            row.appendChild(plus);
            setTimeout(() => plus.remove(), 2200);
          }
          row.querySelectorAll('button.reaction').forEach((x) => x.dispatchEvent(new Event('redraw')));
        } catch (err) {
          alert(friendlyError(err));
        } finally {
          b.disabled = false;
        }
      });
      b.addEventListener('redraw', draw);
    } else {
      b.disabled = true;
    }
    row.appendChild(b);
  }
  return row;
}

let current = null;

/**
 * A simple panel (same look as the memory reader): heading, text, and link/buttons.
 * actions: [{ label, href } | { label, onClick, primary }]
 */
export function openInfo({ kicker = '', title = '', text = '', actions = [] }) {
  closeReader();
  const overlay = el('div', 'reader-overlay');
  const panel = el('div', 'reader');
  overlay.appendChild(panel);
  const openedAt = performance.now();
  overlay.addEventListener('click', (e) => { if (e.target === overlay && performance.now() - openedAt > 400) closeReader(); });
  const close = el('button', 'reader-close', '×');
  close.setAttribute('aria-label', 'Close');
  close.addEventListener('click', closeReader);
  panel.appendChild(close);
  if (kicker) panel.appendChild(el('p', 'tag', kicker));
  panel.appendChild(el('h2', null, title));
  const body = el('div', 'reader-body');
  String(text).split(/\n{2,}/).forEach((para) => body.appendChild(el('p', null, para)));
  panel.appendChild(body);
  if (actions.length) {
    const row = el('div', 'row');
    row.style.marginTop = '14px';
    for (const a of actions) {
      const b = a.href ? el('a', `button${a.primary ? ' primary' : ''}`, a.label) : el('button', a.primary ? 'primary' : null, a.label);
      if (a.href) b.href = a.href; else { b.type = 'button'; b.addEventListener('click', a.onClick); }
      row.appendChild(b);
    }
    panel.appendChild(row);
  }
  document.body.appendChild(overlay);
  current = overlay;
}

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
  const feeling = feelingTag(memory);
  if (feeling) panel.appendChild(feeling);
  panel.appendChild(el('h2', null, memory.title || 'Untitled memory'));

  const meta = [formatDate(memory.created_at)];
  if (memory.source_file_name) meta.push(memory.source_file_name);
  const metaLine = el('p', 'meta');
  metaLine.append(memory.author_name ? `by ${memory.author_name}` : 'Anonymous');
  if (memory.badge) metaLine.append(' ', badgeTag(memory.badge, memory.badge_title, memory.badge_title_inline !== false));
  metaLine.append(` · ${meta.filter(Boolean).join(' · ')}`);
  panel.appendChild(metaLine);

  if (memory.image_path) {
    const img = el('img', 'reader-photo');
    img.alt = memory.title ? `Photo: ${memory.title}` : 'Photo shared with this memory';
    photoUrl(memory.image_path).then((url) => { if (url) img.src = url; else img.remove(); });
    panel.appendChild(img);
  }

  const body = el('div', 'reader-body');
  (memory.body || '').split(/\n{2,}/).forEach((para) => body.appendChild(el('p', null, para)));
  panel.appendChild(body);

  // Emoji reactions (filled in once loaded).
  if (options.reactions !== false) {
    const slot = el('div');
    panel.appendChild(slot);
    reactionRow(memory, { interactive: options.reactions === 'interactive' }).then((row) => slot.replaceWith(row));
  }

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
