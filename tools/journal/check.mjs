// Checks every Journal post before it's published: node check.mjs [--diff <base>[..<head>]] [file ...]
// --diff also runs the date rule on the posts changed since <base> (CI: --diff HEAD~1).
// Errors stop the pull request; warnings are printed for a person to look at. The wording rules are the ones
// for Effugium Aura's store listing, app and website (2026-11-06): say what people can do with it, never
// what it does for them; no medical claims; no studies cited.
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { config, imageSize, POSTS, readPost, ROOT } from './posts.mjs';

const args = process.argv.slice(2);
const diffAt = args.indexOf('--diff');
const diffRange = diffAt >= 0 ? args.splice(diffAt, 2)[1] : null;
if (diffAt >= 0 && !diffRange) {
  console.error('Usage: node check.mjs [--diff <base>[..<head>]] [file ...]');
  process.exit(2);
}
const allFiles = readdirSync(POSTS).filter((f) => f.endsWith('.md'));
const files = args.length ? args.map((f) => f.split('/').pop()) : allFiles;
// Every post's slug, for related: (a post may pin one that isn't being checked this time).
const slugs = new Set(allFiles.map((f) => f.replace(/\.md$/, '').replace(/^\d{4}-\d{2}-\d{2}-/, '')));
// Link words that say nothing about where they go.
const GENERIC = /^(here|click here|read more|more|learn more|this|this post|this page|link|see more)$/i;
// Page titles: the build adds " · Creatio Aura" only when the whole title stays at 60 characters or under (30 Dec 2026).
// Posts from NEW_FROM on are warned when the title alone runs past 60, where Google starts to cut it.
const SUFFIX = ' · Creatio Aura';
const NEW_FROM = '2026-12-15';

