// Builds the Journal and News into a copy of the website: node build.mjs --out <dir>
// Copies site/ to <dir>, then writes /journal/ (guides) and /news/ (updates: releases, test openings, sneak peeks;
// Andrew 2026-12-12), each with its list, one page per post and feed.xml, adds the posts to sitemap.xml, and fills
// each project page's "From the journal" spot. site/ itself is never changed, so a
// day's post is one Markdown file in its pull request; the publish workflow runs this before deploying.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { allPosts, config, esc, imageSize, longDate, monthOf, rfc822, ROOT, shortDate } from './posts.mjs';

const args = process.argv.slice(2);
const outIdx = args.indexOf('--out');
if (outIdx < 0 || !args[outIdx + 1]) {
  console.error('Usage: node build.mjs --out <dir> [--drafts]');
  process.exit(2);
}
const OUT = args[outIdx + 1].startsWith('/') ? args[outIdx + 1] : join(process.cwd(), args[outIdx + 1]);
const withDrafts = args.includes('--drafts');
const SITE = config.site;
const abs = (p) => (p.startsWith('http') ? p : SITE + p);

rmSync(OUT, { recursive: true, force: true });
cpSync(join(ROOT, 'site'), OUT, { recursive: true });

const posts = allPosts({ drafts: withDrafts });
const project = (p) => config.projects[p.project] || config.projects.studio;
const kindName = (p) => config.kinds[p.kind] || 'Post';
const ctName = (slug) => slug.replace(/-/g, '_');
// The two sections a post can be in (posts.mjs sectionOf: kind update = news, else the Journal).
// title: the list page's <title>, saying what's in it (website scrub, 2026-12-30); its h1 stays the name.
const SECTIONS = {
  journal: { name: 'Journal', title: 'Sleep sound and recording guides · Creatio Aura Journal', path: '/journal/', feedTitle: 'Creatio Aura Journal', lede: 'Guides from Creatio Aura, newest first.', about: 'Guides from Creatio Aura: how to get the most from our apps.', more: 'More from the Journal' },
  news: { name: 'News', title: 'Effugium Aura and Ignis Aura news · Creatio Aura', path: '/news/', feedTitle: 'Creatio Aura News', lede: 'News from Creatio Aura: new versions of our apps, and what’s coming, newest first.', about: 'News from Creatio Aura: new versions of our apps, and what’s coming.', more: 'More news' },
};
const sec = (p) => SECTIONS[p.section] || SECTIONS.journal;
// A page's <title> (and og:title) gets " · Creatio Aura" only while the whole stays within 60 characters, where
// search results start cutting titles off; a longer title goes alone (website scrub, 2026-12-30).
const BRAND_SUFFIX = ' · Creatio Aura';
const branded = (title) => (title.length + BRAND_SUFFIX.length <= 60 ? title + BRAND_SUFFIX : title);

// A call to action: the project's own page, with the spot as ?from= for the beta sign-up there, only for a project
// whose page has a sign-up open (config: projects.<id>.signup; none since 2026-12-28, when Ignis Aura's closed).
// Elsewhere nothing on the page reads it, and the extra parameter splits one page into several addresses in
// reports (website SEO plan, Dec 2026). Once the app is in the App Store, the App Store link with a campaign name (ct)
// for the spot it's in, so App Store Connect shows which post and spot brought a download.
function cta(proj, which, ctLong, cls) {
  const ct = shortCampaign(ctLong);
  const app = proj.appStore;
  if (which === 'primary' && app && app.id) {
    const href = `https://apps.apple.com/app/apple-store/id${app.id}?pt=${encodeURIComponent(app.pt || '')}&ct=${ct}&mt=8`;
    return `<a class="${cls}" href="${esc(href)}" data-ct="${ct}">${esc(app.label || 'Get it on the App Store')}</a>`;
  }
  const link = proj[which];
  if (!link) return '';
  // On a page with a sign-up open, the spot goes along as ?from=, so the beta sign-up there records which post and
  // button brought someone (site/beta.js); no analytics. Every other link stays plain.
  let href = link.href;
  if (href.startsWith('/') && proj.signup && !proj.stores) {
    const [path, hash] = href.split('#');
    href = `${path}${path.includes('?') ? '&' : '?'}from=${ct}${hash ? '#' + hash : ''}`;
  }
  return `<a class="${cls}" href="${esc(href)}" data-ct="${ct}">${esc(link.label)}</a>`;
}

// The stores' own badges, for a project that's in the stores (config: projects.<id>.stores), at the top and bottom of
// every post (Andrew, 2026-12-13: "include links to the appropriate app store at the beginning and end of each
// article so visitors can click right on the official platform badges"). The same artwork, sizes and rules as the
// product page ("Store badges" in styles.css; stars.js keeps their clear space). The links stay plain here: the
// store links pass further down adds the page's campaign name to each.
function storeBadges(proj, extra = '') {
  const s = proj.stores;
  if (!s || !(s.appStore || s.googlePlay)) return '';
  const apple = s.appStore ? `<a class="store-badge app-store" href="${esc(s.appStore)}"><img src="/images/badges/app-store.svg" alt="Download on the App Store" width="120" height="40"></a>` : '';
  const google = s.googlePlay ? `<a class="store-badge google-play" href="${esc(s.googlePlay)}"><img src="/images/badges/google-play.png" alt="Get it on Google Play" width="646" height="250"></a>` : '';
  return `<div class="actions-left store-badges">${apple}${google}${extra}</div>`;
}

// Apple's own download bar (Safari on iPhone and iPad shows it at the top) on every post of an app in the App Store,
// and on the Journal and News lists (Andrew, 2026-12-13, decisions card v02 A: "Apple's own download bar … on the
// Journal and News pages too"); /effugium/ has had it since launch. Its id comes from the project's App Store link.
const appStoreIdOf = (proj) => proj?.stores?.appStore?.match(/id(\d+)/)?.[1] || null;

// One plain line about rating the app, for an app in the stores, at the end of each of its posts (Andrew,
// 2026-12-13, decisions card v04 B: "also one plain line in our own words outside the app, at the end of Journal and
// News posts and on the Effugium page"). The same line for everyone who reads the post, never with a reward, and
// never in emails or inside the app. The store links pass below adds the page's campaign name to both links.
function ratingLine(proj) {
  const s = proj.stores;
  if (!s || !(s.appStore || s.googlePlay)) return '';
  const where = [s.appStore && `the <a href="${esc(s.appStore)}">App Store</a>`, s.googlePlay && `<a href="${esc(s.googlePlay)}">Google Play</a>`].filter(Boolean).join(' or ');
  return `<p class="small rating-note">If ${esc(proj.name)} is useful to you, a rating on ${where} helps other people find it.</p>`;
}

