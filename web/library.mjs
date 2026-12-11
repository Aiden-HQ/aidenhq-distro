// The /library page: web/public/library/index.html and index.md, from two lists.
//   - library/marketplace.json: the community and verified entries (their display fields are already checked against the
//     listing's manifest.yaml by the library workflow, so nothing is fetched per entry).
//   - the official modules and recipes: each core/modules/*/manifest.yaml of the stable channel's newest release's product commit
//     when RELEASE_READ_TOKEN is set (a deploy), else web/library-fixture.json (local and CI builds, offline).
//   node web/library.mjs                           write the page (web/build.sh runs it before the include pass)
//   node web/library.mjs --fixture <modules-dir>   regenerate web/library-fixture.json from a product checkout's core/modules/
// The page is plain HTML with `<!--#include NAME-->` lines, resolved by web/build.sh like every page.
import { readFileSync, writeFileSync, readdirSync, mkdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(here, "library-fixture.json");
const GROUPS = [
  ["start-your-day", "Start your day"],
  ["code", "Stay on top of code"],
  ["follow-ups", "Never drop a follow-up"],
  ["meetings", "Prepare for meetings"],
  ["week", "Keep your week on track"],
];
const BRANDS = { github: "GitHub", jira: "Jira", slack: "Slack", google: "Google", "open-loops": "Open loops", meetings: "Meeting notes" };
const TIERS = { official: ["Official", "on"], verified: ["Verified", "r"], community: ["Community", "w"] };
const GUIDE = "https://github.com/Aiden-HQ/aidenhq-distro/blob/main/library/CONTRIBUTING.md";

// ---- reading a module manifest: only the few fields the page shows, no YAML library (the build runs under plain Node) ----
const scalar = (v) => {
  v = v.trim();
  if (v.startsWith('"')) { try { return JSON.parse(v); } catch { return v.slice(1, -1); } }
  return v.replace(/^'(.*)'$/, "$1");
};
export function readModule(text) {
  const top = (k) => { const m = text.match(new RegExp(`^${k}:[ \\t]*(.*)$`, "m")); return m ? scalar(m[1]) : ""; };
  // `needs: [a, b?]` or a block list of `- a` lines.
  const flow = text.match(/^needs:[ \t]*\[([^\]]*)\]/m)?.[1];
  const block = text.match(/^needs:[ \t]*\n((?:[ \t]+-[^\n]*\n?)+)/m)?.[1];
  const needs = (flow !== undefined ? flow.split(",") : (block ?? "").split("\n").map((l) => l.replace(/^[ \t]*-/, ""))).map((s) => scalar(s)).filter(Boolean);
  const routines = text.split(/^routines:[ \t]*$/m)[1] ?? "";
  const first = (k) => { const m = routines.match(new RegExp(`^[ \\t-]*${k}:[ \\t]*(.*)$`, "m")); return m ? scalar(m[1]) : ""; };
  return {
    name: top("name"), kind: top("kind") || "module", description: top("description"), needs,
    group: top("group"), sample: top("sample"), title: first("title"), schedule: first("schedule"),
  };
}

// ---- the official list ----
async function api(token, path, raw = false) {
  const res = await fetch(`https://api.github.com/${path}`, {
    headers: { authorization: `Bearer ${token}`, accept: raw ? "application/vnd.github.raw+json" : "application/vnd.github+json", "x-github-api-version": "2022-11-28" },
  });
  if (!res.ok) throw new Error(`library: GitHub ${path} answered ${res.status}`);
  return raw ? res.text() : res.json();
}
async function officialFromRelease(token) {
  const { newest: tag } = JSON.parse(await api(token, "repos/Aiden-HQ/aidenhq-distro/contents/core/stable.json?ref=main", true));
  if (!/^core-[\d.]+$/.test(String(tag))) throw new Error("library: the stable channel names no release");
  const manifest = JSON.parse(await api(token, `repos/Aiden-HQ/aidenhq-distro/contents/core/releases/${tag}.json?ref=main`, true));
  const repo = "Aiden-HQ/AidenHQ";
  const { tree } = await api(token, `repos/${repo}/git/trees/${manifest.kernel}?recursive=1`);
  const paths = tree.map((t) => t.path).filter((p) => /^core\/modules\/[^/]+\/manifest\.yaml$/.test(p));
  const mods = await Promise.all(paths.map(async (p) => readModule(await api(token, `repos/${repo}/contents/${p}?ref=${manifest.kernel}`, true))));
  console.log(`library: official list from release ${tag} (${manifest.kernel.slice(0, 9)}), ${mods.length} modules`);
  return mods;
}
function officialFromDir(dir) {
  return readdirSync(dir).filter((d) => existsSync(join(dir, d, "manifest.yaml"))).sort().map((d) => readModule(readFileSync(join(dir, d, "manifest.yaml"), "utf8")));
}

