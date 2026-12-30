// Effugium Aura compared with other sleep sound apps (Andrew, 2026-12-17: "do it now"). Writes the static pages
// site/compare/index.html and site/compare/<app>/index.html from compare-data.json. Run it after changing the data,
// then commit what it writes; the Journal build adds the header, breadcrumbs and store-link campaign names.
//
// His rules for these pages: plain text, no other app's icon, logo, screenshots or colours; every fact about another
// app from its own App Store page, linked and dated; a feature its page doesn't mention shows "–" ("Not on its
// listing"), never "No"; their prices as large as ours; our Lifetime price says $60 until 31 January, then $80.
//
//   node tools/compare/make.mjs
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SITE = join(HERE, '..', '..', 'site');
const D = JSON.parse(readFileSync(join(HERE, 'compare-data.json'), 'utf8'));
// Since 2.0.0, Pro Monthly can start with a free week (Andrew, 23 Dec 2026), so our own lines must never again say
// there's no trial (tools/journal/check.mjs stops the same words in posts). The other apps' lines aren't checked.
const NO_TRIAL = /\bno (free )?trial (that|to)\b|\bno free trial\b|\btrial to (forget|remember)\b/i;
for (const line of [...D.ourPrice.flat(2), ...D.complaints.map(([, ours]) => ours)])
  if (NO_TRIAL.test(String(line))) throw new Error(`compare: "${line}" says there's no free trial, but Pro Monthly can start with a free week`);
// "an Endel alternative", "a Calm alternative"; "Background Sounds' details".
const an = (name) => (/^[aeiou]/i.test(name) ? 'an ' : 'a ') + name;
const poss = (name) => name + (/s$/.test(name) ? "'" : "'s");
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// A <title> (and og:title) gets " · Creatio Aura" only while the whole stays within 60 characters, where search results
// start cutting titles off; a longer one goes alone, as in the Journal (website scrub, 2026-12-30).
const branded = (title) => (title.length + ' · Creatio Aura'.length <= 60 ? title + ' · Creatio Aura' : title);
const eff = readFileSync(join(SITE, 'effugium', 'index.html'), 'utf8');
const footer = eff.match(/<footer class="site-footer">[\s\S]*?<\/footer>/)[0];
const BADGES = '<div class="store-badges"><a class="store-badge app-store" href="https://apps.apple.com/app/id6831839400"><img src="/images/badges/app-store.svg" alt="Download on the App Store" width="120" height="40"></a><a class="store-badge google-play" href="https://play.google.com/store/apps/details?id=com.creatioaura.effugiumaura"><img src="/images/badges/google-play.png" alt="Get it on Google Play" width="646" height="250"></a></div>';

const page = ({ path, title, description, body }) => `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(description)}">
  <link rel="canonical" href="https://creatio-aura.com${path}">
  <meta name="theme-color" content="#120f1f">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="apple-touch-icon" href="/apple-touch-icon.png">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="Creatio Aura">
  <meta property="og:title" content="${esc(title)}">
  <meta property="og:description" content="${esc(description)}">
  <meta property="og:url" content="https://creatio-aura.com${path}">
  <meta property="og:image" content="https://creatio-aura.com/images/share-effugium-aura-launch.png">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta property="og:image:alt" content="Effugium Aura: an audio player for your own sounds, placed all around you. Out now on iPhone and Android.">
  <meta name="twitter:card" content="summary_large_image">
  <link rel="preload" href="/fonts/nunito-latin.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="preload" href="/fonts/fraunces-latin.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="stylesheet" href="/styles.css?v=2026-12-18-2">
  <link rel="stylesheet" href="/compare/compare.css?v=2026-12-19">
  <script src="/stars.js?v=2026-12-07" defer></script>
</head>
<body class="cmp-page">
  <a class="skip" href="#main">Skip to the content</a>
  <div class="sky" aria-hidden="true"></div>

  <header class="wrap site-header"></header>

  <main id="main" class="wrap">
${body}
  </main>

  ${footer}
</body>
</html>
`;

