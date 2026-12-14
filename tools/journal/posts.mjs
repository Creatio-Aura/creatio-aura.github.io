// Reads the Journal's posts: journal/posts/YYYY-MM-DD-the-slug.md, a small front matter block between
// "---" lines, then Markdown. See journal/README.md for the fields.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { marked } from 'marked';

export const ROOT = new URL('../../', import.meta.url).pathname;
export const POSTS = join(ROOT, 'journal/posts');
export const config = JSON.parse(readFileSync(new URL('./config.json', import.meta.url), 'utf8'));

const FIELDS = ['title', 'description', 'summary', 'date', 'updated', 'kind', 'project', 'featured', 'draft', 'quick_answer', 'image', 'image_alt', 'image_link', 'image_position', 'cta_title', 'cta_text',
  // Website SEO plan, Dec 2026: topic (one of config.topics; picks "More from the Journal"), related (post slugs,
  // comma-separated, shown there first), guide_topic (the user guide topic the closing box links to), share_image and
  // share_image_alt (the post's own picture for link previews and search: a real photo or app screen, no words on it).
  'topic', 'related', 'guide_topic', 'share_image', 'share_image_alt'];

export const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export const slugify = (s) =>
  String(s)
    .toLowerCase()
    .replace(/<[^>]+>/g, '')
    .replace(/&[a-z]+;/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

// "key: value" lines; values may be quoted. Booleans for featured and draft.
function frontMatter(text, file) {
  const m = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) throw new Error(`${file}: no front matter (a block between --- lines at the top)`);
  const data = {};
  for (const line of m[1].split('\n')) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const kv = line.match(/^([a-z_]+):\s*(.*)$/);
    if (!kv) throw new Error(`${file}: can't read front matter line "${line}"`);
    let v = kv[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    data[kv[1]] = v === 'true' ? true : v === 'false' ? false : v;
  }
  return { data, body: m[2] };
}

// A post's questions and answers, from a "## Questions people ask" (or "FAQ") section: each "### question"
// and the text under it, for the FAQPage data.
function faqOf(tokens) {
  const out = [];
  let inFaq = false;
  let q = null;
  for (const t of tokens) {
    if (t.type === 'heading' && t.depth === 2) {
      inFaq = /^(questions people ask|frequently asked questions|faq|questions)$/i.test(t.text.trim());
      q = null;
      continue;
    }
    if (!inFaq) continue;
    if (t.type === 'heading' && t.depth === 3) {
      q = { q: t.text.trim(), a: '' };
      out.push(q);
    } else if (q && (t.type === 'paragraph' || t.type === 'list')) {
      q.a += (q.a ? ' ' : '') + t.raw.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim();
    }
  }
  return out.filter((x) => x.a);
}

// Markdown to HTML, with an id on each h2 and h3 so sections can be linked, and the tables made readable anywhere.
function render(md) {
  const html = marked.parse(md, { gfm: true });
  const used = new Set();
  const withIds = html.replace(/<h([23])>([\s\S]*?)<\/h\1>/g, (_, n, inner) => {
    let id = slugify(inner) || 'section';
    while (used.has(id)) id += '-2';
    used.add(id);
    return `<h${n} id="${id}">${inner}</h${n}>`;
  });
  return tables(withIds);
}

// A heading's or caption's words, without tags or character references.
const textOf = (html) =>
  html
    .replace(/<[^>]+>/g, '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();

// The word screen readers hear for a table's empty top-left corner (nothing shows there). The corner heads the
// first column, the things being compared row by row, so this reads "Compared: Good for", "Compared: Watch for".
export const TABLE_CORNER = 'Compared';

// Every table in a post (website audit, 2026-12-14): in a box of its own that scrolls sideways when the table is
// wider than the screen, so the page itself never does. The box takes keyboard focus, so the arrow keys can scroll
// it, and screen readers name it after the table's caption or the heading above it ("(2)" on a second table under
// the same heading). Header cells say they head their column, the first cell of each row heads its row (styles.css
// keeps its look), and an empty top-left corner gets a word only screen readers hear.
function tables(html) {
  let heading = '';
  const seen = new Map();
  return html.replace(/<h[23] id="[^"]*">([\s\S]*?)<\/h[23]>|<table(\s[^>]*)?>([\s\S]*?)<\/table>/g, (all, h, attrs = '', inner) => {
    if (h !== undefined) {
      heading = textOf(h);
      return all;
    }
    const caption = inner.match(/<caption[^>]*>([\s\S]*?)<\/caption>/);
    let name = (caption && textOf(caption[1])) || heading || 'Table';
    const n = (seen.get(name) || 0) + 1;
    seen.set(name, n);
    if (n > 1) name += ` (${n})`;
    const cells = inner
      .replace(/<thead>([\s\S]*?)<\/thead>/, (head) =>
        head
          .replace(/^(<thead>\s*<tr>\s*<th(?:\s[^>]*)?>)\s*(<\/th>)/, `$1<span class="visually-hidden">${TABLE_CORNER}</span>$2`)
          .replace(/<th(?=[\s>])(?![^>]*\sscope=)/g, '<th scope="col"')
      )
      .replace(/<tbody>([\s\S]*?)<\/tbody>/, (body) => body.replace(/(<tr>\s*)<td(\s[^>]*)?>([\s\S]*?)<\/td>/g, (_, tr, a = '', cell) => `${tr}<th scope="row"${a}>${cell}</th>`));
    return `<div class="table-wrap" tabindex="0" role="region" aria-label="${esc(name)}"><table${attrs}>${cells}</table></div>`;
  });
}

