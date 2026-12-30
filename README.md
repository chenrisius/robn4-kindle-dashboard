# ROBN4 Kindle Dashboard

Renders 1072 × 1448 grayscale PNGs for a jailbroken Kindle Paperwhite 10
(KOReader) from the `robn4-weather` worker. See [DESIGN.md](DESIGN.md) for the why.

**Two dashboards**, published side by side from one payload and one workflow:

| Target | Output | What it is |
|---|---|---|
| `marine` (default) | `dashboard.png` | New York Harbour: conditions, wind, tide, marine forecast |
| `daily` | `daily.png` | the day: date, weather and wind, sun and moon, week and year progress, two months, dates ahead |

```bash
npm install
node render.js                       # fetch live -> out/dashboard.png
node render.js --target daily        # -> out/daily.png
node render.js --fixture f.json      # render offline from a saved payload
node render.js --save-fixture f.json # stash the live payload
node render.js --out path.png        # choose output
node render.js --keep-html           # leave src/_render.html for debugging
```

Needs Chrome or Chromium. Set `CHROME_BIN` if it isn't in a standard location.
Override the upstream with `ROBN4_URL`.

## Layout

```
render.js                pipeline: fetch -> derive -> inject -> chrome -> sharp
                         one copy of the guards; TARGETS holds what differs
src/derive.js            worker JSON -> marine view model (arithmetic + degradation)
src/daily-derive.js      the same payload + the calendar -> daily view model
src/template.html        the marine design; reads window.__DATA__, renders itself
src/daily-template.html  the daily design, same vocabulary
src/daily.config.json    quotes — content, edit freely
src/fonts/               self-hosted Inter + Literata woff2
web/index.html           the public viewer; tabs between the two
fixtures/                live.json plus synthetic failure states
tools/                   fixture generator
out/                     rendered PNGs (gitignored)
```

Each template is the single source of truth for its design and runs standalone in a
browser (it renders an all-`—` page with no data injected). `render.js` only
substitutes the `window.__DATA__ = null;` line.

**Week numbers come from `weekOfYear` in `derive.js`, which both dashboards
import.** Weeks run Sunday to Saturday and week 1 holds 1 January; not ISO-8601 — see
DESIGN.md §21 and §36 for why. Do not reintroduce a second local copy, or the two dashboards will
start disagreeing about what week it is.

## Testing failure states

```bash
node tools/make-test-fixtures.js
node render.js --fixture fixtures/test-degraded.json --out out/test-degraded.png
node render.js --fixture fixtures/test-alert.json    --out out/test-alert.png
node render.js --fixture fixtures/test-empty.json    --out out/test-empty.png
```

Every fixture works against `--target daily` too, and should be checked both ways.

A fixture is drawn at the time it was saved (its `updated` field), not today, so its
tides and forecasts don't expire. Live data always uses the real clock.

- **degraded** — half the upstream sections `available:false`
- **alert** — gale watch and small craft advisory, stale feed, near-gale wind, waning
  moon, and the longest marine forecast rows
- **empty** — worker answers but says almost nothing

To start from newer data, save a fresh payload and rebuild the other three from it:

```bash
node render.js --save-fixture fixtures/live.json
npm run fixtures
```

Two guards, both exit non-zero and leave the previous PNG untouched:

- **No vital data** — per target, because the two dashboards are about different
  things. Marine refuses when air, wind *and* tide are all empty. Daily refuses
  when there is neither a temperature nor an hourly forecast; its calendar half
  is computed locally and cannot fail, so a weather outage degrades to labelled
  gaps rather than killing a page that is still three-quarters useful.
- **Template script threw** — the page sets `data-render="ok"` when its script
  completes; `render.js` reads that back via `--dump-dom` and refuses to publish
  without it. Catches the half-populated page that would otherwise screenshot
  cleanly and ship silently.

---

## The Kindle plugin

`koreader/plugins/dashboard.koplugin/` — fetches the PNG and shows it full screen.