const BRAND = `<a class="brand" href="/">
      <svg width="40" height="40" viewBox="0 0 40 40" aria-hidden="true"><defs><clipPath id="brand-world"><circle cx="20" cy="20" r="17"/></clipPath><linearGradient id="brand-night" x1="0" x2="1"><stop offset="45%" stop-color="#0d0b18" stop-opacity="0.85"/><stop offset="62%" stop-color="#0d0b18" stop-opacity="0"/></linearGradient></defs><g clip-path="url(#brand-world)"><rect width="40" height="40" fill="#1f5c66"/><path d="M7 12c3-4 9-4 11 0s0 6-3 7-2 4-5 6-6 0-6-4-1-5 3-9zM22 8c5-1 11 2 12 7s-3 6-6 6-3 4-1 8-3 6-6 4-3-7-3-12 0-11 4-13zM12 27c4-1 7 2 7 5s-3 5-6 5-5-3-4-6 1-4 3-4z" fill="#ff8a3d"/><rect width="40" height="40" fill="url(#brand-night)"/></g><path d="M20 3a17 17 0 0 1 0 34" fill="none" stroke="#ffd59a" stroke-width="1.6"/></svg>
      Creatio Aura
    </a>`;

function page({ title, description, canonical, ogType, jsonld, body, current, image, appId }) {
  // A post's project can have its own link preview image (Effugium Aura's since 2026-11-09).
  const img = image || config.shareImage;
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(description)}">
  <link rel="canonical" href="${esc(canonical)}">
  <meta name="theme-color" content="#120f1f">${appId ? `\n  <meta name="apple-itunes-app" content="app-id=${appId}">` : ''}
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="apple-touch-icon" href="/apple-touch-icon.png">
  <link rel="alternate" type="application/rss+xml" title="Creatio Aura Journal" href="${SITE}/journal/feed.xml">
  <link rel="alternate" type="application/rss+xml" title="Creatio Aura News" href="${SITE}/news/feed.xml">
  <meta property="og:type" content="${ogType}">
  <meta property="og:site_name" content="Creatio Aura">
  <meta property="og:title" content="${esc(title)}">
  <meta property="og:description" content="${esc(description)}">
  <meta property="og:url" content="${esc(canonical)}">
  <meta property="og:image" content="${abs(img.url)}">
  <meta property="og:image:width" content="${img.width}">
  <meta property="og:image:height" content="${img.height}">
  <meta property="og:image:alt" content="${esc(img.alt)}">
  <meta name="twitter:card" content="summary_large_image">
  <link rel="preload" href="/fonts/nunito-latin.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="preload" href="/fonts/fraunces-latin.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="stylesheet" href="/styles.css?v=2026-12-18-2">
  <script src="/stars.js" defer></script>${/<video\b[^>]*\bdata-lazy/.test(body) ? `
  <!-- The post's clips load and play only near the screen, and never with Reduce Motion on. -->
  <script src="/lazy-video.js?v=2026-12-14" defer></script>` : ''}
  <script type="application/ld+json">
${JSON.stringify(jsonld, null, 2)}
  </script>
</head>
<body>
  <a class="skip" href="#main">Skip to the content</a>
  <div class="sky" aria-hidden="true"></div>

  <header class="wrap site-header">
    ${BRAND}
    <nav class="site-nav" aria-label="Main">
      <a href="/">All projects</a>
      <a href="/journal/"${current === 'journal' ? ' aria-current="page"' : ''}>Journal</a>
      <a href="/news/"${current === 'news' ? ' aria-current="page"' : ''}>News</a>
    </nav>
  </header>

  <main id="main">
${body}
  </main>

  <footer class="site-footer">
    <div class="wrap">
      <span>© 2026 Creatio Aura Ltd.</span>
      <nav aria-label="Footer"><a href="/">Home</a><a href="/journal/">Journal</a><a href="/news/">News</a><a href="/journal/feed.xml">RSS</a><a href="/support/">Support</a><a href="/privacy/">Privacy</a><a href="/ai/">How we use AI</a><a href="https://www.linkedin.com/company/creatio-aura/">LinkedIn</a><a href="https://www.facebook.com/creatioaura">Facebook</a><a href="https://www.instagram.com/creatioaura/">Instagram</a><a href="https://www.youtube.com/@CreatioAura">YouTube</a><a href="mailto:contact@creatio-aura.com">contact@creatio-aura.com</a></nav>
    </div>
  </footer>