// ---- entries ----
const human = (s) => BRANDS[s] ?? s.charAt(0).toUpperCase() + s.slice(1).replace(/-/g, " ");
const cut = (s, n) => { s = s.replace(/\s+/g, " ").trim(); const one = s.split(/(?<=[.!?])\s/)[0]; if (one.length <= n) return one; return one.slice(0, n).replace(/\s+\S*$/, "") + "…"; };
const slugOf = (g) => GROUPS.find(([slug, label]) => g === slug || g === label)?.[0] ?? g;
/** Where an entry opens on the core board: an official module ships with AidenHQ, so its own page (turn it on there); a listed one
 * is a Library entry to install (core web App.tsx routes `agents/modules/<name>` and `agents/library?entry=<name>@<marketplace>`). */
export const boardPath = (e) => (e.tier === "official" ? `agents/modules/${e.name}` : `agents/library?entry=${encodeURIComponent(e.name)}@${encodeURIComponent(e.marketplace)}`);
const entry = (m, tier, marketplace, author) => ({
  name: m.name, display: m.kind === "recipe" && m.title ? m.title : human(m.name), kind: m.kind, summary: m.kind === "recipe" ? m.description : cut(m.description, 150),
  needs: m.needs, group: slugOf(m.group), sample: m.sample, schedule: m.schedule, tier, marketplace, author,
});
async function load() {
  const token = process.env.RELEASE_READ_TOKEN;
  if (!token) console.log("library: no RELEASE_READ_TOKEN, using web/library-fixture.json (a deploy must set the token)");
  const official = token ? await officialFromRelease(token) : JSON.parse(readFileSync(FIXTURE, "utf8"));
  const index = JSON.parse(readFileSync(join(here, "..", "library", "marketplace.json"), "utf8")).plugins ?? [];
  return [
    ...official.map((m) => entry(m, "official", "aidenhq", "AidenHQ")),
    ...index.map((p) => entry({ name: p.name, kind: p.kind || "module", description: p.summary || "", needs: p.needs ?? [], group: p.group ?? "", sample: p.sample ?? "", title: "", schedule: "" },
      p.tier === "verified" ? "verified" : "community", "library", p.author || "")),
  ];
}

