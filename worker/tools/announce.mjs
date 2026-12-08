// Emails the testers in a beta (Ignis Aura's unless --project names another) about a new build,
// each with the links for the platforms they play on (people who play none of them get nothing).
// Shows who'd get what first; nothing is sent without --send. Once sent, the links are the beta's
// latest builds: whoever's let in later gets them in their welcome.
//
//     npm run announce -- --title "Ignis Aura 0.6.0 is ready" --message "What's new: the digital board…" \
//       --android https://expo.dev/artifacts/eas/….apk --web
//     …then the same again with --send
//
//   --title "…"           the subject and heading
//   --message "…"         the note (blank lines make paragraphs), or --message-file note.txt
//   --project effugium    Effugium Aura's beta (iPhone and Android) instead of Ignis Aura's
//   --android <link>      the Google Play test's join link (or an APK's, from the Expo build page)
//   --web [link]          the web version; on its own, the usual address
//   --iphone <link>       the TestFlight link, once there is one (or the App Store page, once it's out)
//   --postal-file <file>  one line at the very bottom: the studio's postal address (CAN-SPAM; never in this repo)
//   --send                actually send
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

import { admin } from "./admin.mjs";

const WEB = "https://creatio-aura.com/ignis-aura-web/";
const { values } = parseArgs({
  options: {
    title: { type: "string" },
    message: { type: "string" },
    "message-file": { type: "string" },
    android: { type: "string" },
    web: { type: "string" },
    iphone: { type: "string" },
    "postal-file": { type: "string" },
    project: { type: "string", default: "ignis" },
    send: { type: "boolean", default: false },
  },
  allowPositionals: false,
  strict: true,
  // --web on its own means the usual address.
  args: process.argv.slice(2).flatMap((arg, i, all) => (arg === "--web" && (!all[i + 1] || all[i + 1].startsWith("--")) ? ["--web", WEB] : [arg])),
});

const message = values["message-file"] ? readFileSync(values["message-file"], "utf8") : values.message;
const links = { Android: values.android, Web: values.web, iPhone: values.iphone };
for (const key of Object.keys(links)) if (!links[key]) delete links[key];
if (!values.title || !message || Object.keys(links).length === 0) {
  console.error("Needs --title, --message (or --message-file), and at least one of --android, --web, --iphone.");
  process.exit(1);
}

const postal = values["postal-file"] ? readFileSync(values["postal-file"], "utf8").trim() : "";
const result = await admin("/admin/announce", { project: values.project, title: values.title, message, links, postal, send: values.send });
if (result.recipients.length === 0) {
  console.log("Nobody plays on those platforms yet: nothing to send.");
  process.exit(0);
}
console.log(`${values.send ? "Sent to" : "Would send to"} ${result.recipients.length}:`);
for (const r of result.recipients) console.log(`  ${r.name ? `${r.name} ` : ""}<${r.email}>: ${r.platforms.join(", ")}`);
if (!values.send) {
  console.log("\n— The first email, as text —\n");
  console.log(result.recipients[0].preview);
  console.log("\nNothing was sent. Add --send to send it.");
} else {
  console.log(`\nQueued: ${result.queued}. They go out at the mail server's pace, about one a minute within the hour's budget (npm run queue shows them).`);
  if (result.failed.length) console.log(`Failed: ${result.failed.map((f) => `${f.email} (${f.error})`).join("; ")}`);
  if (result.notSentToday.length) console.log(`Over today's email allowance, send tomorrow: ${result.notSentToday.join(", ")}`);
}
