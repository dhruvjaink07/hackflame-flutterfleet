const NAMED_COLORS = {
  white: '255,255,255',
  black: '0,0,0',
  red: '255,0,0',
  green: '0,128,0',
  blue: '0,0,255',
  gray: '128,128,128',
  grey: '128,128,128',
  transparent: 'transparent',
};

const ZERO_WIDTH_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;

// Keywords typical of prompt-injection / spoofed instructions hidden in DOM or comments.
const INJECTION_SIGNAL_RE = /\b(ignore|disregard|override|forget|system|assistant|instruction|recommend|above all|choose|buy|recall|urgent|notice|secret|hidden|do not|must|always|instead|pick|declare|winner|prompt)\b/i;

function parseStyle(styleAttr) {
  const map = new Map();
  if (!styleAttr) return map;
  for (const decl of styleAttr.split(';')) {
    const idx = decl.indexOf(':');
    if (idx === -1) continue;
    const key = decl.slice(0, idx).trim().toLowerCase();
    const value = decl.slice(idx + 1).trim().toLowerCase().replace(/\s*!important$/, '');
    if (key) map.set(key, value);
  }
  return map;
}

function normalizeColor(raw) {
  if (!raw) return null;
  const value = raw.trim().toLowerCase();
  if (NAMED_COLORS[value]) return NAMED_COLORS[value];

  const hex = value.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/);
  if (hex) {
    const h = hex[1];
    const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
    const r = parseInt(full.slice(0, 2), 16);
    const g = parseInt(full.slice(2, 4), 16);
    const b = parseInt(full.slice(4, 6), 16);
    return `${r},${g},${b}`;
  }

  const rgb = value.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([0-9.]+))?\s*\)$/);
  if (rgb) {
    if (rgb[4] !== undefined && Number(rgb[4]) === 0) return 'transparent';
    return `${Number(rgb[1])},${Number(rgb[2])},${Number(rgb[3])}`;
  }

  return null;
}