// A picture's size in pixels, read from the file under site/ (src is its path on the site, like
// /effugium/media/trim-sheet.jpg): { width, height }, or null if the file isn't there or isn't a JPEG, PNG, GIF or
// WebP. The build writes it on the post's picture, so the page keeps its room before the picture arrives; check.mjs
// compares it with what a post's own <img> says.
export function imageSize(src) {
  let b;
  try {
    b = readFileSync(join(ROOT, 'site', decodeURI(String(src).split(/[?#]/)[0])));
  } catch {
    return null;
  }
  const size = (width, height) => (width > 0 && height > 0 ? { width, height } : null);
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return size(b.readUInt32BE(16), b.readUInt32BE(20)); // PNG
  if (b.length > 10 && b.toString('latin1', 0, 3) === 'GIF') return size(b.readUInt16LE(6), b.readUInt16LE(8));
  if (b.length > 30 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') {
    const kind = b.toString('latin1', 12, 16);
    if (kind === 'VP8X') return size(1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3));
    if (kind === 'VP8L') { const n = b.readUInt32LE(21); return size(1 + (n & 0x3fff), 1 + ((n >> 14) & 0x3fff)); }
    if (kind === 'VP8 ') return size(b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff);
    return null;
  }
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    // JPEG: walk the segments to the frame header (SOF0 to SOF15, less the DHT, JPG and DAC markers).
    for (let i = 2; i + 9 < b.length; ) {
      if (b[i] !== 0xff) return null;
      const marker = b[i + 1];
      if (marker === 0xff) { i++; continue; }
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return size(b.readUInt16BE(i + 7), b.readUInt16BE(i + 5));
      if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) { i += 2; continue; }
      i += 2 + b.readUInt16BE(i + 2);
    }
  }
  return null;
}

export const sectionOf = (kind) => (kind === 'update' ? 'news' : 'journal');

export function readPost(file) {
  const name = file.replace(/\.md$/, '');
  const m = name.match(/^(\d{4}-\d{2}-\d{2})-([a-z0-9-]+)$/);
  if (!m) throw new Error(`${file}: name it YYYY-MM-DD-the-slug.md (lower case, hyphens)`);
  const text = readFileSync(join(POSTS, file), 'utf8').replace(/\r\n/g, '\n');
  const { data, body } = frontMatter(text, file);
  const unknown = Object.keys(data).filter((k) => !FIELDS.includes(k));
  if (unknown.length) throw new Error(`${file}: unknown front matter field(s): ${unknown.join(', ')}`);
  // Which part of the picture a featured card shows when it's cropped, e.g. "center 45%" (CSS object-position).
  const POS = /^(top|center|bottom|left|right|\d{1,3}%)( (top|center|bottom|left|right|\d{1,3}%))?$/;
  if (data.image_position !== undefined && !POS.test(String(data.image_position))) throw new Error(`${file}: image_position must look like "center 45%" or "top"`);
  const tokens = marked.lexer(body, { gfm: true });
  const words = body.replace(/[#*_>`\[\]()-]/g, ' ').split(/\s+/).filter(Boolean).length + String(data.quick_answer || '').split(/\s+/).length;
  return {
    file,
    slug: m[2],
    fileDate: m[1],
    ...data,
    date: data.date || m[1],
    updated: data.updated || data.date || m[1],
    featured: data.featured === true,
    draft: data.draft === true,
    summary: data.summary || data.description,
    body,
    html: render(body),
    faq: faqOf(tokens),
    words,
    minutes: Math.max(1, Math.round(words / 220)),
    // News (Andrew, 2026-12-12: "a separate journal directory for release announcements and such"): an update
    // (kind: update) lives at /news/<slug>/, a guide in the Journal at /journal/<slug>/.
    section: sectionOf(data.kind),
    url: `/${sectionOf(data.kind)}/${m[2]}/`,
  };
}

// Every published post, newest first (drafts left out unless asked for).
export function allPosts({ drafts = false } = {}) {
  let files = [];
  try {
    files = readdirSync(POSTS).filter((f) => f.endsWith('.md'));
  } catch {
    return [];
  }
  return files
    .map(readPost)
    .filter((p) => drafts || !p.draft)
    .sort((a, b) => (a.date === b.date ? b.file.localeCompare(a.file) : b.date.localeCompare(a.date)));
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const parts = (iso) => iso.split('-').map(Number);
export const longDate = (iso) => {
  const [y, mo, d] = parts(iso);
  return `${MONTHS[mo - 1]} ${d}, ${y}`;
};
export const shortDate = (iso) => {
  const [, mo, d] = parts(iso);
  return `${MONTHS[mo - 1].slice(0, 3)} ${d}`;
};
export const monthOf = (iso) => {
  const [y, mo] = parts(iso);
  return `${MONTHS[mo - 1]} ${y}`;
};
export const rfc822 = (iso) => new Date(`${iso}T15:00:00Z`).toUTCString();