</body>
</html>
`;
}

// One studio in the markup (website SEO plan, Dec 2026): every Article's publisher is the home page's Organization, with
// its @id and its name, and the author works for it. config.author.url, once set, links the byline to an author page.
// Until then the markup's author has no url: the home page's "Who we are" doesn't name him (website scrub, 2026-12-30).
const ORG = { '@type': 'Organization', '@id': SITE + '/#organization', name: config.publisher.name, ...(config.publisher.legalName ? { legalName: config.publisher.legalName } : {}), url: SITE + '/', logo: { '@type': 'ImageObject', url: abs(config.publisher.logo) } };
const authorLd = { '@type': 'Person', name: config.author.name, jobTitle: config.author.jobTitle, ...(config.author.url ? { url: abs(config.author.url) } : {}), worksFor: { '@id': ORG['@id'] } };
const publisherLd = ORG;
const crumbs = (items) => ({ '@type': 'BreadcrumbList', itemListElement: items.map(([name, url], i) => ({ '@type': 'ListItem', position: i + 1, name, ...(url ? { item: SITE + url } : {}) })) });

const meta = (p) => `${kindName(p)} · ${esc(project(p).name)}`;
const byline = (p) =>
  `By ${config.author.url ? `<a href="${esc(config.author.url)}">${esc(config.author.name)}</a>` : esc(config.author.name)}, ${esc(config.author.jobTitle)} · <time datetime="${p.date}">${longDate(p.date)}</time>` +
  (p.updated !== p.date ? ` · Updated <time datetime="${p.updated}">${longDate(p.updated)}</time>` : '') +
  ` · ${p.minutes} min read`;

// The post's picture, with its size from the file (2026-12-14), so the page keeps its room before it arrives.
function figure(p) {
  if (!p.image) return '';
  const size = imageSize(p.image);
  const img = `<img src="${esc(p.image)}" alt="${esc(p.image_alt || '')}"${size ? ` width="${size.width}" height="${size.height}"` : ''} loading="lazy">`;
  return `<figure class="post-figure">${p.image_link ? `<a href="${esc(p.image_link)}">${img}</a>` : img}</figure>`;
}

// A post's card, row or featured card is one link. Screen readers used to name it by everything in it, in a row:
// the kind, the project and the minutes before the title (website audit, 2026-12-14). Now its name is the title
// alone, and the rest is read after it as its description: those words are aria-hidden in the link and named in
// its aria-describedby. (Not aria-label: a name that leaves out words on show fails axe's
// label-content-name-mismatch, WCAG 2.5.3.) Each title is a heading, so screen reader users can move from post to
// post; it looks the same as before. The ids carry where the link is, since one post can be in two places on a page.
const said = (where, p) => (part) => `${where}-${part}-${p.slug}`;
const tagOf = (p, id, text) => `<span class="journal-tag ${p.kind} project-${p.project}" id="${id}" aria-hidden="true">${text}</span>`;
const summaryOf = (p, id) => `<span class="journal-summary" id="${id}" aria-hidden="true">${esc(p.summary)}</span>`;

function card(p, cls = 'journal-card') {
  const id = said('card', p);
  return `<a class="${cls}" href="${p.url}" aria-describedby="${id('tag')} ${id('summary')}">${tagOf(p, id('tag'), `${meta(p)} · ${p.minutes} min`)}<h3 class="journal-title">${esc(p.title)}</h3>${summaryOf(p, id('summary'))}</a>`;
}

// ---------- "More from the Journal", the post's picture and its user guide link (website SEO plan, Dec 2026) ----------
// The three posts under a post: the ones it pins (related:) first, then the same topic (config.topics), then the same
// project, then the most shared words in the title and description. Each pick counts against that post, so the
// links spread out over every post instead of piling onto the newest; except the most-searched posts
// (config.popular, website scrub 2026-12-30), which are never marked down for being shown already.
const bySlug = new Map(posts.map((x) => [x.slug, x]));
const POPULAR = new Set(config.popular || []);
for (const s of POPULAR) if (!bySlug.has(s)) throw new Error(`config.json popular: "${s}" isn't a post's slug`);
const STOP = new Set(['your', 'with', 'from', 'that', 'this', 'what', 'when', 'them', 'they', 'into', 'more', 'just', 'like', 'have', 'about', 'sound', 'sounds', 'sleep', 'effugium', 'aura', 'phone', 'own']);
const WORDS = new Map(posts.map((x) => [x, new Set((`${x.title} ${x.description || ''}`.toLowerCase().match(/[a-z]{4,}/g) || []).filter((w) => !STOP.has(w)))]));
const shared = (a, b) => [...WORDS.get(a)].filter((w) => WORDS.get(b).has(w)).length;
const shown = new Map(); // how often each post is already in another post's box
function relatedTo(p, n = 3) {
  const pinned = String(p.related || '').split(',').map((s) => bySlug.get(s.trim())).filter((x) => x && x !== p && x.section === p.section);
  const score = (x) => (p.topic && x.topic === p.topic ? 100 : 0) + (x.project === p.project ? 10 : 0) + shared(p, x) - (POPULAR.has(x.slug) ? 0 : 2 * (shown.get(x) || 0));
  const rest = posts.filter((x) => x !== p && x.section === p.section && !pinned.includes(x)).sort((a, b) => score(b) - score(a) || b.date.localeCompare(a.date));
  const picked = [...pinned, ...rest].slice(0, n);
  for (const x of picked) shown.set(x, (shown.get(x) || 0) + 1);
  return picked;
}

// og:image and the Article image are always the same picture, with its real size: share_image, else the post's
// image, else its project's card (else the studio's).
function shareOf(p) {
  const own = p.share_image ? [p.share_image, p.share_image_alt] : p.image ? [p.image, p.image_alt] : null;
  if (!own) return config.projects[p.project]?.shareImage || config.shareImage;
  const size = imageSize(own[0]);
  if (!size) throw new Error(`${p.file}: ${own[0]} isn't a PNG, JPEG, GIF or WebP in site/`);
  return { url: own[0], width: size.width, height: size.height, alt: own[1] || p.title };
}

// One line in the closing box to the post's topic in its project's user guide (guide_topic: a key of
// config.projects.<project>.guide.topics).
function guideLink(p, proj) {
  const g = proj.guide;
  if (!p.guide_topic || !g) return '';
  const label = g.topics?.[p.guide_topic];
  if (!label) throw new Error(`${p.file}: guide_topic "${p.guide_topic}" isn't one of: ${Object.keys(g.topics || {}).join(', ')}`);
  return `<p class="guide-link"><a href="${esc(g.path)}#${esc(p.guide_topic)}">${esc(label)}, step by step, in the ${esc(proj.name)} user guide</a></p>`;
}

// ---------- one page per post ----------
for (const p of posts) {
  const proj = project(p);
  const ct = ctName(p.slug);
  const S = sec(p);
  const more = relatedTo(p);
  const share = shareOf(p);
  const quick = p.quick_answer
    ? `<section class="quick-answer" aria-labelledby="qa"><h2 id="qa">Quick answer</h2><p>${esc(p.quick_answer)}</p>${p.kind === 'guide' && proj.primary ? `<p class="quick-cta">${esc(proj.name)} is ours. ${cta(proj, 'primary', `web_j_${ct}`, 'text-link')}</p>` : ''}</section>`
    : '';
  // At the end: the store badges with the tour beside them, for an app in the stores; otherwise the project's buttons.
  const endActions = proj.stores
    ? storeBadges(proj, cta(proj, 'secondary', `web_jb2_${ct}`, 'button ghost'))
    : `<div class="actions-left">${cta(proj, 'primary', `web_jb_${ct}`, 'button')}${cta(proj, 'secondary', `web_jb2_${ct}`, 'button ghost')}</div>`;
  const ctaBlock = `<aside class="post-cta" aria-labelledby="post-cta-title"><h2 id="post-cta-title">${esc(p.cta_title || 'About ' + proj.name)}</h2><p>${esc(p.cta_text || proj.about)}</p>${guideLink(p, proj)}${endActions}${ratingLine(proj)}</aside>`;
  const body = `    <article class="wrap post">
      <nav class="crumbs" aria-label="Breadcrumb"><a href="/">Home</a> <span aria-hidden="true">›</span> <a href="${S.path}">${S.name}</a> <span aria-hidden="true">›</span> <a href="${esc(proj.page)}">${esc(proj.name)}</a> <span aria-hidden="true">›</span> ${kindName(p)}</nav>
      <p class="eyebrow project-${p.project}">${meta(p)}</p>
      <h1>${esc(p.title)}</h1>
      ${p.description ? `<p class="lede">${esc(p.description)}</p>` : ''}
      <p class="byline">${byline(p)}</p>
      ${storeBadges(proj)}
      ${quick}
      ${figure(p)}
      <div class="post-body">
${p.html}
      </div>
      ${ctaBlock}
      ${proj.note ? `<aside class="note" aria-label="About this post"><p>${proj.note}</p></aside>` : ''}
      ${more.length ? `<section class="journal-more" aria-labelledby="more"><h2 id="more">${S.more}</h2><div class="journal-grid">${more.map((x) => card(x)).join('')}</div></section>` : ''}
    </article>`;
  const ld = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Article',
        headline: p.title,
        description: p.description,
        datePublished: p.date,
        dateModified: p.updated,
        author: authorLd,
        publisher: publisherLd,
        // The same picture as the post's link preview (shareOf).
        image: abs(share.url),
        mainEntityOfPage: SITE + p.url,
        articleSection: kindName(p),
        wordCount: p.words,
      },
      crumbs([
        ['Creatio Aura', '/'],
        [S.name, S.path],
        [p.title, null],
      ]),
      ...(p.faq.length ? [{ '@type': 'FAQPage', mainEntity: p.faq.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })) }] : []),
    ],
  };
  const dir = join(OUT, p.section, p.slug);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'index.html'), page({ title: branded(p.title), description: p.description, canonical: SITE + p.url, ogType: 'article', jsonld: ld, body, current: p.section, image: share, appId: appStoreIdOf(proj) }));
  // News posts were in the Journal until 12 Dec 2026: their old address forwards to the new one. No noindex since
  // 2026-12-30 (website scrub: Google still showed two of the old addresses), so Google can follow the 0-second
  // refresh, which it treats as a redirect, and the canonical on to /news/. These pages are never in the sitemap (it
  // lists p.url, the /news/ address).
  if (p.section !== 'journal') {
    const old = join(OUT, 'journal', p.slug);
    mkdirSync(old, { recursive: true });
    writeFileSync(
      join(old, 'index.html'),
      `<!doctype html>\n<html lang="en">\n<head>\n  <meta charset="utf-8">\n  <meta name="viewport" content="width=device-width, initial-scale=1">\n  <title>${esc(branded(p.title))}</title>\n  <link rel="canonical" href="${SITE}${p.url}">\n  <meta http-equiv="refresh" content="0; url=${p.url}">\n</head>\n<body>\n  <p>This post is now in News: <a href="${p.url}">${esc(p.title)}</a>.</p>\n</body>\n</html>\n`
    );
  }
}