// ---- rendering ----
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const bold = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
const plain = (s) => s.replace(/\*\*/g, "");
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const needChip = (n) => (n.endsWith("?") ? `<span class="tag opt">${esc(human(n.slice(0, -1)))} (optional)</span>` : `<span class="tag r">${esc(human(n))}</span>`);
const needText = (n) => (n.endsWith("?") ? `${human(n.slice(0, -1))} (optional)` : human(n));
// A routine's schedule as a person reads it. Core schedules are five-field cron in the owner's timezone; the forms the official
// recipes use are spelled out, anything else is left off the card (never shown raw). A plain-words schedule is shown as written.
const DAYS = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"];
const hhmm = (h, m) => `${h}:${String(m).padStart(2, "0")}`;
const list = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}` : xs[0]);
export function cronText(cron) {
  const f = cron.trim().toUpperCase().split(/\s+/);
  if (f.length !== 5 || f[2] !== "*" || f[3] !== "*" || !/^\d{1,2}$/.test(f[0])) return "";
  const [min, hour, , , dow] = [Number(f[0]), f[1], f[2], f[3], f[4]];
  let days;
  if (dow === "*") days = "every day";
  else if (dow === "1-5") days = "weekdays";
  else if (/^[0-6](,[0-6])*$/.test(dow)) days = list(dow.split(",").map((d) => DAYS[Number(d)]));
  else return "";
  if (hour === "*") return min === 0 ? `Every hour, ${days}` : `Every hour at :${String(min).padStart(2, "0")}, ${days}`;
  let at;
  const step = /^(\d{1,2})-(\d{1,2})\/(\d{1,2})$/.exec(hour);
  if (step) at = `every ${step[3]} hours from ${hhmm(step[1], min)} to ${hhmm(step[2], min)}`;
  else if (/^\d{1,2}(,\d{1,2})*$/.test(hour)) at = `at ${list(hour.split(",").map((h) => hhmm(Number(h), min)))}`;
  else return "";
  return cap(`${days} ${at}`);
}
// Cron: five fields of cron tokens (digits, *, /, -, ,; month and day names in the last two); anything else is prose.
const NUM = "[\\d*/,-]+", NAMES = "(?:[\\d*/,-]|JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC|SUN|MON|TUE|WED|THU|FRI|SAT)+";
const CRON = new RegExp(`^${NUM}\\s+${NUM}\\s+${NUM}\\s+${NAMES}\\s+${NAMES}$`, "i");
const isCron = (s) => CRON.test(s.trim());
export const when = (e) => (!e.schedule ? "" : isCron(e.schedule) ? cronText(e.schedule) : cap(e.schedule));
// [anchor, label, entries]: the known groups, then any group a listing names (anchor g1, g2, …, never its raw text), then the ungrouped.
const groupsOf = (recipes) => {
  const extra = [...new Set(recipes.map((e) => e.group))].filter((g) => g && !GROUPS.some(([s]) => s === g));
  return [...GROUPS.map(([s, l]) => [s, l, s]), ...extra.map((g, i) => [`g${i + 1}`, cap(g), g]), ["more", "More recipes", ""]]
    .map(([anchor, label, g]) => [anchor, label, recipes.filter((e) => e.group === g)]).filter(([, , l]) => l.length);
};

function card(e) {
  const [label, cls] = TIERS[e.tier];
  const color = { official: "teal", verified: "blue", community: "amber" }[e.tier];
  const rows = [
    e.needs.length ? `<div><dt>Needs</dt><dd>${e.needs.map(needChip).join(" ")}</dd></div>` : e.kind === "recipe" ? `<div><dt>Needs</dt><dd class="lib-none">Nothing to connect</dd></div>` : "",
    when(e) ? `<div><dt>Runs</dt><dd>${esc(when(e))}</dd></div>` : "",
    e.author && (e.kind === "recipe" || e.tier !== "official") ? `<div><dt>By</dt><dd>${esc(e.author)}</dd></div>` : "",
  ].join("");
  return `<li class="lib-card" style="--c: var(--${color})" id="${esc(e.name)}">
  <div class="lib-top"><h3>${esc(e.display)}</h3><span class="tag ${cls}">${label}</span></div>
  <p class="lib-sum">${esc(e.summary)}</p>
  ${e.sample ? `<p class="lib-sample">${bold(e.sample)}</p>` : ""}
  <dl class="lib-meta">${rows}</dl>
  <a class="btn btn-ghost btn-sm lib-install" href="/start/" data-path="${esc(boardPath(e))}">${e.tier === "official" ? "Open on your board" : "Install from your board"}</a>
</li>`;
}
const section = (id, title, intro, list) => `<section class="section-sm" id="${id}">
  <div class="wrap">
    <div class="lib-h"><h2>${esc(title)}</h2>${intro ? `<p>${esc(intro)}</p>` : ""}</div>
    <ul class="lib-grid">
${list.map(card).join("\n")}
    </ul>
  </div>
</section>`;

function page(all) {
  const recipes = all.filter((e) => e.kind === "recipe");
  const mods = all.filter((e) => e.kind !== "recipe");
  const groups = groupsOf(recipes);
  const listed = mods.filter((e) => e.tier !== "official").length;
  const title = "Library: ready-made recipes and modules for AidenHQ";
  const desc = `${recipes.length} ready-made recipes and ${mods.length} modules for AidenHQ, each with what it needs, what it sends you and when it runs. Install one from your board in a click; list your own by pull request.`;
  const url = "https://aidenhq.ai/library/";
  const ld = {
    "@context": "https://schema.org",
    "@graph": [{
      "@type": "CollectionPage", "@id": `${url}#webpage`, url, name: title, description: desc, inLanguage: "en",
      isPartOf: { "@id": "https://aidenhq.ai/#website" }, about: { "@id": "https://aidenhq.ai/#software" },
      primaryImageOfPage: "https://aidenhq.ai/og/aidenhq.png",
      breadcrumb: { "@type": "BreadcrumbList", itemListElement: [
        { "@type": "ListItem", position: 1, name: "AidenHQ", item: "https://aidenhq.ai/" },
        { "@type": "ListItem", position: 2, name: "Library", item: url }] },
    }],
  };
  const alt = "AidenHQ: the workspace that runs itself. AI agents plan, build, ship and follow up around the clock, on a server you own.";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${url}">
<link rel="alternate" type="text/markdown" href="/library/index.md">
<meta property="og:type" content="website">
<meta property="og:site_name" content="AidenHQ">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="https://aidenhq.ai/og/aidenhq.png">
<meta property="og:image:type" content="image/png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${alt}">
<meta property="og:locale" content="en_US">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(desc)}">
<meta name="twitter:image" content="https://aidenhq.ai/og/aidenhq.png">
<meta name="twitter:image:alt" content="${alt}">
<!--#include head-->
<script type="application/ld+json">
${JSON.stringify(ld, null, 1)}
</script>
</head>
<body>
<!--#include header-->
<main id="main">