### Install

1. Connect the Kindle by USB.
2. Copy the whole `dashboard.koplugin` folder into `koreader/plugins/` on the
   device (usually `/mnt/us/koreader/plugins/`).
3. Eject, and restart KOReader.
4. **Tools → ROBN4 Dashboard → Set dashboard URL** — the folder serving
   `dashboard.json` and `dashboard.png`, with no trailing filename.

Optionally bind it to a gesture: **Gesture Manager → (pick a gesture) → General
→ Show dashboard**.

### Try it before deploying anywhere

```bash
npm run render
npm run serve     # prints a http://<your-lan-ip>:8080 URL
```

Put that URL into the plugin with the Kindle on the same wifi. No cloud account
needed to prove the device half works.

### On the device

| Gesture | Effect |
|---|---|
| Tap left third | Refresh now |
| Tap right third | Switch dashboard (marine ⇄ daily) |
| Tap middle third | Close |
| Back | Close |

**Tools → ROBN4 Dashboard → Which dashboard** picks one directly, and
*Show dashboard* names whichever is current. Each dashboard keeps its own cache
file, its own manifest and its own last-checked time, so switching to the other
one never makes it look stale when it isn't. There is also a *Switch dashboard*
action in the Gesture Manager.

The cached image is shown **immediately** on open, then the network is touched
only if the cache is older than `min_interval` (default 600 s). The manifest
(~285 B) is fetched first and the image is downloaded only when its **`sha256`
has changed** — so an unchanged dashboard costs almost nothing. Wifi is dropped
as soon as the transfer resolves, success or failure.

A downloaded image is stored only if it matches the manifest's `sha256`. If it does
not, the previous image and manifest both stay, the plugin says "Downloaded image
did not match its checksum", and the next refresh tries again. `crash.log` prints
`sha256 ok` on `image cached`, or an `image rejected` line. See DESIGN.md §29.

`rendered_at` is the wrong test and is kept only as a fallback for a manifest
published before `sha256` existed. It moves every 15 minutes whether or not a
pixel did, and the daily dashboard carries no clock — its view model is a pure
function of the payload and the calendar date — so overnight it renders
byte-identical for hours. Comparing render times there spent ~48 KB of wifi per
check to redraw an image already on screen.

When the download is skipped the **new** manifest is still stored, so the
staleness badge reports the latest render rather than the last one that happened
to differ. A render that reproduces the same pixels has confirmed them. Because
that removes the only signal a frozen upstream would have given, the daily
dashboard also prints an inverted `FEED 52M OLD` chip whenever the worker says
its feed is not fresh — the marine dashboard has always had one.

If the wind observation is older than `stale_after` (default 1800 s), a
`STALE — wind obs 47m old` badge is drawn over the footer. The marine manifest
dates the observation in `obs_at`; without that field (the daily dashboard, or an
older render) the badge ages the render instead and reads `STALE — 47m old`. A
dashboard left open repaints itself when the badge falls due. See DESIGN.md §24.

### Checking and debugging

```bash
npm run luacheck      # parses against Lua 5.1 and LuaJIT grammars
```

On the device, `koreader/crash.log` carries the plugin's `logger` output —
manifest results, download sizes, and failures. It is the only debugging channel
a Kindle gives you.

**Measured on hardware.** Running on a Paperwhite 10 since 11 Nov 2026. What
`crash.log` recorded over the first day:

| Count | Line |
|---|---|
| 10 | `new render` followed by `image cached` |
| 10 | `never got online; refresh abandoned` |
| 1 | `manifest fetch failed: HTTP Network is unreachable` |

None of the API drift this section used to predict materialised: `key_events`,
`NetworkMgr:turnOffWifi()` and `ImageWidget` scaling all worked as written. The
one real drift was in `_meta.lua` — PluginLoader now warns that a `name` field
`is deprecated and will be ignored`, so that field is gone and the directory
name is used instead. (The `name` inside main.lua's `WidgetContainer:extend{}`
is a different thing and is still required.)