const about = `<div class="cmp-about"><b>About these comparisons.</b> Effugium Aura is ours. The other apps here aren't, and their makers haven't reviewed these pages. Every detail about them comes from their own App Store pages in the US store, checked on the date shown and linked where it's used. Apple's Background Sounds is built in, not an App Store app, so its details come from Apple's own support page. Apps change. If anything here is out of date or wrong, email <a href="mailto:contact@creatio-aura.com">contact@creatio-aura.com</a> and we'll fix it. The apps' names are trademarks of their owners; we're not affiliated with them.</div>`;
const band = (h, p, after = '') => `    <div class="cmp-band"><h2>${h}</h2><p>${p}</p>${BADGES}${after}</div>`;

// ---------- the list ----------
writeFileSync(join(SITE, 'compare', 'index.html'), (mkdirSync(join(SITE, 'compare'), { recursive: true }), page({
  path: '/compare/',
  title: branded('Sleep sound app alternatives: Effugium Aura compared'),
  // Within 160 characters, so search results show it whole (website scrub, 2026-12-30).
  description: 'How Effugium Aura compares with Calm, Endel, BetterSleep, Hatch Sleep, myNoise, Dark Noise, Atmosphere, Rain Rain, White Noise Lite and Background Sounds.',
  body: `    <div class="cmp-hero">
      <h1>Effugium Aura vs the others</h1>
      <p>Most sleep sound apps give you their sounds. Effugium Aura is built for yours: record them or bring them in, place each one around you in 3D, and play them all night. Here's how it compares with apps people often try first. Rather pay once than by the month? Here are the <a href="/journal/buy-once-sleep-sounds/">sleep sound apps you can buy once</a>.</p>
      ${BADGES}
    </div>
    <div class="cmp-grid">
${D.apps.map((a) => `      <a class="cmp-card" href="/compare/${a.id}/"><h2>Effugium Aura<em>vs</em>${esc(a.name)}</h2><span class="by">by ${esc(a.by)}</span><p>${esc(a.card)}</p><span class="go">Full comparison →</span></a>`).join('\n')}
    </div>
${band('Your sounds. All around you.', 'No ads. The 20 sounds that come with it are free, in Free and in Pro.')}
    ${about}`,
})));

// ---------- one page per app ----------
const mark = (v) => v === 'y' ? '<span class="tick" aria-label="Yes">✓</span>'
  : v === 'p' ? '<span class="part">Partly</span>'
  : '<span class="dash" aria-label="Not on its listing">–</span>';
const tiers = (list) => list.map(([n, amt, ul, then]) => `<div class="tier"><b>${esc(n)}</b><span class="amt">${esc(amt)}</span>${then ? `<span class="then">${esc(then)}</span>` : ''}<ul>${ul.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>`).join('');