<section class="ph" style="--c: var(--violet)">
  <div class="wrap ph-in">
    <div>
      <p class="eyebrow">Library</p>
      <h1>See what AidenHQ can do for you, then install it in a click.</h1>
      <p class="lede">The library lists ready-made recipes and modules. A recipe is one small job on a schedule you choose: a morning pull request digest, a prep sheet before each meeting, a Friday review. Each card shows what it needs, a sample of what it sends you and when it runs.</p>
      <div class="btn-row">${[...groups.map(([slug, label]) => [slug, label]), ["modules", "Modules"]].map(([slug, label]) => `<a class="btn btn-ghost btn-sm" href="#${slug}">${esc(label)}</a>`).join("")}</div>
    </div>
    <div class="lib-board" id="lib-board">
      <h2>Install from your board</h2>
      <p>Enter your board's address once. Every button then opens that entry on your board: an official module's own page, or a listed entry's install, with every permission shown before you confirm.</p>
      <form class="lib-form" id="lib-form" action="#" onsubmit="return false">
        <label for="lib-url">Your board</label>
        <div class="lib-row"><input id="lib-url" type="text" inputmode="url" placeholder="https://aidenhq.example.com" autocomplete="url" spellcheck="false"><button class="btn btn-primary btn-sm" type="submit">Save</button></div>
        <p class="lib-note" id="lib-note" role="status">No board yet? <a class="lnk" href="/start/">Get AidenHQ running</a> and come back.</p>
      </form>
      <ul class="lib-tiers">
        <li><span class="tag on">Official</span> Made and tested by the AidenHQ team.</li>
        <li><span class="tag r">Verified</span> Passed the AI audit, then read by an AidenHQ maintainer.</li>
        <li><span class="tag w">Community</span> Passed the AI audit. Not read by a person.</li>
      </ul>
    </div>
  </div>
</section>

${groups.map(([slug, label, list]) => section(slug, label, "", list)).join("\n\n")}

${section("modules", "Modules", `Modules add agents, tools and connections. ${mods.length} are listed here${listed ? `, ${listed} of them from the community` : ""}.`, mods)}

<section class="section-sm band" id="publish">
  <div class="wrap">
    <div class="lib-h"><h2>Publish your own</h2><p>Anyone can list a recipe or a module. Listing is a pull request, so every entry is checked before it appears here and on every board.</p></div>
    <ol class="lib-steps">
      <li><b>Publish it in a public repository.</b> A recipe is a <code>manifest.yaml</code> with one routine: its instructions, a schedule and what it needs.</li>
      <li><b>Open a pull request.</b> Add one entry to <code>library/marketplace.json</code> in the AidenHQ distro repository: your repository and one exact commit.</li>
      <li><b>An AI audit reads that exact commit.</b> It looks for data sent out, credential access, prompt injection and anything the description does not say. A failing audit blocks the listing.</li>
      <li><b>Listed as Community, or Verified.</b> A maintainer who reads the version and stamps the pull request makes it Verified.</li>
    </ol>
    <div class="btn-row"><a class="btn btn-primary" href="${GUIDE}">Read the listing guide</a></div>
  </div>
</section>

<section class="section-sm" id="safe">
  <div class="wrap">
    <div class="lib-h"><h2>How we keep it safe</h2><p>A library anyone can add to needs checks that do not depend on trusting the author.</p></div>
    <ul class="lib-safe">
      <li style="--c: var(--teal)"><h3>Three tiers</h3><p>Official, Verified and Community are set by the index and the review, never by an author's own claim.</p></li>
      <li style="--c: var(--violet)"><h3>Audited at an exact commit</h3><p>Every entry is one repository at one commit. A new version is a new pull request and a new audit.</p></li>
      <li style="--c: var(--pink)"><h3>Takedown by advisory</h3><p>If a listed version turns out to be harmful, a maintainer publishes an advisory and your board tells you. Nothing you installed changes under you.</p></li>
      <li style="--c: var(--amber)"><h3>Every permission shown first</h3><p>Before you install, your board lists everything the entry can read and do, the serious permissions first, and you confirm it.</p></li>
    </ul>
  </div>
</section>

<!--#include cta-->