The remaining rough edge is wifi, not KOReader. Roughly half of all refresh
attempts log `never got online`: the radio does not associate before the plugin
gives up, so a refresh often needs a second tap. It degrades the way it was
designed to — the cached image still draws immediately and the staleness badge
reports its true age, so a failed refresh shows an honestly-labelled old
dashboard rather than nothing.

---

## Running it at home

```bash
npm run dev     # auto-render every 15 min + serve out/ on the LAN
```

`npm run serve` on its own only serves files — the PNG stays frozen at whenever
`render.js` last ran, and the device's staleness badge will (correctly) start
complaining. `npm run autorender` is the loop; `npm run dev` runs both.

`INTERVAL_S` overrides the 15-minute cadence. The same loop works as the
scheduler on a server, so no cron is needed there either.

**This only works while the Mac is awake and on the same network.** Making the
dashboard work unattended is the one phase still outstanding — see DESIGN.md §4
for the three hosting options.

---

## Deployed

Live at **https://chenrisius.github.io/robn4-kindle-dashboard/**

Three pieces, each doing one thing:

| Piece | Job |
|---|---|
| Cloudflare Worker cron (`cron/`) | says "now", every 15 minutes |
| GitHub Actions (`.github/workflows/render.yml`) | renders, then force-pushes `out/` to `gh-pages` |
| GitHub Pages | serves the `gh-pages` branch to the Kindle |

**Pages must stay on the branch source.** Settings → Pages → Build and
deployment → Source = *Deploy from a branch*, branch `gh-pages`, folder `/`.
If that is ever switched back to *GitHub Actions*, the workflow keeps pushing
and the site silently stops updating, because nothing would be serving the
branch. The branch is rewritten as a single commit each render, so it has no
history worth protecting — do not enable branch protection on it, which would
block the force-push.

Publishing used to go through `upload-pages-artifact` + `deploy-pages`. That
path broke on 24 Nov 2026 when GitHub's artifact lookup began returning
`Found 0 artifact(s)` for ~14% of runs, seconds after the upload succeeded.
The comment above that step in `render.yml` records why waiting could not fix
it: the lookup deploy-pages uses is a different service from the REST artifacts
API, which was returning the artifact correctly at the same moment.

The push itself can also fail. Three times on 24 Nov 2026 GitHub answered the
force-push with `remote: Internal Server Error` and the ref did not move — no
Pages build was recorded at any of those three timestamps, while every other
quarter-hour built normally, and no GitHub incident covered it. The publish
step therefore retries the push up to four times (5 s, 15 s, 45 s). That is
safe because the commit already exists locally, so every attempt offers the
same SHA: a push that landed but reported an error comes back
`Everything up-to-date`. If all four are rejected the job fails and the
previous render stays live, which is the behaviour we want.

Published files:

| | |
|---|---|
| `index.html` | viewer page — tabs between both dashboards, with render age and status |
| `dashboard.json` | ~290 B manifest the device polls for the marine dashboard |
| `dashboard.png` | 1072×1448, 16-grey, ~70 KB |
| `daily.json` | ~280 B manifest for the daily dashboard |
| `daily.png` | 1072×1448, 16-grey, ~50 KB |

**A failed daily render does not hold back the marine one.** The publish step
force-pushes `out/` as a fresh orphan commit, so a file missing from `out/` is
*deleted* from `gh-pages`. When only the daily render fails, the workflow puts the
previous `daily.png` and `daily.json` back unchanged, original `rendered_at`
included, so the device badges the page by its true age. Marine publishes, and
then the run fails on purpose so the broken daily page is not missed: a red run
can mean marine is fine, so read the last step. If marine fails, or the previous
daily pair cannot be fetched or does not match its `sha256`, nothing is published.
See DESIGN.md §27.