const titleFor = (n) => {
  const vs = `${n} alternative: Effugium Aura vs ${n}`;
  return vs.length <= 60 ? branded(vs) : `${n} alternative: Effugium Aura compared`;
};
for (const a of D.apps) {
  const [stars, count] = (a.rating || '').split(' · ');
  // a.source: where the facts come from when it isn't the app's App Store page (Background Sounds is built in).
  // a.guide: [address, link words], optional: a Journal guide on the same question, linked at the end of "Where they
  // differ" (website scrub, 2026-12-30).
  const source = a.source || `${poss(a.name)} App Store page`;
  const store = `<a href="${esc(a.url)}" rel="noopener">${esc(source)} ↗</a>`;
  const sub = a.sub || `${a.name} by ${a.by} has ${count} and a ${stars} average on the US App Store.`;
  mkdirSync(join(SITE, 'compare', a.id), { recursive: true });
  writeFileSync(join(SITE, 'compare', a.id, 'index.html'), page({
    path: `/compare/${a.id}/`,
    // "<app> alternative" is searched more than "<us> vs <app>" (Andrew, 2026-12-18: SEO item 3). Within 60 characters:
    // a longer name ends "Effugium Aura compared" instead (website scrub, 2026-12-30).
    title: titleFor(a.short || a.name),
    // Within 160 characters; the page itself says where its details are from and when they were checked.
    description: `Looking for ${an(a.name)} alternative? Effugium Aura and ${a.name} side by side: features, how you pay, and where they differ.`,
    body: `    <div class="cmp-hero">
      <div class="vs-names"><span class="us">Effugium Aura</span><i>VS</i><span>${esc(a.name)}</span></div>
      <h1>Effugium Aura vs ${esc(a.name)}</h1>
      <p>${esc(a.lead)}</p>
      <p class="cmp-alt">Looking for ${esc(an(a.name))} alternative for the sounds you play at night? Here’s how Effugium Aura compares.</p>
      ${BADGES}
    </div>
    <section class="cmp-sec">
      <h2>Feature comparison</h2>
      <p class="sub">${esc(sub)}</p>
      <div class="ct-scroll"><table class="ct"><thead><tr><th scope="col">Feature</th><th scope="col">Effugium Aura</th><th scope="col">${esc(a.name)}</th></tr></thead><tbody>
${a.rows.map(([f, sub, us, them, q]) => `        <tr><th scope="row"><b>${esc(f)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}${q ? `<small class="q">${esc(a.name)}: ${esc(q)}</small>` : ''}</th><td>${mark(us)}</td><td>${mark(them)}</td></tr>`).join('\n')}
      </tbody></table></div>
      <p class="legend">✓ yes · – not on its listing · Partly: see the note under the feature. ${store}</p>
    </section>
    <section class="cmp-sec">
      <h2>How you pay</h2>
      <div class="prices"><div class="us"><h3>Effugium Aura</h3>${tiers(D.ourPrice)}</div><div><h3>${esc(a.name)}</h3>${tiers(a.price)}<p class="from">${esc(a.priceNote)}</p></div></div>
    </section>
    <section class="cmp-sec diff">
      <h2>Where they differ</h2>
${a.diff.map(([h, them, us]) => `      <h3>${esc(h)}</h3><p>${esc(them)}</p><p>${esc(us)}</p>`).join('\n')}${a.guide ? `\n      <p class="cmp-guide">More: <a href="${esc(a.guide[0])}">${esc(a.guide[1])}</a></p>` : ''}
    </section>
    <section class="cmp-sec">
      <h2>What people complain about in sleep sound apps</h2>
      <p class="sub">From our <a href="/journal/sleep-sound-app-complaints/">look at sleep sound app complaints</a> in App Store reviews (December 2026). These aren't about ${esc(a.name)} in particular.</p>
${D.complaints.map(([c, u]) => `      <div class="comp"><b>${esc(c)}</b><p><strong>Effugium Aura:</strong> ${esc(u)}</p></div>`).join('\n')}
    </section>
${band('Try Effugium Aura', 'Free to download on iPhone and Android.', '<p><a href="/effugium/#tour">Take the Effugium Aura tour</a></p>')}
    <p class="checked">${esc(poss(a.name))} details are from ${store}, checked ${esc(a.checked)}. Effugium Aura's are from version ${esc(D.ourVersion)}. ${esc(a.name)} is a trademark of its owner; we're not affiliated with ${esc(a.by)}. Something wrong? Email <a href="mailto:contact@creatio-aura.com">contact@creatio-aura.com</a>.</p>
    <p class="cmp-more"><a href="/compare/">← All comparisons</a></p>`,
  }));
}
// The cards on the Effugium page (Andrew, 2026-12-18: "larger ... more of a card style with a short description").
{
  const file = join(SITE, 'effugium', 'index.html');
  const html = readFileSync(file, 'utf8');
  const cards = D.apps.map((a) => `      <a class="cmp-card" href="/compare/${a.id}/"><h3>Effugium Aura<em>vs</em>${esc(a.name)}</h3><span class="by">by ${esc(a.by)}</span><p>${esc(a.card)}</p><span class="go">Full comparison →</span></a>`).join('\n');
  const out = html.replace(/(<!-- compare:cards[^>]*-->)[\s\S]*?(<!-- \/compare:cards -->)/, `$1\n      <div class="cmp-grid">\n${cards}\n      </div>\n      $2`);
  if (out === html && !html.includes('class="cmp-grid"')) throw new Error('compare:cards markers not found on the Effugium page');
  writeFileSync(file, out);
}
console.log(`compare: ${D.apps.length + 1} pages written`);