// Outcomes and health claims. Each is a pattern and why it's out.
const BANNED = [
  [/\brelax(es|ed|ing|ation)?\b/i, 'an outcome ("relax"): say what people can do instead'],
  [/\b(calm(s|er|ing)? (you|your mind)|soothe[sd]?|soothing)\b/i, 'an outcome (calms or soothes you)'],
  [/\b(anxiety|anxious|stress relief|reduces? stress|less stress)\b/i, 'a health claim (stress or anxiety)'],
  [/\b(insomnia|sleep disorder|tinnitus|adhd|ptsd|depression)\b/i, 'a medical condition'],
  [/\b(cure[sd]?|treat(s|ed|ment)?|therap(y|ies|eutic)|heal(s|ing)?|clinical(ly)?|diagnos\w*)\b/i, 'a medical word'],
  [/\b(sleep better|better sleep|deeper sleep|sleep deeper|fall asleep faster|faster sleep|improves? (your )?sleep|sleep quality)\b/i, 'a sleep outcome'],
  [/\b(improves? (your )?focus|boosts? (focus|productivity)|meditate deeply|deeper meditation)\b/i, 'a focus or meditation outcome'],
  [/\b(helps? you (lucid )?dream|induces? lucid|guarantee[sd]?)\b/i, 'a promised result'],
  [/\b(studies|study shows|research (shows|proves|suggests)|scientifically|proven)\b/i, 'studies or proof: we don’t cite research'],
  // Andrew, 2026-11-20: "Effugium Aura, which we make" was in every post: extra and unneeded. Just the name.
  [/\b(which|that) we (make|built|build|are making|'re making)\b/i, 'Andrew’s rule: just "Effugium Aura", without "which we make"'],
  // Andrew, 2026-12-23 (card x04 A, from the website audit): "We never receive your recordings", never that they stay
  // on your phone. That isn't true on iPad, or once Copies to Files puts a copy in iCloud Drive.
  [/\b(recordings?|sounds?|mix(es)?|soundscapes?|everything)\b[^.;:!?]{0,40}\bstays? on your (own )?(Android )?(phone|iPhone|iPad|tablet|device|Android)\b(?!['’]s)/i, 'Andrew’s rule: say "We never receive your recordings", not that they stay on your phone'],
  // Since 2.0.0, Pro Monthly can start with a free week (Andrew, 23 Dec 2026): never again that there's no trial.
  // "Free needs no trial" is fine. Any mention of the free week goes beside Lifetime's dated price.
  [/\bno (free )?trial (that|to)\b|\bno free trial\b|\btrial to (forget|remember)\b/i, 'untrue since 2.0.0: Pro Monthly can start with a free week. Say "Free needs no trial", or name the free week, with Lifetime and its date beside it'],
];
// Allowed on purpose: the information-only note's own wording.
const ALLOW = [/not a medical device/i, /isn['’]t medical advice/i, /makes no health claims/i];
const STUDY_HOSTS = /(doi\.org|pubmed|ncbi\.nlm\.nih\.gov|sciencedirect|springer|wiley\.com|nature\.com\/articles|jamanetwork|thelancet|nih\.gov)/i;

// A tag's attributes: { name: value }, with '' for one that has no value (autoplay, data-lazy).
const attrsOf = (tag) => Object.fromEntries([...tag.matchAll(/\s([a-z][a-z0-9-]*)(?:\s*=\s*"([^"]*)")?/gi)].map((m) => [m[1].toLowerCase(), m[2] ?? '']));
const short = (tag) => (tag.length > 90 ? tag.slice(0, 90) + '…' : tag);

let errors = 0;
let warnings = 0;
const err = (f, m) => {
  errors++;
  console.log(`ERROR  ${f}: ${m}`);
};
const warn = (f, m) => {
  warnings++;
  console.log(`warn   ${f}: ${m}`);
};

for (const f of files) {
  let p;
  try {
    p = readPost(f);
  } catch (e) {
    err(f, e.message);
    continue;
  }
  for (const k of ['title', 'description', 'kind', 'project']) if (!p[k]) err(f, `front matter needs "${k}"`);
  if (p.kind && !config.kinds[p.kind]) err(f, `kind must be one of: ${Object.keys(config.kinds).join(', ')}`);
  if (p.project && !config.projects[p.project]) err(f, `project must be one of: ${Object.keys(config.projects).join(', ')}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(p.date)) err(f, 'date must look like 2026-11-07');
  if (p.date !== p.fileDate) warn(f, `the file name says ${p.fileDate} but date says ${p.date}`);
  // A post's campaign name is web_j_<slug> (or web_n_), and Apple reports one only up to 30 characters, so a new post's
  // slug is 24 characters at most (website SEO plan, decision D10, Andrew 2026-12-14). Older posts keep theirs; the
  // build shortens their campaign names instead.
  if (p.slug && p.fileDate >= '2026-12-14' && p.slug.length > 24) err(f, `the slug "${p.slug}" is ${p.slug.length} characters; new posts keep it to 24 or fewer, so its App Store campaign name fits Apple's 30`);
  if (p.title && p.title.length > 70) warn(f, `title is ${p.title.length} characters; search results cut off around 60`);
  if (p.description && (p.description.length < 70 || p.description.length > 165)) warn(f, `description is ${p.description.length} characters; aim for 120–160`);
  if (p.kind === 'guide' && !p.quick_answer) warn(f, 'a guide should start with a quick_answer');
  if (p.image && !p.image_alt) err(f, 'image needs image_alt (what it shows, for people who can’t see it)');
  if (/<script|\son\w+\s*=|javascript:/i.test(p.body)) err(f, 'no scripts or inline event handlers in posts');
  if (/^#\s/m.test(p.body)) err(f, 'don’t use a single # heading: the title is the page’s heading; start sections at ##');

  const text = [...new Set([p.title, p.description, p.summary, p.quick_answer, p.cta_title, p.cta_text].filter(Boolean)), p.body].join('\n');
  for (const line of new Set(text.split('\n'))) {
    // The allowed phrases are taken out of the line, not the whole line skipped.
    const checked = ALLOW.reduce((l, a) => l.replace(new RegExp(a.source, 'gi'), ' '), line);
    for (const [re, why] of BANNED) {
      const m = checked.match(re);
      if (m) err(f, `"${m[0]}" (${why}) in: ${line.trim().slice(0, 100)}`);
    }
  }
  for (const m of p.body.matchAll(/\]\((https?:\/\/[^)\s]+)\)/g)) if (STUDY_HOSTS.test(m[1])) err(f, `links to a study or journal (${m[1]}): we don’t cite research`);

  // The post's HTML as it goes on the page (website audit, 2026-12-14). Tables: no empty header cell (the build
  // puts a word for screen readers in an empty top-left corner itself). Clips: none plays by itself or loads before
  // it's about to be seen (lazy-video.js plays them on screen, and never for Reduce Motion). Pictures: alt text, and
  // a width and height in the picture's own shape, so the page keeps its room before it arrives.
  for (const m of p.html.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/g)) {
    if (!m[1].replace(/<[^>]+>/g, '').replace(/&nbsp;|&#160;/g, '').trim()) err(f, `a table has an empty header cell: put a word in it: ${short(m[0])}`);
  }
  for (const m of p.html.matchAll(/<video\b[^>]*>/g)) {
    const a = attrsOf(m[0]);
    if ('autoplay' in a) err(f, `a <video> has autoplay: take it out, lazy-video.js plays it once it's on screen: ${short(m[0])}`);
    if (!('data-lazy' in a) || a.preload !== 'none') err(f, `a <video> needs data-lazy and preload="none", so it loads only when it's about to be seen: ${short(m[0])}`);
  }
  for (const m of p.html.matchAll(/<img\b[^>]*>/g)) {
    const a = attrsOf(m[0]);
    if (!(a.alt || '').trim()) err(f, `an <img> needs alt text (what it shows, for people who can’t see it): ${short(m[0])}`);
    if (!/^[1-9]\d*$/.test(a.width || '') || !/^[1-9]\d*$/.test(a.height || '')) {
      err(f, `an <img> needs width and height (the picture's size in pixels): ${short(m[0])}`);
      continue;
    }
    const size = a.src && !/^https?:/.test(a.src) ? imageSize(a.src) : null;
    if (a.src && !/^https?:/.test(a.src) && !size) err(f, `can't read the picture ${a.src} (is it in site/?)`);
    else if (size && Math.abs(size.width / size.height - a.width / a.height) > 0.01 * (size.width / size.height)) {
      err(f, `an <img>'s width and height (${a.width} x ${a.height}) aren't the shape of ${a.src} (${size.width} x ${size.height})`);
    }
  }
  // The post's own picture (image:) gets its width and height from the file when the site is built.
  if (p.image && !/^https?:/.test(p.image) && !imageSize(p.image)) err(f, `can't read the size of image ${p.image} (is it in site/?)`);

  // Website SEO plan, Dec 2026: topic, guide link, pinned related posts, the share picture, links in the text, titles.
  if (p.topic && !config.topics?.[p.topic]) err(f, `topic must be one of: ${Object.keys(config.topics || {}).join(', ')}`);
  const guide = config.projects[p.project]?.guide;
  if (p.guide_topic && !guide?.topics?.[p.guide_topic]) err(f, `guide_topic must be one of: ${Object.keys(guide?.topics || {}).join(', ')}`);
  for (const s of String(p.related || '').split(',').map((s) => s.trim()).filter(Boolean)) if (!slugs.has(s)) err(f, `related: there's no post "${s}"`);
  if (p.project === 'effugium' && p.kind === 'guide' && !p.topic) warn(f, 'no topic: the posts under it ("More from the Journal") are then picked by words alone');
  if (p.share_image) {
    const size = /^https?:/.test(p.share_image) ? null : imageSize(p.share_image);
    if (!size) err(f, `share_image ${p.share_image} isn't in site/ (or isn't a PNG, JPEG, GIF or WebP)`);
    else {
      if (size.width < 1200) err(f, `share_image is ${size.width} wide; Google Discover needs at least 1200`);
      if (Math.abs(size.width / size.height - 16 / 9) > 0.03) warn(f, `share_image is ${size.width}x${size.height}; 16:9 (for example 1600x900) suits Discover and link previews`);
    }
    if (!p.share_image_alt) err(f, 'share_image needs share_image_alt');
  }
  const inText = [...p.body.matchAll(/\]\((?:https:\/\/creatio-aura\.com)?\/(journal|news)\/[a-z0-9-]+\/?(#[^)\s]*)?\)/g)].length;
  if (p.kind === 'guide' && inText < 2) warn(f, `${inText} link(s) in the text to other posts; aim for 2 or more, worded by what the reader gets there`);
  for (const m of p.body.matchAll(/\[([^\]]+)\]\(/g)) if (GENERIC.test(m[1].trim())) warn(f, `link words "${m[1]}" say nothing about where they go`);
  if (p.date >= NEW_FROM && p.title && p.title.length <= 70 && p.title.length > 60) warn(f, `the title is ${p.title.length} characters; past 60 the page goes without "${SUFFIX.trim()}" and Google may cut it`);
}

// The date rule (--diff): Google, 10 Dec 2026: "Avoid changing a page's date unless the content has substantially
// changed". A post's updated: moving for a change of 3 lines or fewer, with no new ## section or media, is warned; so is
// a change of 20 lines or more, a new section or new media without updated: moving.
if (diffRange) {
  const git = (...a) => execFileSync('git', ['-C', ROOT, ...a], { encoding: 'utf8' });
  const base = diffRange.split('..')[0];
  let changedPosts = [];
  try {
    changedPosts = git('diff', '--name-only', '--diff-filter=M', diffRange, '--', 'journal/posts').split('\n').filter((f) => f.endsWith('.md'));
  } catch (e) {
    warn('--diff', `couldn't compare with ${diffRange} (${e.message.split('\n')[0]}), so the date rule was skipped`);
  }
  for (const path of changedPosts) {
    const f = path.split('/').pop();
    const lines = git('diff', '--unified=0', diffRange, '--', path).split('\n').filter((l) => /^[-+](?![-+]{2})/.test(l));
    const moved = lines.some((l) => /^\+updated:/.test(l));
    const body = lines.filter((l) => !/^[-+]updated:/.test(l));
    const size = Math.max(body.filter((l) => l[0] === '+').length, body.filter((l) => l[0] === '-').length);
    const removed = new Set(body.filter((l) => l[0] === '-').map((l) => l.slice(1)));
    const added = body.filter((l) => l[0] === '+' && !removed.has(l.slice(1))).map((l) => l.slice(1));
    const section = added.some((l) => /^##\s/.test(l));
    const media = added.some((l) => /<(img|video)\b|!\[|^image:/.test(l));
    if (moved && size <= 3 && !section && !media) warn(f, `updated moved for a ${size}-line change since ${base}: keep the old date for small fixes`);
    if (!moved && (size >= 20 || section || media)) warn(f, `${size} lines${section ? ', a new section' : ''}${media ? ', new media' : ''} since ${base} and updated didn't move: if the content really changed, set updated`);
  }
}

console.log(`\n${files.length} post(s) checked: ${errors} error(s), ${warnings} warning(s).`);
process.exit(errors ? 1 : 0);