**Why the clock is on Cloudflare.** The first deployment relied on GitHub's own
`schedule` event, which delivered **1 of ~46 slots over 11.6 hours** — a 2%
delivery rate, and that one fired three minutes off its cron time. All 7 pushes
and all 4 dispatches ran in seconds. GitHub
documents `schedule` as best-effort with no delivery guarantee on any plan, so
this was within spec and simply unusable for a dashboard, where the schedule
*is* the product. The render stayed on Actions; only the trigger moved.
Setup, token scope and verification: [`cron/README.md`](cron/README.md).

**It fails closed.** If the worker is unreachable, `render.js` exits non-zero,
the job fails, and the *previous* deployment stays live — a stale dashboard that
admits it beats a broken one. Pages also sets `cache-control: max-age=600`, so
the device can see a manifest up to ten minutes behind the newest render, still
well inside the 30-minute badge threshold.

Running `npm run dev` locally is still useful for design work — it renders and
serves on the LAN without touching the deployment.

### If the dashboard stops updating

Work down the chain. Each step is one command.

**1. Is the published render actually old?** The Worker's health page answers
this without a token and triggers nothing:

```bash
curl -s https://robn4-dashboard-cron.<your-subdomain>.workers.dev
```

`age_minutes` past ~35 means something is genuinely down. The Kindle's own
staleness badge says the same thing from the device side.

**2. Is the cron firing?** A working trigger is a steady run of dispatches:

```bash
gh run list --repo chenrisius/robn4-kindle-dashboard --limit 10
```

All `workflow_dispatch`, 15 minutes apart — good. Nothing recent — watch a live
tick with `cd cron && npx wrangler tail`, which separates "the trigger never
fired" from "the trigger fired and the API call failed". The status code then
localises the fault exactly:

| Code | Cause | Fix |
|---|---|---|
| `401` | token expired or revoked | new token set to *No expiration*, then `cd cron && npm run secret` |
| `403` | authenticates, but lacks `Actions: write` — usually *Public Repositories (read-only)* was picked for Repository access | edit the token in place; nothing to re-store |
| `404` | wrong repo, or `WORKFLOW_FILE` names no file in `.github/workflows/` | fix `wrangler.toml`, redeploy |
| nothing logged | Cloudflare never invoked the Worker | check the cron registered |

Only `404` needs `npm run deploy`. `wrangler secret put` deploys a new version
of the Worker by itself, and editing a token's permissions does not change its
value, so neither case needs a separate deploy. Observed on first setup: a cron tick
reaches the Worker about **1 second** after its slot, so if the tail is silent
15 seconds past the quarter-hour, the trigger is the problem, not the token.

**3. Are the runs failing rather than missing?** Then the render broke, not the
clock — read the failing step in the Actions tab. `render.js` names what went
wrong and refuses to publish a half-built page.

**4. Force one by hand**, any time, from anywhere:

```bash
gh workflow run render.yml --repo chenrisius/robn4-kindle-dashboard
```

GitHub's `schedule` block is still in the workflow as a dormant fallback. It has
fired once in 11.6 hours, so treat it as noise rather than cover. The
`concurrency` group queues a duplicate render instead of racing it, so the
overlap is harmless.

Whatever happens anywhere in this chain, the device never lies about it — the
plugin reads `rendered_at` from the manifest and badges anything older than 30
minutes with its real age.

#### The other option: trigger from this Mac

`tools/com.robn4.dashboard.plist` calls `gh workflow run` every 15 minutes using
the `gh` auth already on the machine — no new credential, nothing stored.

```bash
cp tools/com.robn4.dashboard.plist ~/Library/LaunchAgents/
launchctl load -w ~/Library/LaunchAgents/com.robn4.dashboard.plist
```

Remove it with `launchctl unload -w ~/Library/LaunchAgents/com.robn4.dashboard.plist`.

It only fires while the Mac is awake, which is why Cloudflare got the job. Kept
as a belt-and-braces option: if the token lapses while you are away, loading
this plist is a one-command bridge.