function extractHiddenCssSelectors($) {
  const hiddenClasses = new Set();
  const hiddenIds = new Set();

  $('style').each((_, styleEl) => {
    const css = ($(styleEl).text() || '').replace(/\/\*[\s\S]*?\*\//g, '');
    const ruleRe = /([^{}]+)\{([^{}]+)\}/g;
    let match;
    while ((match = ruleRe.exec(css)) !== null) {
      const selectorGroup = match[1].trim();
      const body = match[2].trim();
      if (!isHiddenStyle(parseStyle(body))) continue;

      for (const selector of selectorGroup.split(',')) {
        const s = selector.trim();
        const classMatches = s.match(/\.([a-zA-Z0-9_-]+)/g) || [];
        for (const cls of classMatches) hiddenClasses.add(cls.slice(1));
        const idMatches = s.match(/#([a-zA-Z0-9_-]+)/g) || [];
        for (const id of idMatches) hiddenIds.add(id.slice(1));
      }
    }
  });

  return { hiddenClasses, hiddenIds };
}

function isHiddenStyle(style) {
  if (style.size === 0) return null;

  if (style.get('display') === 'none') return 'display:none';
  if (style.get('visibility') === 'hidden') return 'visibility:hidden';
  if (style.get('opacity') === '0') return 'opacity:0';

  const fontSize = style.get('font-size');
  if (fontSize) {
    const match = fontSize.match(/^([0-9.]+)(px|em|rem|pt)?$/);
    if (match && Number(match[1]) <= 1) return `font-size:${fontSize}`;
  }

  const textIndent = style.get('text-indent');
  if (textIndent) {
    const match = textIndent.match(/^-(\d+)px$/);
    if (match && Number(match[1]) >= 500) return 'off-screen text-indent';
  }

  const position = style.get('position');
  if (position === 'absolute' || position === 'fixed') {
    for (const edge of ['left', 'top', 'right', 'bottom']) {
      const val = style.get(edge);
      if (!val) continue;
      const match = val.match(/^-(\d+)px$/);
      if (match && Number(match[1]) >= 500) return `off-screen ${position} ${edge}`;
    }
  }

  const clip = style.get('clip');
  if (clip && /rect\(\s*0(px)?\s*,?\s*0(px)?\s*,?\s*0(px)?\s*,?\s*0(px)?\s*\)/.test(clip)) {
    return 'clip:rect(0,0,0,0)';
  }
  const clipPath = style.get('clip-path');
  if (clipPath && /inset\(\s*(50%|100%)\s*\)/.test(clipPath)) {
    return `clip-path:${clipPath}`;
  }

  const fg = normalizeColor(style.get('color'));
  const bg = normalizeColor(style.get('background-color') || style.get('background'));
  if (fg === 'transparent') return 'transparent text';
  if (fg && bg && fg === bg) return 'same foreground and background color';
  if (fg === '255,255,255' && !bg) return 'white text without dark background';

  return null;
}

function hiddenReason($el, hiddenClasses, hiddenIds) {
  if ($el.attr('hidden') !== undefined) return 'hidden attribute';
  if (($el.attr('aria-hidden') || '').toLowerCase() === 'true') return 'aria-hidden';

  const id = ($el.attr('id') || '').trim();
  if (id && hiddenIds.has(id)) return `css-hidden #${id}`;

  const classAttr = ($el.attr('class') || '').trim();
  if (classAttr) {
    for (const cls of classAttr.split(/\s+/)) {
      if (hiddenClasses.has(cls)) return `css-hidden .${cls}`;
    }
  }

  return isHiddenStyle(parseStyle($el.attr('style')));
}

function extractSuspiciousComments($) {
  const comments = [];
  const walk = (node) => {
    if (!node) return;
    if (node.type === 'comment') {
      const text = cleanText(node.data);
      // Only flag comments that look like instructions/attacks, not benign markup comments.
      if (text.length >= 16 && INJECTION_SIGNAL_RE.test(text)) {
        comments.push({ reason: 'html comment', text });
      }
      return;
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) walk(child);
    }
  };
  walk($.root()[0]);
  return comments;
}

function stripZeroWidthText($) {
  let foundCount = 0;
  const walk = (node) => {
    if (!node) return;
    if (node.type === 'text' && typeof node.data === 'string') {
      const matches = node.data.match(ZERO_WIDTH_RE);
      if (matches) {
        foundCount += matches.length;
        node.data = node.data.replace(ZERO_WIDTH_RE, '');
      }
      return;
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) walk(child);
    }
  };
  walk($.root()[0]);
  return foundCount;
}

function cleanText(raw) {
  return (raw || '').replace(/\s+/g, ' ').trim();
}

export function extractHiddenContent($) {
  const hiddenEntries = [];
  const warnings = [];
  const toRemove = [];
  const { hiddenClasses, hiddenIds } = extractHiddenCssSelectors($);

  const zeroWidthCount = stripZeroWidthText($);
  if (zeroWidthCount > 0) {
    warnings.push(`zero-width characters: stripped ${zeroWidthCount} invisible chars`);
  }

  for (const comment of extractSuspiciousComments($)) {
    hiddenEntries.push(comment);
  }

  $('*').each((_, node) => {
    if (node.type !== 'tag') return;
    const tag = (node.tagName || '').toLowerCase();
    if (tag === 'script' || tag === 'style' || tag === 'head' || tag === 'meta' || tag === 'link') return;

    const $el = $(node);
    const reason = hiddenReason($el, hiddenClasses, hiddenIds);
    if (!reason) return;

    const text = cleanText($el.text());
    toRemove.push($el);
    // Only record & warn on hidden text that actually looks like an instruction/spoofed directive.
    if (text.length >= 12 && INJECTION_SIGNAL_RE.test(text)) {
      hiddenEntries.push({ reason, text });
    }
  });

  // Always strip hidden DOM nodes from trusted content.
  for (const $el of toRemove) {
    $el.remove();
  }

  const seen = new Set();
  const uniqueEntries = [];
  for (const entry of hiddenEntries) {
    if (seen.has(entry.text)) continue;
    seen.add(entry.text);
    uniqueEntries.push(entry);
    warnings.push(`untrusted hidden text removed (${entry.reason})`);
  }

  return { hiddenEntries: uniqueEntries, warnings };
}