</main>
<!--#include footer-->
<script>
(function () {
  var input = document.getElementById('lib-url'), note = document.getElementById('lib-note'), key = 'ahq-board-url';
  var empty = note.innerHTML;
  function load() { try { return localStorage.getItem(key) || ''; } catch (e) { return ''; } }
  function clean(v) {
    v = v.trim();
    if (!v) return '';
    if (!/^https?:\\/\\//i.test(v)) v = 'https://' + v;
    try { var u = new URL(v); return u.origin + u.pathname.replace(/\\/+$/, ''); } catch (e) { return null; }
  }
  function apply(board) {
    document.querySelectorAll('.lib-install').forEach(function (a) {
      a.href = board ? board + '/#/' + a.dataset.path : '/start/';
    });
    if (board) { note.textContent = 'Buttons open '; var b = document.createElement('b'); b.textContent = board; note.appendChild(b); }
    else note.innerHTML = empty;
  }
  var saved = load();
  if (saved) { input.value = saved; apply(clean(saved)); }
  document.getElementById('lib-form').addEventListener('submit', function () {
    var board = clean(input.value);
    if (board === null) { note.textContent = 'That does not look like an address.'; return; }
    try { if (board) localStorage.setItem(key, board); else localStorage.removeItem(key); } catch (e) {}
    apply(board);
  });
})();
</script>
</body>
</html>
`;
}

function markdown(all) {
  const recipes = all.filter((e) => e.kind === "recipe");
  const mods = all.filter((e) => e.kind !== "recipe");
  const line = (e) => [
    `- **${e.display}** (${TIERS[e.tier][0]}${e.author ? `, by ${e.author}` : ""}): ${plain(e.summary)}`,
    `  - Needs: ${e.needs.length ? e.needs.map(needText).join(", ") : e.kind === "recipe" ? "nothing to connect" : "see your board"}.${when(e) ? ` Runs: ${when(e).toLowerCase()}.` : ""}`,
    e.sample ? `  - Sample: "${plain(e.sample)}"` : "",
    `  - ${e.tier === "official" ? "Open" : "Install"}: \`<your board>/#/${boardPath(e)}\``,
  ].filter(Boolean).join("\n");
  return `# See what AidenHQ can do for you, then install it in a click.

> ${recipes.length} ready-made recipes and ${mods.length} modules for AidenHQ, each with what it needs, what it sends you and when it runs. Install one from your board in a click; list your own by pull request.

The library lists ready-made recipes and modules. A recipe is one small job on a schedule you choose. Each entry has a tier: **Official** (made and tested by the AidenHQ team), **Verified** (passed the AI audit, then read by an AidenHQ maintainer) or **Community** (passed the AI audit, not read by a person).

Official modules ship with AidenHQ: turn one on from its page under Agents, Modules on your board. To install a listed one, open Agents, Library, or use an entry's link below with your board's address in front. No board yet? See https://aidenhq.ai/start/.

${groupsOf(recipes).map(([, label, list]) => `## ${label}\n\n${list.map(line).join("\n")}`).join("\n\n")}

## Modules

${mods.map(line).join("\n")}

## Publish your own

Anyone can list a recipe or a module by pull request. Publish it in a public repository, then add one entry (your repository and one exact commit) to \`library/marketplace.json\` in the AidenHQ distro repository. An AI audit reads that exact commit for data sent out, credential access, prompt injection and anything the description does not say; a failing audit blocks the listing. It is listed as Community, or Verified once a maintainer has read the version and stamped the pull request. The guide: ${GUIDE}

## How we keep it safe

- **Three tiers**, set by the index and the review, never by an author's own claim.
- **Audited at an exact commit.** A new version is a new pull request and a new audit.
- **Takedown by advisory.** A maintainer publishes an advisory and your board tells you; nothing you installed changes under you.
- **Every permission shown first.** Before you install, your board lists everything the entry can read and do, the serious permissions first.
`;
}

// ---- main (only when run, so a test can import the helpers) ----
const arg = process.argv.indexOf("--fixture");
if (process.argv[1] !== fileURLToPath(import.meta.url)) {
  // imported
} else if (arg > 0) {
  const mods = officialFromDir(process.argv[arg + 1]);
  writeFileSync(FIXTURE, JSON.stringify(mods, null, 1) + "\n");
  console.log(`library: ${mods.length} modules written to web/library-fixture.json`);
} else {
  const all = await load();
  const out = join(here, "public", "library");
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "index.html"), page(all));
  writeFileSync(join(out, "index.md"), markdown(all));
  console.log(`library: page written (${all.filter((e) => e.kind === "recipe").length} recipes, ${all.filter((e) => e.kind !== "recipe").length} modules)`);
}