// ---------- the Journal and News: up to two featured posts on top (newest first), then everything else by month ----------
// Two since 2026-11-09 (Andrew), so both "in testing" posts, Effugium Aura's and Ignis Aura's, stay on top for now.
// Since 2026-12-23 (Andrew, card x07 A) News shows the 1.0 post and the Trim post (11 Dec): the newest two flagged.
const FEATURED_MAX = 2;
// The app in the stores, whose badges the lists show at their top and bottom too (Andrew, 2026-12-17: "beginning and
// end of every journal/guide should always include the official apple and google play badges ... and they should def
// have the campaign tracking info"). The store links pass below gives each list its own campaign name.
const storeProj = Object.values(config.projects).find((x) => x.stores && (x.stores.appStore || x.stores.googlePlay));
const listBadges = (where) => (storeProj ? `<div class="journal-get journal-get-${where}"><p class="journal-get-label">Get ${esc(storeProj.name)}</p>${storeBadges(storeProj)}</div>` : '');
for (const [key, S] of Object.entries(SECTIONS)) {
  const list = posts.filter((p) => p.section === key);
  const featured = list.filter((p) => p.featured).slice(0, FEATURED_MAX);
  const rest = list.filter((p) => !featured.includes(p));
  const months = [];
  for (const p of rest) {
    const m = monthOf(p.date);
    if (!months.length || months[months.length - 1].name !== m) months.push({ name: m, posts: [] });
    months[months.length - 1].posts.push(p);
  }
  const other = key === 'news' ? '<a href="/journal/">Guides are in the Journal</a>' : '<a href="/news/">News is on its own page</a>';
  const indexBody = `    <div class="wrap journal">
      <div class="journal-head">
        <h1>${S.name}</h1>
        <p class="lede">${S.lede} <a href="${S.path}feed.xml">Follow by RSS</a> · ${other}</p>
        ${listBadges('top')}
      </div>
${featured
  .map(
    // The featured title is an h2: it comes before the months, straight under the page's h1. Its picture is part of
    // the link, so it has no words of its own (alt=""); the post's page describes it.
    (f) => {
      const id = said('featured', f);
      return `      <a class="journal-featured" href="${f.url}" aria-describedby="${id('tag')} ${id('summary')} ${id('date')}">${f.image ? `<img src="${esc(f.image)}" alt=""${f.image_position ? ` style="object-position: ${esc(f.image_position)}"` : ''}>` : ''}<div class="journal-featured-text">${tagOf(f, id('tag'), `Featured · ${meta(f)}`)}<h2 class="journal-title">${esc(f.title)}</h2>${summaryOf(f, id('summary'))}<span class="journal-date" id="${id('date')}" aria-hidden="true">${longDate(f.date)} · ${f.minutes} min read · By ${esc(config.author.name)}</span></div></a>`;
    }
  )
  .join('\n')}
${months
  .map(
    (m, i) => `      <section class="journal-month" aria-labelledby="m${i}"><h2 id="m${i}">${m.name}</h2>
${m.posts.map((p) => {
  const id = said('row', p);
  return `        <a class="journal-row" href="${p.url}" aria-describedby="${id('date')} ${id('tag')} ${id('summary')}"><time id="${id('date')}" datetime="${p.date}" aria-hidden="true">${shortDate(p.date)}</time><div>${tagOf(p, id('tag'), `${meta(p)} · ${p.minutes} min`)}<h3 class="journal-title">${esc(p.title)}</h3>${summaryOf(p, id('summary'))}</div></a>`;
}).join('\n')}
      </section>`
  )
  .join('\n')}
${list.length ? '' : '      <p class="journal-empty">The first posts are on their way.</p>'}
      ${listBadges('end')}
    </div>`;
  const indexLd = {
    '@context': 'https://schema.org',
    '@graph': [
      { '@type': 'CollectionPage', name: S.name, description: S.about, url: SITE + S.path },
      { '@type': 'ItemList', itemListElement: list.map((p, i) => ({ '@type': 'ListItem', position: i + 1, url: SITE + p.url, name: p.title })) },
      crumbs([
        ['Creatio Aura', '/'],
        [S.name, null],
      ]),
    ],
  };
  mkdirSync(join(OUT, key), { recursive: true });
  writeFileSync(join(OUT, key, 'index.html'), page({ title: S.title, description: S.about, canonical: SITE + S.path, ogType: 'website', jsonld: indexLd, body: indexBody, current: key, appId: config.storeLinks?.appStoreId || null }));

  // ---------- RSS ----------
  const feed = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel>
    <title>${S.feedTitle}</title>
    <link>${SITE}${S.path}</link>
    <description>${S.about}</description>
    <language>en</language>
    <atom:link href="${SITE}${S.path}feed.xml" rel="self" type="application/rss+xml"/>
${list
  .slice(0, 50)
  .map(
    (p) => `    <item>
      <title>${esc(p.title)}</title>
      <link>${SITE}${p.url}</link>
      <guid isPermaLink="true">${SITE}${p.url}</guid>
      <pubDate>${rfc822(p.date)}</pubDate>
      <dc:creator>${esc(config.author.name)}</dc:creator>
      <category>${esc(kindName(p))}</category>
      <description>${esc(p.summary)}</description>
    </item>`
  )
  .join('\n')}
  </channel>
</rss>
`;
  writeFileSync(join(OUT, key, 'feed.xml'), feed);
}

// ---------- the "From the journal" spots ----------
// Each project page's (<!-- journal:<project> --> in its page) shows that project's newest three posts. The home
// page's (<!-- journal:home -->, 2026-11-12) shows the newest three of any project: it's the page search engines
// trust most, so a new post is found from there sooner.
const strip = (list) =>
  list.length
    ? `<section class="wrap journal-strip" aria-labelledby="from-journal"><div class="journal-strip-head"><h2 id="from-journal">From the journal</h2><a href="/journal/">All posts</a></div><div class="journal-grid">${list.map((p) => card(p)).join('')}</div></section>`
    : '';
const spotDates = {}; // page → the newest date among the posts its spot shows (for the sitemap below)
const spots = [['home', '/', posts.slice(0, 3)], ...Object.entries(config.projects).map(([key, proj]) => [key, proj.page, posts.filter((p) => p.project === key).slice(0, 3)])];
for (const [key, pagePath, list] of spots) {
  const file = join(OUT, pagePath.replace(/^\//, ''), 'index.html');
  if (!existsSync(file)) continue;
  const html = readFileSync(file, 'utf8');
  const marker = `<!-- journal:${key} -->`;
  if (!html.includes(marker)) continue;
  writeFileSync(file, html.replace(marker, strip(list)));
  if (list.length) spotDates[pagePath] = list.map((p) => p.updated).sort().at(-1);
}

// ---------- llms.txt ----------
// /llms.txt (website SEO plan, Dec 2026): the studio line and the studio's own pages (studioPages), then for each
// project in config.llmsTxt its about, its facts line (facts.<project>), its main pages and every post with its
// summary. Google ignores it; other AI tools may read it.
if (config.llmsTxt) {
  const L = config.llmsTxt;
  const item = (name, url, about) => `- [${name}](${SITE}${url})${about ? `: ${about}` : ''}`;
  const lines = [`# ${config.publisher.name}`, '', `> ${config.projects.studio.about}`, ''];
  if (L.studioPages?.length) lines.push(...L.studioPages.map(([n, u, a]) => item(n, u, a)), '');
  for (const k of L.projects) {
    const pr = config.projects[k];
    lines.push(`## ${pr.name}`, '', pr.about, '', ...(L.facts?.[k] ? [L.facts[k], ''] : []), ...L.pages.map(([n, u, a]) => item(n, u, a)), '');
    for (const key of Object.keys(SECTIONS)) {
      const list = posts.filter((p) => p.section === key && p.project === k);
      if (list.length) lines.push(`### ${SECTIONS[key].name}`, '', ...list.map((p) => item(p.title, p.url, p.summary)), '');
    }
  }
  writeFileSync(join(OUT, 'llms.txt'), lines.join('\n'));
}

