---
title: "Effugium Aura's iPhone freeze, fixed in 4 hours"
description: The day after launch, Effugium Aura froze for new iPhone users after the welcome tour. We found it, fixed it and sent 1.0.1 to Apple in about 4 hours.
summary: What went wrong on iPhone the day after launch, why our testing missed it, and how we had the fix with Apple about four hours after the first report.
date: 2026-12-09
kind: update
project: effugium
quick_answer: In Effugium Aura 1.0 on iPhone, a new user who finished the welcome tour could be left with an app that no longer answered taps until they closed it and opened it again. Two cards tried to appear at the same moment and iPhone showed only one. We first heard about it at 4 p.m. MST on 8 December, started on a fix right away, and sent 1.0.1 with the fix to Apple's review at 8:05 p.m. It was live on the App Store at 1:34 a.m. Android was never affected.
cta_title: Give it another go
cta_text: If the first open froze for you, update to the latest version and open it again. Everything you set up is still there.
---

Wow. How did I miss this?

That was my first thought. After reflecting, I realized that none of the builds I'd been sending to my own phone ever had to go through the welcome again. The first thing every new person sees was the one thing I'd stopped seeing.

Effugium Aura 1.0 went live on the App Store on the evening of 7 December. The next afternoon we found a bug that every new iPhone user would hit in their first minute with the app. This is what happened, why we missed it, and how we fixed it.

**From the first word of it, at 4 p.m., to the fix submitted to Apple: about four hours.** That quick turnaround is a win worth celebrating.

## What people saw

On iPhone, a new user opened Effugium Aura, went through the short welcome tour, and answered the card asking whether to share anonymous counts. Then the app stopped answering taps. The sounds kept moving around the screen, but nothing could be pressed. Closing the app completely and opening it again brought it back, and after that it worked normally.

That's a terrible first minute. Most people who meet a frozen app don't think to close it and try again; they delete it. If that was you, we're sorry. Version 1.0.1 fixes it, and everything you set up is still there.

**Android was never affected.**

## What went wrong

When the welcome tour closes, two cards want the screen at the same moment:

1. The card asking whether to share anonymous counts.
2. The offer of a guided tour ("Want a guided tour?").

On iPhone, a screen shows one card at a time. iPhone showed the first card and quietly refused the second, without telling the app. The app went on as if the second card were open, and left an invisible, empty, full-screen layer on top, catching every tap.

On the next open, the counts card had already been answered, so the guided-tour offer came alone and everything worked. That's why closing and reopening fixed it.

On Android, each card is its own window and they simply stack, so the same moment was harmless there.

## Why we didn't catch it

We tested a lot before launch, so this one stung. Looking back, it slipped through every net we had:

- **Our developer copy of the app never showed the counts card**, so the two cards could never meet there. That's where nearly all our testing happened.
- **Our own phones were never fresh installs.** They held our real sounds from weeks of use, and the guided-tour offer only comes once.
- **Our automated runs on the iPhone simulator skipped the first-open cards** to get to each screen quickly.
- **Our code tests run without a phone**, where cards are stand-ins that open together happily. Only a real iPhone refuses the second one.
- **The counts card reached our testers on 3 December**, after most of them had already seen the guided-tour offer.
- **Nothing crashed**, so no crash report came in. In our anonymous counts, a frozen app looks just like someone putting their phone down.

## How we found it

One person reported a problem first, but without the steps that led to it, I couldn't make it happen on my own phones. Then a friend of mine ran into the same thing. He tried it again on his second iPhone, it happened again, and he sent me the exact steps. With those, I could reproduce it myself. Reports like these are how a small studio finds what its own testing misses, so thank you to both of them.

## How we fixed it

Counting from 4 p.m. on 8 December, when we first heard about it and started on a fix:

- **32 minutes** to reproduce it.
- **49 minutes** to find the cause.
- **1 hour 45 minutes** to see the fix working on a real iPhone, from a fresh install.
- **4 hours 5 minutes** to submit 1.0.1 to Apple's review, with the fix, and four rarer cases of the same kind fixed too.

Apple reviewed it overnight, and 1.0.1 was live for everyone at 1:34 a.m.

The full timeline, in Mountain Time:

| When | What happened |
|---|---|
| 7 Dec, 6:43 p.m. | Effugium Aura 1.0 goes live on the App Store |
| 8 Dec, 4:00 p.m. | First word of the bug; work on a fix starts right away |
| 4:32 p.m. | A friend's exact steps let me reproduce the freeze on a fresh install |
| 4:40 p.m. | First fix written |
| 4:49 p.m. | The cause shows up in the iPhone's log: the second card refused |
| 5:11 p.m. | A fix-only version is sent to Apple, as a fallback |
| 5:45 p.m. | The fix works on a real iPhone, from a fresh install |
| Evening | We check every other card in the app for the same clash, find four rarer ones, and fix those too |
| 8:05 p.m. | Version 1.0.1 goes to Apple's review, with a request for a quick review |
| 9 Dec, 1:34 a.m. | 1.0.1 is live on the App Store, for everyone at once |

The wait was very stressful. I'd finally put myself out there and released an app, and having a bug that blocked people like that, even with the workaround of closing and reopening the app, was disheartening.

## So it doesn't happen again

A fix is only half of it. We also changed how we test, so this kind of bug can't slip through the same way:

- Our developer copy now walks through the same first open a new user does.
- Our automated iPhone runs now start with exactly that first open, from a fresh install.
- Every automated run now fails if iPhone refuses any card, anywhere in the app.
- Our code tests now check that cards take turns.
- And before every release, I go through the welcome and the first open myself, from a fresh install.

## What to do if it froze for you

1. **Update to the latest version.** Open the **App Store**, tap your picture at the top right, and update Effugium Aura, or find it in the App Store and tap **Update**.
2. **Open Effugium Aura again.** If it was stuck, close it completely first: swipe up from the bottom of the screen and pause to see your open apps, then swipe Effugium Aura up and away.
3. Anything you'd already set up is still there.

On Android there's nothing to do.

## Questions people ask

### Do I need to do anything?

On iPhone, update to the latest version from the App Store. If the app is frozen, close it completely and open it again. On Android, nothing.

### Did I lose my sounds or settings?

No. The freeze only stopped taps from reaching the app. Nothing was deleted, and everything is still there after you reopen it.

### Was Android affected?

No. On Android each card opens in its own window and they stack, so the two cards never got in each other's way.

### How did it get past review?

Nothing crashed and every screen worked on its own; it took two cards arriving at the same moment on a fresh iPhone. Catching it was our job, and we've changed our testing so a bug like this is caught before it reaches you.

### How do I report a problem?

In the app, open the ☰ menu, tap **Help and feedback**, then **Send feedback**. We read every one.

## Bottom line

Bugs happen; how we handle them is what counts. Find the root cause, patch the hole, and add tests that check for it from then on.

A bug every new iPhone user would hit is about the worst kind there is, and it got through because none of our tests started where a new user starts. We went from the first report to a fix submitted to Apple in about four hours, and 1.0.1 was live for everyone by morning. If Effugium Aura froze on you the first time, update and give it another go.

Get Effugium Aura on the [App Store](https://apps.apple.com/app/id6831839400) for iPhone or [Google Play](https://play.google.com/store/apps/details?id=com.creatioaura.effugiumaura) for Android: it's free to start. Already using it? Tell us how it went: in the app, open the ☰ menu, tap **Help and feedback**, then **Send feedback**.
