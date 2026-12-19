/* Sonora — small DOM helpers (no framework). */

const SVG_NS = 'http://www.w3.org/2000/svg';

export function svgIcon(name) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', '#i-' + name);
  svg.append(use);
  return svg;
}

function appendKids(el, kids) {
  for (const kid of kids) {
    if (kid == null || kid === false) continue;
    if (Array.isArray(kid)) { appendKids(el, kid); continue; }
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
}

/** h('div', { class: 'x', onclick: fn, dataset: {k: 'v'} }, child1, child2) */
export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  appendKids(el, kids);
  return el;
}

/** Album art box: gradient + note fallback, an <img> when a URL exists, and a saved badge. */
export function artEl(track, cls) {
  const wrap = h('div', { class: 'art ' + cls });
  const fb = h('span', { class: 'art-fb' });
  fb.append(svgIcon('note'));
  wrap.append(fb);
  if (track.artwork) {
    const img = h('img', { src: track.artwork, alt: '', loading: 'lazy', decoding: 'async' });
    img.addEventListener('error', () => img.remove());
    wrap.append(img);
  }
  const badge = h('span', { class: 'saved-badge', 'aria-hidden': 'true' });
  badge.append(svgIcon('check'));
  wrap.append(badge);
  return wrap;
}

/** Animated equaliser bars (shown on the current track row). */
export function eqEl() {
  return h('span', { class: 'eq', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'));
}

/** Show or hide the artwork <img> with its fallback element. */
export function setArt(img, fb, src) {
  if (src) {
    img.onerror = () => { img.hidden = true; fb.hidden = false; };
    img.src = src;
    img.hidden = false;
    fb.hidden = true;
  } else {
    img.hidden = true;
    img.removeAttribute('src');
    fb.hidden = false;
  }
}

/** 0:00 style time. */
export function fmt(sec) {
  if (!isFinite(sec) || sec < 0) sec = 0;
  const s = Math.floor(sec % 60);
  const m = Math.floor(sec / 60) % 60;
  const hr = Math.floor(sec / 3600);
  const ss = String(s).padStart(2, '0');
  return hr > 0 ? `${hr}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** Update the played fill (--p) and buffered fill (--b) of a range input. */
export function setRangeFill(input, bufferPct = 0) {
  const min = Number(input.min || 0);
  const max = Number(input.max || 100);
  const pct = max > min ? ((Number(input.value) - min) / (max - min)) * 100 : 0;
  input.style.setProperty('--p', pct.toFixed(2) + '%');
  const b = Math.max(pct, Math.min(100, Number(bufferPct) || 0));
  input.style.setProperty('--b', b.toFixed(2) + '%');
}

/** Centered message box with an optional action button. */
export function stateBox(iconName, title, sub, actionLabel, onAction) {
  const box = h('div', { class: 'empty' });
  const ic = h('div', { class: 'empty-ic' });
  ic.append(svgIcon(iconName));
  box.append(ic, h('p', { class: 'empty-title', text: title }));
  if (sub) box.append(h('p', { class: 'empty-sub', text: sub }));
  if (actionLabel && onAction) {
    box.append(h('button', { class: 'btn ghost', type: 'button', text: actionLabel, onclick: onAction }));
  }
  return box;
}

export function skeletonCards(row, n = 5) {
  row.replaceChildren();
  for (let i = 0; i < n; i++) {
    row.append(h('div', { class: 'sk-card' },
      h('div', { class: 'sk sk-art' }),
      h('div', { class: 'sk sk-line' }),
      h('div', { class: 'sk sk-line short' })
    ));
  }
}

export function skeletonRows(list, n = 6) {
  list.replaceChildren();
  for (let i = 0; i < n; i++) {
    list.append(h('div', { class: 'sk-row' },
      h('div', { class: 'sk sk-art' }),
      h('div', { class: 'sk sk-lines' },
        h('div', { class: 'sk sk-line' }),
        h('div', { class: 'sk sk-line short' })
      )
    ));
  }
}
