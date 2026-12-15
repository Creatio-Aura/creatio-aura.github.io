# The Journal

Guides and news from Creatio Aura: guides at [creatio-aura.com/journal/](https://creatio-aura.com/journal/), news at [creatio-aura.com/news/](https://creatio-aura.com/news/) (its own page since 12 Dec 2026, Andrew: "a separate journal directory for release announcements and such"). Each post is one Markdown file in [posts/](posts/). The publish workflow turns them into pages (with `tools/journal/build.mjs`), so a pull request for a post is just that file: read it, edit it on GitHub if you like, and merge to publish.

- **Guides** answer something people search for, then say how our app does it, and live in the Journal. **Updates** are news: a test opening, a release, a sneak peek, what's next; they live in News. Both are files in [posts/](posts/); `kind` decides which page a post is on. An update that was in the Journal before 12 Dec 2026 forwards from its old /journal/ address.
- Posts are by **Andrew Bacon, Founder** (decided 2026-11-07).
- One post a day at most, and only ones worth reading: each is read and approved before it goes up.

## A post

File name: `posts/YYYY-MM-DD-the-slug.md`. The slug becomes the address: `/journal/the-slug/` for a guide, `/news/the-slug/` for an update.

```markdown
---
title: Sleep sounds that fade out instead of stopping
description: One or two sentences for search results and link previews, about 120–160 characters.
summary: A shorter line for the Journal list (defaults to the description).
date: 2026-11-08
kind: guide            # guide (the Journal) or update (News)
project: effugium      # effugium, ignis, or studio for the whole company
topic: timers          # a guide's topic (config.json "topics"): picks the posts in "More from the Journal"
guide_topic: sleep     # optional: the user guide topic the closing box links to (config.json projects.<project>.guide.topics)
related: lucid-dreaming-cues   # optional: post slugs, comma-separated, always shown first in "More from the Journal"
quick_answer: The answer in two or three sentences, for people who only want that. Guides should have one.
image: /effugium/media/tour-poster.jpg    # optional, a picture from the site
image_alt: What the picture shows
image_link: /effugium/#tour                # optional
image_position: center 45%                 # optional: which part of the picture a featured card shows
share_image: /images/share/the-slug.jpg     # optional: the picture for link previews and search, 1200 px wide or more, 16:9, no words on it
share_image_alt: What it shows             # needed with share_image
featured: true         # optional: pins it to the top of its page, the Journal or News (two at most; the newest two win)
cta_title: Your fan, anywhere              # optional: the closing box's heading, tied to the topic
cta_text: One line on how the app helps with exactly this.
updated: 2026-11-20    # optional, when it's changed later
draft: true            # optional: left out of the site
---

Opening paragraph.

## A section
…

## Questions people ask
### A question someone searches for?
The answer.

## References
- [Apple Support: …](https://support.apple.com/…)
```

The page adds, by itself: the byline and reading time, the quick-answer box, a closing "About the app" box with its buttons, the project's note (information-only for Effugium, trademarks for Ignis), "More from the Journal", the feed and sitemap entries, structured data for search (Article, breadcrumbs, and the questions as FAQ), the latest three posts on the project's own page, and the latest three of any project on the home page. For an app in the stores (Effugium Aura), every post also gets Apple's download bar (Safari on iPhone and iPad), the store badges at the top and in the closing box, and one plain line under the badges about rating it in the stores (Andrew, 2026-12-13); the Journal and News lists get the download bar too.

## A guide's shape (what works for Vaultaire, in our words)

1. A title someone would search, with the year when it's about a current version ("on iPhone (2026)").
2. The quick answer.
3. Sections that walk through it: steps, a short table if comparing, "How to choose" when there are options.
4. How the app does it, plainly, as one way among others.
5. Questions people ask, then a bottom line.
6. References: Apple's or Google's own help pages. Never studies.

## Wording (checked by `tools/journal/check.mjs`)

Say what people can do with the app, never what it does for them: no "relaxing", no better sleep or focus, no anxiety or stress, no medical words, no studies or "research shows". The check stops a pull request that breaks these; read its message, reword, and push again.

## Short slugs (also checked)

Since 14 Dec 2026, a new post's slug (the part of the file name after the date) is 24 characters or fewer. Its App Store campaign name is `web_j_` plus the slug with underscores, and Apple only reports campaign names up to 30 characters. Older posts keep their slugs; the build cuts their campaign names to 30 at a whole word.

## Tables, clips and pictures in a post (also checked)

Since 14 Dec 2026 (the website audit), the check also stops a pull request for these, so every page works with a screen reader and on a small phone:

- **Tables**: every header cell has a word. A Markdown table's empty top-left corner is fine: the build puts a word there that only screen readers hear, wraps the table in a box that scrolls sideways on a phone, and makes each row's first cell its heading.
- **Clips** (`<video>`): no `autoplay`. Give each one `muted loop playsinline preload="none" data-lazy`, and its first picture as `data-poster="…"`: the page plays it once it's on screen, and never for people who've turned on Reduce Motion (they see its still instead).
- **Pictures** (`<img>`): alt text (what it shows), and `width` and `height`, the picture's size in pixels (an app screen is `width="540" height="1096"`), so the page doesn't jump when it arrives. The post's own `image:` gets its size from the file.

## Topics, the guide link, the share picture and dates (also checked)

Since Dec 2026 (website SEO plan):

- **"More from the Journal"** shows three posts: the ones in `related:` first, then the same `topic:`, then the same project, then the most shared words. Each pick counts against that post, so the links spread out. The topics are in `config.json` (`topics`); an unknown topic or `related:` slug stops the check.
- **The guide link**: with `guide_topic:`, the closing box links to that topic in the user guide, for example "Setting the sleep timer, step by step, in the Effugium Aura user guide".
- **The picture**: link previews (`og:image`) and the Article markup use the same one: `share_image`, else `image`, else the project's card.
- **Dates**: the date on show stays on `updated:`. Move it only when the content really changed: `node check.mjs --diff HEAD~1` warns when it moved for a change of 3 lines or fewer, or didn't move for 20 lines or more, a new `##` section or new media. The sitemap's dates also follow the last commit that changed each file; put `[no lastmod]` in a commit's message for a sweep that changes nothing people read.
- The build writes `/llms.txt` from `config.json` (`llmsTxt`).

## Run it on your Mac

```sh
cd tools/journal
npm ci
npm run check
npm run preview
```

`preview` builds the site with the Journal into `_site/` and serves it at http://127.0.0.1:8080/journal/.

## On launch day

In `tools/journal/config.json`, give the project its `appStore` (`id` and `pt`, the provider token). Every call to action for it then links to the App Store with a campaign name for its spot: `web_j_<slug>` beside the quick answer, `web_jb_<slug>` in the closing box. App Store Connect shows which post and which spot brought each download.

## Bing hears about new posts (IndexNow)

After each publish, `tools/journal/indexnow.mjs` sends the addresses of any post the push added or changed
(plus `/journal/` or `/news/`), and of any hand-made page under `site/` it changed (never a noindex one), to IndexNow.
Commits with `[no lastmod]` in their message are left out. IndexNow is shared by Bing and a few other search engines. Google doesn't use it and
finds posts through the sitemap. The key is `site/<key>.txt`: public on purpose, since IndexNow checks the
site hosts it. A failure only shows a warning on the publish run; it never stops the site going live.
Try it without sending anything: `DRY_RUN=1 node tools/journal/indexnow.mjs HEAD~1 HEAD`.