// ---------- sitemap ----------
// The Journal's pages go at the end. Each page's lastmod is the latest of (website SEO plan, Dec 2026): its own date
// in site/sitemap.xml; for a page with a spot, the newest post in it; and the last commit that changed its file. A
// post's is the latest of its updated: and its file's last commit. Commits with [no lastmod] in their message don't
// count (for a sweep that changes nothing people read). A shallow clone (CI's checks) uses the written dates only,
// since every file there would look new. The date on show, and dateModified, stay on updated:.
const fullHistory = (() => {
  try {
    return execFileSync('git', ['-C', ROOT, 'rev-parse', '--is-shallow-repository'], { encoding: 'utf8' }).trim() === 'false';
  } catch {
    return false;
  }
})();
const gitDay = (rel) => {
  if (!fullHistory) return '';
  try {
    return execFileSync('git', ['-C', ROOT, 'log', '-1', '--format=%cs', '--invert-grep', '--fixed-strings', '--grep=[no lastmod]', '--', rel], { encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
};
const latest = (...days) => days.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '')).sort().at(-1);
const smPath = join(OUT, 'sitemap.xml');
if (existsSync(smPath)) {
  const today = new Date().toISOString().slice(0, 10);
  const newestOf = (key) => posts.filter((p) => p.section === key).map((p) => p.updated).sort().at(-1) || today;
  const urls = [...Object.entries(SECTIONS).map(([key, S]) => `  <url><loc>${SITE}${S.path}</loc><lastmod>${newestOf(key)}</lastmod></url>`), ...posts.map((p) => `  <url><loc>${SITE}${p.url}</loc><lastmod>${latest(p.updated, gitDay(`journal/posts/${p.file}`))}</lastmod></url>`)];
  const sm = readFileSync(smPath, 'utf8')
    .replace(/<url><loc>([^<]+)<\/loc><lastmod>([^<]+)<\/lastmod><\/url>/g, (all, loc, mod) => {
      const path = loc.replace(SITE, '');
      const best = latest(mod, spotDates[path], gitDay(`site${path}index.html`));
      return best && best !== mod ? `<url><loc>${loc}</loc><lastmod>${best}</lastmod></url>` : all;
    })
    .replace('</urlset>', `  <!-- The Journal and News, added by tools/journal/build.mjs -->\n${urls.join('\n')}\n</urlset>`);
  writeFileSync(smPath, sm);
}

// ---------- large picture previews ----------
// Every page search engines may show lets them show its picture large, as Google Discover and image results
// need (2026-11-12). A page that already says what robots may do (the noindex ones) keeps its own.
for (const rel of readdirSync(OUT, { recursive: true })) {
  if (!rel.endsWith('.html')) continue;
  const file = join(OUT, rel);
  const html = readFileSync(file, 'utf8');
  if (/<meta\s+name="robots"/i.test(html)) continue;
  const withPreview = html.replace(/<meta name="viewport"[^>]*>/, (m) => `${m}\n  <meta name="robots" content="max-image-preview:large">`);
  if (withPreview === html) throw new Error(`${rel} has no viewport line to put the robots line after`);
  writeFileSync(file, withPreview);
}

const STORE_CFG = config.storeLinks || {};
// ---------- QR codes beside the store badges ----------
// Andrew, 2026-12-18 (mockups notes/1.0.4/mocks-qr, his pick A, then "it would also be displayed along all the other
// badges on computers where we have them"): beside every set of store badges, a QR code to scan with a phone. It opens
// /effugium/get/?c=<campaign>, which sends an iPhone or iPad to the App Store and an Android phone to Google Play, each
// with the page it was scanned from as the campaign name (qr_<page>, the page's own web_<page> with qr_ in front of
// it), so App Store Connect and Play Console count scans by page. Shown on computers only (styles.css "Store QR").
const qrcode = createRequire(import.meta.url)('./vendor/qrcode.cjs');
const QR_DIR = join(OUT, 'images', 'qr');
const qrMade = new Set();
// The code as an SVG: dark squares on a light tile (cameras read dark on light best), 3 modules of quiet room, and the
// middle left clear for the app's icon (laid over it in the page). High error correction reads it with the middle gone.
function qrSvg(text) {
  const q = qrcode(0, 'H');
  q.addData(text);
  q.make();
  const n = q.getModuleCount(), m = 3, size = n + m * 2;
  let hole = Math.round(n * 0.24); if (hole % 2 !== n % 2) hole++;
  const lo = (n - hole) / 2, hi = lo + hole;
  let d = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    if (!q.isDark(r, c) || (r >= lo && r < hi && c >= lo && c < hi)) continue;
    d += `M${c + m} ${r + m}h1v1h-1z`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><rect width="${size}" height="${size}" rx="2" fill="#fbf6ee"/><path fill="#1a1530" d="${d}"/></svg>\n`;
}
const qrCampaign = (ct) => `qr_${ct.replace(/^web_/, '')}`.slice(0, 30);
function qrBlock(ct) {
  const name = qrCampaign(ct);
  if (!qrMade.has(name)) {
    mkdirSync(QR_DIR, { recursive: true });
    writeFileSync(join(QR_DIR, `${name}.svg`), qrSvg(`${SITE}/effugium/get/?c=${name}`));
    qrMade.add(name);
  }
  return `<div class="store-qr"><span class="store-qr-code"><img src="/images/qr/${name}.svg" alt="QR code: scan it with your phone's camera to get Effugium Aura" width="224" height="224"><img class="store-qr-icon" src="/images/effugium-icon.png" alt="" width="48" height="48"></span><span class="store-qr-text"><b>Scan with your phone's camera</b><small>It opens Effugium Aura in the App Store or on Google Play, whichever your phone uses.</small></span></div>`;
}
// The page the codes open: straight on to the phone's own store; anything else (or no JavaScript) sees both badges.
{
  const id = STORE_CFG.appStoreId, pt = STORE_CFG.appStorePt || '', play = STORE_CFG.playId, src = STORE_CFG.utmSource || 'creatio-aura.com';
  const page = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Get Effugium Aura · Creatio Aura</title>
  <meta name="robots" content="noindex">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="stylesheet" href="/styles.css?v=2026-12-18-2">
  <script>
  (function () {
    var c = (new URLSearchParams(location.search).get('c') || 'qr').replace(/[^a-z0-9_]/gi, '').slice(0, 30) || 'qr';
    var ua = navigator.userAgent;
    var ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
    var android = /Android/.test(ua);
    var apple = 'https://apps.apple.com/app/apple-store/id${id}?' + (${JSON.stringify(pt)} ? 'pt=' + ${JSON.stringify(pt)} + '&ct=' + c + '&' : '') + 'mt=8';
    var tags = 'utm_source=${src}&utm_medium=qr&utm_campaign=' + c;
    var google = 'https://play.google.com/store/apps/details?id=${play}&' + tags + '&referrer=' + encodeURIComponent(tags);
    if (ios) location.replace(apple);
    else if (android) location.replace(google);
    window.storeLinks = { apple: apple, google: google };
  })();
  </script>
</head>
<body>
  <main class="wrap project-hero" style="padding-top:48px">
    <div style="display:flex;flex-direction:column;gap:22px">
      <h1 class="project-title effugium">Effugium Aura</h1>
      <p class="tagline">Opening your phone's store…</p>
      <p>If nothing happens, pick your store:</p>
      <div class="actions-left store-badges" data-qr="no"><a class="store-badge app-store" href="https://apps.apple.com/app/id${id}"><img src="/images/badges/app-store.svg" alt="Download on the App Store" width="120" height="40"></a><a class="store-badge google-play" href="https://play.google.com/store/apps/details?id=${play}"><img src="/images/badges/google-play.png" alt="Get it on Google Play" width="646" height="250"></a></div>
      <p><a href="/effugium/">More about Effugium Aura</a></p>
    </div>
  </main>
  <script>
  if (window.storeLinks) {
    document.querySelector('.store-badge.app-store').href = window.storeLinks.apple;
    document.querySelector('.store-badge.google-play').href = window.storeLinks.google;
  }
  </script>
</body>
</html>
`;
  mkdirSync(join(OUT, 'effugium', 'get'), { recursive: true });
  writeFileSync(join(OUT, 'effugium', 'get', 'index.html'), page);
}

// ---------- store links and visit counts ----------
// Andrew, 2026-12-09: "do it 1 and 2". (1) Every App Store and Google Play link on the site gets the page it's on as
// a campaign name, so App Store Connect (pt + ct) and Play Console (utm_source + utm_campaign) show which page sent
// each store visit, download and purchase. Apple's tags need our provider token (config.storeLinks.appStorePt); until
// it's set, App Store links stay plain. (2) Cloudflare Web Analytics counts visits per page with no cookies
// (config.webAnalytics.cloudflareToken; nothing is added until it's set). The privacy page says both.
const STORE = config.storeLinks || {};
const CF = config.webAnalytics?.cloudflareToken;
const campaignFor = (rel) => {
  const path = rel.replace(/\\/g, '/').replace(/(^|\/)index\.html$/, '').replace(/\.html$/, '').replace(/\/$/, '');
  const name = !path ? 'web_home'
    : path.startsWith('journal/') ? `web_j_${path.slice(8)}`
    : path.startsWith('news/') ? `web_n_${path.slice(5)}`
    : path === 'effugium/testers' ? 'web_testers'
    : `web_${path}`;
  return shortCampaign(name.replace(/[^a-z0-9]+/gi, '_').toLowerCase());
};
// Apple reports a web campaign only if its name is 30 characters or fewer (website SEO plan, decision D10, Andrew
// 2026-12-14: yes). A longer one is cut at its last whole word under 30, so App Store Connect shows readable words.
function shortCampaign(name) {
  if (name.length <= 30) return name;
  const cut = name.slice(0, 31);
  const end = cut.lastIndexOf('_');
  return (end > 6 ? cut.slice(0, end) : name.slice(0, 30)).replace(/_+$/, '');
}
const campaignsSeen = new Map(); // campaign name -> page, so two pages never share one
const appStoreRe = STORE.appStoreId ? new RegExp(`href="https://apps\\.apple\\.com/app/id${STORE.appStoreId}"`, 'g') : null;
const playRe = STORE.playId ? new RegExp(`href="https://play\\.google\\.com/store/apps/details\\?id=${STORE.playId.replace(/\./g, '\\.')}"`, 'g') : null;
// Taps on our store badges and links (Andrew, 2026-12-31: "yes we need to start tracking badge clicks"). The links still
// go straight to the stores; as one is tapped (or middle-clicked), the page sends its campaign name, the store, and
// badge or link to the sign-up service (config.storeLinks.tapService; worker/src/badges.ts), which adds 1 to that
// day's count and keeps nothing else. A text body, so no preflight; sendBeacon survives the page closing. Only our own
// app's links count: the compare pages link to other apps too.
const TAPS = STORE.tapService || '';
const ourAppleRe = STORE.appStoreId ? new RegExp(`apps\\.apple\\.com/app/(?:apple-store/)?id${STORE.appStoreId}`) : null;
const ourPlayRe = STORE.playId ? new RegExp(`play\\.google\\.com/store/apps/details\\?id=${STORE.playId.replace(/\./g, '\\.')}(?:&|$)`) : null;
const tapScript = (ct) => !TAPS || !ourAppleRe || !ourPlayRe ? '' : `<script data-store-taps>/* Store taps: this page, the store, badge or link. No cookies, nothing about you (see /privacy/). */(function(){var u=${JSON.stringify(TAPS)},c=${JSON.stringify(ct)},A=${JSON.stringify(ourAppleRe.source)},P=${JSON.stringify(ourPlayRe.source)};function t(e){if(e.type==="auxclick"&&e.button!==1)return;var a=e.target&&e.target.closest?e.target.closest("a[href]"):null;if(!a)return;var h=a.href||"",s=new RegExp(A).test(h)?"appstore":new RegExp(P).test(h)?"play":"";if(!s)return;var b=JSON.stringify({c:c,s:s,p:/(^|\\s)store-badge(\\s|$)/.test(a.className)?"badge":"link"});try{if(!(navigator.sendBeacon&&navigator.sendBeacon(u,b)))fetch(u,{method:"POST",body:b,keepalive:true,mode:"no-cors"})}catch(_){}}document.addEventListener("click",t,true);document.addEventListener("auxclick",t,true)})();</script>\n`;
const beacon = CF ? `<!-- Cloudflare Web Analytics --><script type="module" src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='${JSON.stringify({ token: CF })}'></script>\n` : '';
for (const rel of readdirSync(OUT, { recursive: true })) {
  if (!rel.endsWith('.html')) continue;
  const file = join(OUT, rel);
  const html = readFileSync(file, 'utf8');
  const ct = campaignFor(rel);
  if (/(apps\.apple\.com|play\.google\.com)/.test(html)) {
    if (campaignsSeen.has(ct)) throw new Error(`${rel} and ${campaignsSeen.get(ct)} would share the campaign name ${ct}: shorten one slug`);
    campaignsSeen.set(ct, rel);
  }
  let out = html;
  // A QR code after each set of store badges (above), except on the page the codes open.
  if (STORE_CFG.appStoreId && rel.replace(/\\/g, '/') !== 'effugium/get/index.html') {
    out = out.replace(/(<div class="[^"]*\bstore-badges\b[^"]*"(?![^>]*data-qr="no")[^>]*>[\s\S]*?<\/div>)(?!<div class="store-qr")/g, (m) => m + qrBlock(ct));
  }
  // Every local picture gets its real width and height (website SEO plan, Dec 2026), so the page keeps its room
  // before it arrives. CSS sets the size on show; these give the shape.
  out = out.replace(/<img (?![^>]*\bwidth=)([^>]*?)src="(\/[^"]+\.(?:jpe?g|png|gif|webp))"/g, (m, pre, src) => {
    const size = imageSize(src);
    return size ? `<img ${pre}src="${src}" width="${size.width}" height="${size.height}"` : m;
  });
  if (appStoreRe && STORE.appStorePt) {
    out = out.replace(appStoreRe, `href="https://apps.apple.com/app/apple-store/id${STORE.appStoreId}?pt=${encodeURIComponent(STORE.appStorePt)}&amp;ct=${ct}&amp;mt=8"`);
  }
  if (playRe) {
    // Both forms Google reads: plain utm_ parameters (Play Console's store listing reports) and the install referrer.
    const source = STORE.utmSource || 'creatio-aura.com';
    const ref = encodeURIComponent(`utm_source=${source}&utm_medium=website&utm_campaign=${ct}`);
    out = out.replace(playRe, `href="https://play.google.com/store/apps/details?id=${STORE.playId}&amp;utm_source=${encodeURIComponent(source)}&amp;utm_medium=website&amp;utm_campaign=${ct}&amp;referrer=${ref}"`);
  }
  const taps = tapScript(ct);
  if (taps && !out.includes('data-store-taps') && ((ourAppleRe && ourAppleRe.test(out)) || (ourPlayRe && ourPlayRe.test(out)))) {
    if (!/<\/body>/i.test(out)) throw new Error(`${rel} has no </body> to put the store tap counter before`);
    out = out.replace(/<\/body>/i, `${taps}</body>`);
  }
  if (beacon && !out.includes('static.cloudflareinsights.com')) {
    if (!/<\/body>/i.test(out)) throw new Error(`${rel} has no </body> to put the visit counter before`);
    out = out.replace(/<\/body>/i, `${beacon}</body>`);
  }
  if (out !== html) writeFileSync(file, out);
}

// Every post of an app in the stores, and the Journal and News lists, must carry both official badges at the top and
// again at the end, each with its campaign name (ct for Apple, utm_campaign + referrer for Google Play). A page that
// doesn't stops the build, so no post can go out without them (Andrew, 2026-12-17).
{
  const tracked = (html) => {
    const apple = [...html.matchAll(/class="store-badge app-store" href="([^"]*)"/g)].map((m) => ({ at: m.index, ok: /[?&](amp;)?ct=web_/.test(m[1]) }));
    const play = [...html.matchAll(/class="store-badge google-play" href="([^"]*)"/g)].map((m) => ({ at: m.index, ok: /utm_campaign=web_/.test(m[1]) && /referrer=/.test(m[1]) }));
    return { apple, play };
  };
  const bad = [];
  const need = (rel, html, topBefore, endAfter) => {
    const { apple, play } = tracked(html);
    for (const [name, list] of [['App Store', apple], ['Google Play', play]]) {
      if (list.length < 2) { bad.push(`${rel}: ${list.length} ${name} badge(s), needs one at the top and one at the end`); continue; }
      if (list.some((x) => !x.ok)) bad.push(`${rel}: a ${name} badge without its campaign name`);
      const top = html.indexOf(topBefore), end = html.indexOf(endAfter);
      if (top >= 0 && !(list[0].at < top)) bad.push(`${rel}: no ${name} badge at the top`);
      if (end >= 0 && !(list[list.length - 1].at > end)) bad.push(`${rel}: no ${name} badge at the end`);
    }
  };
  for (const p of posts) {
    if (!project(p).stores) continue;
    const rel = p.url.replace(/^\//, '') + 'index.html';
    need(rel, readFileSync(join(OUT, rel), 'utf8'), '<div class="post-body">', '<div class="post-body">');
  }
  if (storeProj) for (const S of Object.values(SECTIONS)) {
    const rel = S.path.replace(/^\//, '') + 'index.html';
    need(rel, readFileSync(join(OUT, rel), 'utf8'), '<section class="journal-month"', '</section>');
  }
  if (bad.length) throw new Error(`Store badges missing or untracked:\n  ${bad.join('\n  ')}`);
}

// ---------- One header on every page, with breadcrumbs (Andrew, 2026-12-17) ----------
// His asks: the same header everywhere, always showing every option, and breadcrumbs under it on every page but the
// home page. Each page's own header (or none) is swapped for this one here, at build time, so there's one source.
{
  const NAMES = { effugium: 'Effugium Aura', backtick: 'BackTick', ignis: 'Ignis Aura', secessio: 'Secessio Aura', 'familia-arbor': 'Familia Arbor Aura', guide: 'User guide', testers: 'Testers', journal: 'Journal', news: 'News', privacy: 'Privacy', terms: 'Terms', support: 'Support', beta: 'Beta', waitlist: 'Waiting list', 'ignis-aura-web': 'Ignis Aura on the web', 'sign-in': 'Sign in', compare: 'Compare', 'white-noise-lite': 'White Noise Lite', 'rain-rain': 'Rain Rain', bettersleep: 'BetterSleep', calm: 'Calm', endel: 'Endel', 'hatch-sleep': 'Hatch Sleep', mynoise: 'myNoise', 'dark-noise': 'Dark Noise', atmosphere: 'Atmosphere', 'background-sounds': 'Background Sounds', ai: 'How we use AI' };
  const homeHtml = readFileSync(join(OUT, 'index.html'), 'utf8');
  const logo = (homeHtml.match(/<a class="brand" href="\/">\s*(<svg[\s\S]*?<\/svg>)/) || [])[1] || '';
  // Effugium Aura, its User guide and Compare are always in view (Andrew, 2026-12-17: "I am having trouble finding
  // things"; the guide had lost its only link when this header replaced the Effugium page's own).
  const NAV = [['/#projects', 'Projects'], ['/effugium/', 'Effugium Aura'], ['/effugium/guide/', 'User guide'], ['/compare/', 'Compare'], ['/journal/', 'Journal'], ['/news/', 'News'], ['/#about', 'About'], ['/#contact', 'Contact']];
  // The current section is the longest item the page's path starts with (so the guide marks User guide, not Effugium Aura).
  const currentOf = (path) => NAV.map(([u]) => u).filter((u) => !u.startsWith('/#') && path.startsWith(u)).sort((a, b) => b.length - a.length)[0];
  const header = (path) => `<header class="ca-head"><div class="ca-head-in"><a class="ca-brand" href="/">${logo}<span>Creatio Aura</span></a><nav class="ca-nav" aria-label="Main">${NAV.map(([u, n]) => `<a href="${u}"${u === currentOf(path) ? ' aria-current="page"' : ''}>${n}</a>`).join('')}</nav></div></header>`;
  const titleOf = (html) => esc(((html.match(/<title>([^<]*)<\/title>/) || [])[1] || '').split(' · ')[0].trim());
  const crumbItems = (path, html) => {
    const segs = path.split('/').filter(Boolean);
    const items = [['/', 'Home']];
    segs.forEach((seg, i) => {
      const url = '/' + segs.slice(0, i + 1).join('/') + '/';
      const last = i === segs.length - 1;
      const name = NAMES[seg] || (last ? titleOf(html) : seg);
      items.push([last || !existsSync(join(OUT, url, 'index.html')) ? null : url, name]);
    });
    return items;
  };
  const crumbsNav = (items) => `<nav class="ca-crumbs" aria-label="Breadcrumb"><ol>${items.map(([u, n], i) => `<li>${u && i < items.length - 1 ? `<a href="${u}">${n}</a>` : `<span${i === items.length - 1 ? ' aria-current="page"' : ''}>${n}</span>`}</li>`).join('')}</ol></nav>`;
  // The same trail as markup for search (website scrub, 2026-12-30), on a page that shows it and has none of its own
  // (the posts and the Journal and News lists carry theirs), is indexed and isn't a forward: plain-text names, Home as
  // "Creatio Aura" as in the posts' markup, and a step with no page of its own (/terms/) left out, since every step
  // but the last needs an address; the last step is then named by the page's title ("Effugium Aura Terms of Use").
  const plain = (s) => { let t = String(s); for (let k = 0; k < 2; k++) t = t.replace(/&(amp|lt|gt|quot|#39|#(\d+));/g, (m, e, n) => (n ? String.fromCharCode(+n) : { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" }[e])); return t; };
  const crumbsLd = (items, html) => {
    const kept = items.filter(([u], i) => u || i === items.length - 1);
    const steps = kept.map(([u, n], i) => [i === 0 ? 'Creatio Aura' : plain(i === kept.length - 1 && kept.length < items.length ? titleOf(html) || n : n), u]);
    const ld = { '@context': 'https://schema.org', ...crumbs(steps) };
    return `<script type="application/ld+json">\n${JSON.stringify(ld, null, 2)}\n</script>\n`;
  };
  const SKIP = new Set(['ignis-aura-web/index.html']); // the web app itself
  for (const rel of readdirSync(OUT, { recursive: true })) {
    if (!String(rel).endsWith('.html') || SKIP.has(String(rel))) continue;
    const file = join(OUT, String(rel));
    let html = readFileSync(file, 'utf8');
    if (!/<body[\s>]/.test(html) || html.includes('class="ca-head"')) continue;
    const path = '/' + String(rel).replace(/index\.html$/, '').replace(/\\/g, '/');
    const isPost = html.includes('class="crumbs"') && /^\/(journal|news)\/[^/]+\/$/.test(path);
    const items = path === '/' || path === '/404.html' || isPost ? null : crumbItems(path, html);
    const block = header(path) + (items ? crumbsNav(items) : '');
    const wantsLd = items && !html.includes('BreadcrumbList') && !/<meta\s+name="robots"[^>]*noindex/i.test(html) && !/<meta\s+http-equiv="refresh"/i.test(html);
    if (/<header class="wrap site-header">[\s\S]*?<\/header>/.test(html)) html = html.replace(/<header class="wrap site-header">[\s\S]*?<\/header>/, block);
    else html = html.replace(/(<body[^>]*>\s*(?:<a class="skip"[^>]*>[^<]*<\/a>\s*)?)/, `$1${block}\n`);
    html = html.replace('</head>', () => `<link rel="stylesheet" href="/site-header.css?v=2026-12-17">\n${wantsLd ? crumbsLd(items, html) : ''}</head>`);
    writeFileSync(file, html);
  }
}

console.log(`Journal and News: ${posts.length} post(s) built into ${OUT}${withDrafts ? ' (drafts included)' : ''}`);
