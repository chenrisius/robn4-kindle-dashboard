# ROBN4 Kindle Dashboard — Design

Target: Kindle Paperwhite 10th gen (PW4), jailbroken, KOReader.
Subject: a marine/sky almanac for New York Harbor, station ROBN4.

---

## 1. What we're building

One screen of pixels: date, time, conditions at Robbins Reef Light, sun and moon,
UV and air quality, tides at The Battery, and the ANZ338 marine forecast.

No calendar, no to-dos — those live on the phone and would be redundant here.
That removal is what makes the rest of this design possible: the three zones it
freed up are now the tide curve.

---

## 2. Decisions locked

| Decision | Choice |
|---|---|
| Rendering | Server renders one 1072×1448 grayscale PNG; thin KOReader Lua plugin fetches and displays it |
| Data | **Single GET** to `robn4-weather.chenrisius.workers.dev` |
| Render host | GH Actions cron → Pages (free, serverless), or a small box with Chromium |
| Usage | Glanced at a few times a day; refresh-on-open |

### What the existing worker changes

The whole data layer disappears. One unauthenticated GET returns everything —
`station`, `wind`, `air`, `pressure`, `water`, `visibility`, `tide`, `current`,
`forecast`, `waves`, `seas`, `moon`, `sun`, `uv`, `aqi`, `alerts`, `feed_status`,
`hourly`, `wind_forecast`, `verdict`. No API keys, no credentials, no fan-out,
no per-source failure handling in the renderer — the worker already did it.

Two consequences worth stating plainly:

- **There are no secrets any more.** The earlier design needed an Apple
  app-specific password in cloud storage to reach Reminders over CalDAV. Dropping
  calendar and to-dos deleted that entire risk. Nothing on this dashboard is
  private, so the PNG endpoint does not need a token and can be served publicly.
- **The renderer can be stateless and free.** With no secrets and one upstream
  call, GitHub Actions on a cron is sufficient — no VPS, no container registry,
  nothing to patch.

---

## 3. Device constraints that drive the design

| Property | Value | Consequence |
|---|---|---|
| Resolution | 1072 × 1448, portrait | Fixed canvas, rendered 1:1, never scaled |
| Density | 300 ppi | Content area is a **3.3″ × 4.6″ postcard** — think pocket almanac |
| Greys | 16 levels, non-linear gamma | Black, white, and two greys. Mid-grey text reads as mud |
| 1 px | 0.085 mm | Hairlines vanish: minor rules 2 px, major rules 4 px |
| Large grey fills | Mottle badly | Use hatch, whitespace and rules — never grey blocks |
| Ghosting | Partial refresh smears | Full refresh on every update |
| No colour | — | Contrast is the only emphasis channel |

**Hatch is the grey substitute.** Three places need a "more/less" ramp with no
colour and no flat grey: night in the daylight band, the unlit limb of the moon,
and the UV/AQI index scales. All three use the same 45° hatch at varying density
(white → 1.5 px → 3 px → 5 px → solid). One visual language: *hatch means less
light, or worse air*.

---

## 4. Architecture

```
  robn4-weather.chenrisius.workers.dev   (already exists, public, no auth)
                     │  one GET, ~91 KB JSON
  ┌──────────────────▼─────────────────────┐
  │ RENDERER  (GH Actions cron, every 15m) │
  │   fetch JSON → derive → Jinja/JS tmpl  │
  │   → headless Chromium 1072x1448        │
  │   → PIL: grayscale, optional dither    │
  │   → publish dash.png to GitHub Pages   │
  └──────────────────┬─────────────────────┘
                     │ HTTPS, ETag-aware
  ┌──────────────────▼─────────────────────┐
  │ KOReader plugin (dashboard.koplugin)   │
  │  wifi up → GET → cache → full refresh  │
  │  → wifi down → draw live clock on top  │
  └────────────────────────────────────────┘
```

**Derived on the renderer, not in the worker:** day/week/day-of-year arithmetic,
day length and dark length from `sun`, the tide curve interpolation, "in 2h 38m"
countdowns recomputed at render time, and Beaufort/sea-state phrasing.

**Three host options**, in the order I'd try them:

1. **GitHub Actions + Pages.** Free, no server, no secrets. The catch: scheduled
   workflows are best-effort — 5–20 min late is normal — and Actions pauses cron
   on repos with 60 days of no activity. For a dashboard you glance at, fine.
2. **Fly.io / small VPS with Chromium.** ~$4/mo, reliable 15-minute cadence,
   something to maintain.
3. **satori + resvg-wasm inside the existing worker.** Zero extra
   infrastructure, renders PNG in the Worker with no browser. The cost is design
   freedom: satori supports a flexbox subset only — no CSS grid, no
   `repeating-linear-gradient`. The three grid zones and every hatch would have
   to become inline SVG. Worth it only if host maintenance becomes annoying.

---

## 5. Layout

Canvas 1072 × 1448. Margins 44 side, 40 top, 36 bottom → content 984 × 1372.

```
WEDNESDAY                                            18:52
11 November 2026                               updated 18:52
Week 46 · Day 315 · 50 days left
═══════════════════════════════════════════════════════════
ROBN4 · ROBBINS REEF LIGHT · OBS 18:42          [FRESH 10M]
  58°F  High 63° 14:54  │  ↑  12.6 kt  Gust 14.8 kt
        Low  51° 06:30  │           From S · 182°
        Dew 49° RH 75%  │           Force 4 moderate
  PRESS 1011 mb 29.85″ │ VIS 8.7 nm │ WATER 59.4°
───────────────────────────────────────────────────────────
  ◐  Waxing crescent 8%  │ RISE 06:39   SET  16:43
     Rise 10:07 Set 18:57│ CIVIL 17:12  NAUT 17:45
     Full moon Nov 24    │ LENGTH 10h04 DARK 13h56
  ███████▨░░░░░░░░░░░░░░░░░░▨████████│███████    24h band
───────────────────────────────────────────────────────────
  UV  0 Low    peak 1.1  │  AQI 51 Moderate  PM2.5 20
  ▭▨▨▩▩▩███               │  ▭▨▨▩▩▩███
═══════════════════════════════════════════════════════════
TIDE · THE BATTERY                        MLLW · next 24 h
  3.71 ft flooding ↑  │ HIGH 21:30 4.15 ft  in 2h 38m
                      │ LOW  03:33 0.70 ft  +8h 41m
                      │ HIGH 09:38 5.02 ft  +14h 46m
      ╭──╮                  ╭──╮                          curve
  ╶───╯  ╰────╮        ╭────╯  ╰────╮        ╭──
  CURRENT 0.35 kt ebb SSW · slack 19:27 · flood 22:14
───────────────────────────────────────────────────────────
MARINE · ANZ338 NEW YORK HARBOR             issued 18:08
TONIGHT [S 5–10 kt][≤1 ft]  S winds 5 to 10 kt, becoming…
THU     [E 10–15 G20][1–2 ft] E winds 10 to 15 kt with…
───────────────────────────────────────────────────────────
50 DAYS LEFT · 86%  ▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌│┆┆┆┆
72% · wifi off           robn4-weather v3.18.1 · AQI fallback
```

### The vertical budget — the most useful constraint in the design

Every zone has a hard pixel height and clips. These must sum to **1372**:

```
header 150 · rule 32 · conditions 250 · rule 24 · sky 200 · rule 24
windfc 134 · rule 32 · tide 290 · rule 24 · marine 180 · footer 32
```

Adding anything means taking pixels from something already on the page. This is
deliberate: on a postcard, every addition should have to argue against an
incumbent.

---

## 6. Widget notes

**Conditions.** Temperature and wind get equal visual weight — for a harbour
station the wind *is* the headline. Wind shows speed, gust, direction in degrees
and Beaufort force together, because 12.6 kt means something different at
gust-factor 1.17 than at 1.5. The arrow points downwind (rotated `dir + 180°`)
while the label says "From S", so the picture and the words can't be confused.
Pressure, visibility and water temperature sit in a quieter strip: they matter,
but you read them second.

**Freshness is a first-class element.** The worker reports `feed_status` with
age and thresholds, so the station line carries a boxed `FRESH 10M` chip that
becomes `STALE 52M` past the threshold. A marine dashboard that silently shows a
two-hour-old wind reading is worse than one showing nothing.

**Sun.** Rise, set, civil and nautical dusk, day length and dark length. The 24 h
band underneath is the part you actually read at a glance: night solid, civil
twilight hatched, day white, a 4 px now-marker and a tick at solar noon.

**Moon.** Terminator drawn as exact geometry — a half-ellipse of semi-minor axis
`r·|1−2f|`, sweep flipping at `f = 0.5`, mirrored for waning. Lit limb is
paper-white with a 3 px outline, unlit is hatched. Note the worker's `phase`
(0.091) is the *cycle position*, not illumination; the disc must be drawn from
`illumination_pct` (8%) with waxing/waning taken from `phase < 0.5`.

**UV and AQI.** A bare number is meaningless without its scale, so each sits on a
banded bar with a marker triangle — UV against 0–11+, AQI against the 6 EPA
bands. The band word ("Low", "Moderate") comes straight from the worker.

**Tide.** The centrepiece, and the one thing here that genuinely needs a chart.
The next three extremes as text, plus a 24-hour curve interpolated cosine-wise
between successive extremes — which is how tide curves are actually drawn. Highs
are filled dots, lows hollow, every extreme labelled with height, and `NOW` is a
heavy rule at the left edge. Below it, the tidal *current* (a different thing
from tide height, and the one that matters under way): speed, set, and the next
slack.

**Marine.** ANZ338 verbatim, because NWS marine wording is precise and
paraphrasing it would be a disservice. Parsed wind and wave chips sit in front
for glanceability; the raw text is clamped to two lines.

**Year.** Compressed to a single 44 px strip — "50 days left · 86%" with a
52-week tick bar. It earned less space than it had when the page was emptier.

---

## 7. Typography and ink

- **Inter** — all numerals, labels, data. Tabular figures throughout.
- **Literata** — date headline, phase names, marine forecast prose.

| Role | Size | Weight |
|---|---|---|
| Hero (clock, temp, wind, tide) | 76–116 | 300 |
| Date headline | 52 | 400 Literata |
| Section value | 25–31 | 400 |
| Body / forecast prose | 23 | 400 Literata |
| Secondary | 19–22 | 400 |
| Label caps | 18–21 | 600, tracked .12–.14em |

```
--paper #FFFFFF   --ink #000000   --ink-2 #3A3A3A (never below 19px)   --rule #9A9A9A (rules only)
```

---

## 8. Refresh, power, staleness

The render is up to 15 minutes old at best, hours if a fetch fails — so **the
clock is not baked into the PNG.** The image reserves a blank rectangle; the
plugin draws real `HH:MM` from the device clock. The `updated 18:52` line beneath
comes from the PNG, so the gap between the two numbers *is* the staleness
indicator.

On open: show cache immediately → `NetworkMgr:runWhenOnline()` → conditional GET
→ `304` done / `200` cache + full refresh → wifi down. On failure, keep the
cached image and overlay a `STALE 2h 14m` badge. Skip the network entirely if the
cache is under 10 minutes old. Wifi is the dominant power cost, so it goes down
the moment the GET resolves.

**Nearly free bonus:** write the fetched PNG to KOReader's custom screensaver
path, and closing the cover leaves the dashboard on screen at zero battery cost.

---

## 9. Failure modes

| Failure | Behaviour |
|---|---|
| Worker returns `ok:false` or a section `available:false` | That zone renders its frame with `—`; footer names the degraded source |
| Feed stale per `feed_status` | `STALE 52M` chip replaces `FRESH`; observation values stay but are marked |
| AirNow down (already happening) | Footer says `AQI open-meteo (AirNow down)`, from `aqi.fallback_reason` |
| Worker unreachable | Previous PNG retained; renderer refuses to overwrite |
| Device offline | Cached PNG + plugin staleness badge |

Stale data clearly labelled beats no data; both beat wrong data shown as current.

---

## 10. Build order

| Phase | Deliverable | State |
|---|---|---|
| 0 | Pixel-exact mockup at 1:1 with live values | **done** |
| 1 | Template parameterised from worker JSON; fonts self-hosted | **done** |
| 2 | Grayscale pass: 16-level palette, no dither (225 KB -> 68 KB) | **done** |
| 2b | Wind forecast (block strip); UV/AQI demoted to the strip; render-error guard | **done** |
| 3 | GH Actions cron + Pages publish | **done — live** |
| 4 | KOReader plugin: fetch, cache, full refresh, staleness badge | **done — ran clean on hardware** |
| 5 | On-glass tuning: contrast, hatch pitch, type sizes | **done — hatch and type held at 300ppi; chart replaced by blocks** |

Phase 5 matters more than it looks. Every e-ink decision above is a prediction;
the panel is the only authority. Expect to redo the hatch pitch — 1.5 px lines
may well disappear — and bump two or three type sizes.

---

## 11. Open questions

1. **`verdict`** — the worker computes a go/caution/no-go sailing call against
   J/24 thresholds, with flags. It is clearly the point of the original
   dashboard. Not included here because you didn't ask for it; a chip in the
   header would cost ~40 px and could replace the year strip.
2. **Time format** — 24 h throughout at the moment. Confirm, or switch to 12 h.
3. **Temperature** — °F, matching the worker. Confirm.
4. **Unused data worth a slot?** `waves` (1 ft now, 2 ft peak 07:00), `seas`
   (1.6 ft at the Harbour Entrance buoy), `hourly`/`wind_forecast` (25 h series
   that would make a good sparkline), and `alerts` (currently 0 — but it needs a
   designed treatment for when it isn't).
5. **Refresh cadence** — 15 min assumed. Tides and marine move slowly; wind does
   not.

---

## 16. Adding the wind forecast — what it cost

The 25-hour `wind_forecast` series earned a slot. The page was already full at
1372 px, so it was paid for by evicting two things:

| Evicted | Pixels | Real cost |
|---|---|---|
| 52-week tick strip | 44 | **None.** The header meta line now reads "Week 46 · Day 315 · 50 days / 7.1 weeks left in 2026" — every fact the strip carried is still there in words. Only decoration was lost. |
| UV + AQI banded scales | 90 | **Modest.** UV and AQI moved into the conditions strip as compact cells: `UV 0 Low`, `AQI 51 Moderate`. They lose the proportional band bars, so you can no longer see *where in the range* a value sits — but the band word was always doing most of that work. |

A third, smaller cost: the strip now carries five cells instead of three, which
forced `inHg` out of the pressure cell. It shows `1011 mb ↓`. The millibar value
and the trend direction are what you act on; the inches reading is a lookup.

### What the chart can and cannot do

It gets 134 px — about 88 px of actual plot once the heading and hour labels are
taken out, dropping to ~44 px when an active alert claims its bar back. Over a
0–35 kt range that is roughly 2.5 kt per 10 px.

So it reads as **shape, not value**: "calm tonight, building through tomorrow
morning, gusting 30 by evening" is legible at a glance. Reading the forecast
speed at 14:00 off the trace is not. The design leans into that — the gust
envelope is hatched rather than plotted as a second line, direction arrows are
placed every four hours rather than hourly, and only the top gridline is
labelled, because at 88 px tall the 10 kt lines sit 17 px apart and stacked
labels collide.

If reading values matters more than reading shape, the honest fix is not more
tuning — it is the **two-page layout** from §5: the renderer emits two PNGs and
the plugin flips on a right-edge tap. The wind forecast would get a full screen,
and the UV/AQI scales and year strip could come back.

### A failure mode this exposed

Removing the year strip left `$('year').classList.add('off')` in the alert
branch. On the one code path that ran it, `null.classList` threw, aborting the
template script mid-way — and the renderer **still exited 0 and wrote a
plausible-looking PNG** with most of its text silently missing.

The template now wraps its whole script in try/catch, sets
`data-render="ok"` on completion, and paints a black `RENDER ERROR` banner on
failure. `render.js` passes `--dump-dom` alongside `--screenshot` (one Chrome
run gives both) and refuses to publish unless it sees the marker. A half-built
page that screenshots cleanly is the worst failure this system can have; it is
now impossible to ship one.

---

## 17. The device half

### The clock problem, resolved differently than planned

§8 proposed that the plugin draw a live `HH:MM` natively into a blank rectangle
reserved in the PNG. In practice that requires matching Inter Light at 116 px
with a KOReader font face, positioned to the pixel — unverifiable without the
device, and ugly when it is a little off.

The shipped answer keeps the honesty guarantee at a fraction of the risk: the
PNG keeps its baked clock, and the plugin draws a **staleness badge** over the
footer whenever the image is older than `stale_after`. You are never misled,
because the moment the clock could be wrong, there is a badge saying so. A small
bordered badge is forgiving about font metrics in a way a 116 px numeral is not.

The live-clock overlay remains a possible refinement once the plugin has been
tuned on glass.

### The manifest

`render.js` writes `dashboard.json` (~215 B) next to the PNG:

```json
{"rendered_at":1794443451,"rendered_iso":"...","width":1072,"height":1448,
 "bytes":71543,"image":"dashboard.png","worker_version":"3.18.1",
 "feed_level":"fresh","summary":"58F 11.3kt tide 3.91ft"}
```

It does two jobs. The device polls it instead of the image, so an unchanged
dashboard costs 215 bytes rather than 70 KB of wifi time. And it carries
`rendered_at` from the renderer, so staleness is judged against when the page was
actually built rather than against an HTTP header or the device's own guess.

### What is verified and what is not

Verified here: both Lua files parse against the 5.1 *and* LuaJIT grammars; every
identifier resolves to a local, so no module name is typo'd; all 30 requires are
used; the local server serves the manifest and image correctly and rejects path
traversal.

Not verified: **anything that needs a Kindle.** KOReader's widget APIs and
`NetworkMgr` change between releases. The three most likely to need adjusting are
`key_events` (its table format changed), `NetworkMgr:turnOffWifi()` (guarded with
an existence check, but it may fight KOReader's own wifi management), and
`ImageWidget` scaling — the PNG is exactly 1072×1448 so the scale factor should
resolve to 1 and resample nothing, but that is an assumption until seen.

A note on the Lua check: `\u{XXXX}` string escapes are a LuaJIT extension that
plain Lua 5.1 rejects. The first draft used one for the badge's em dash. It now
uses a literal UTF-8 em dash, which is just bytes and works under either.

### API verification against the actual device (KOReader v2026.07.2)

The Kindle ships KOReader's full Lua source, so the three risks flagged above
were checked against the real frontend rather than guessed:

| Flagged risk | Verdict |
|---|---|
| `key_events` table format | **Correct as written.** `Close = { { Device.input.group.Back } }` is exactly what `imageviewer.lua` and `bookmapwidget.lua` use in this release. |
| `NetworkMgr:turnOffWifi()` | **Exists and is implemented.** The base class declares an empty stub; `frontend/device/kindle/device.lua:441` provides the real Kindle implementation. `isWifiOn` is aliased to `sysfsWifiOn`. |
| `ImageWidget` scaling | **Was wrong — fixed.** With `width`/`height` set and `scale_factor` nil, ImageWidget *stretches to those dimensions ignoring aspect ratio*, taking a resample path even at 1:1. Now passes `scale_factor = 1`, which keeps the native bitmap with no resampling at all — the thing that preserves 300 ppi hairlines and the hatch. The manifest's `width`/`height` are compared against the panel first, falling back to `scale_factor = 0` (best fit, aspect preserved) if a render is ever not panel-sized. |

Also confirmed present on device: `OverlapGroup`, `BottomContainer`,
`RightContainer`, `GestureRange`, `Dispatcher`; `Size.border.thick` and
`Size.padding.small`; `Dispatcher:registerAction(name, value)`;
`socketutil:set_timeout(block, total)` and `reset_timeout()`;
`registerToMainMenu(widget)`; and `common/rapidjson.so`, so JSON decoding takes
the fast path rather than the dkjson fallback.

What remains genuinely untested is only what needs the thing switched on:
whether the hatch survives the panel's 16 grey levels, whether contrast and type
sizes hold up at 300 ppi, and whether the refresh behaviour feels right.

### First run on hardware (11 Nov, KOReader v2026.07.2)

It worked on the first attempt. From `crash.log`:

```
19:45:08 WARN  PluginLoader: dashboard name in _meta.lua, is deprecated and will be ignored.
19:47:36 INFO  dashboard: new render 2026-11-12T00:39:51.461Z - 57F 11.5kt tide 4.21ft
19:47:36 INFO  dashboard: image cached, 70681 bytes
```

No Lua errors, no tracebacks. The manifest-then-image flow, the cache write and
the logging all behaved. Two things came out of the log that were worth fixing:

**1. `name` in `_meta.lua` is deprecated.** `pluginloader.lua:256` explicitly
discards it and warns on every startup. Removed — the directory name is used
instead. (The `name` in `main.lua`'s `WidgetContainer:extend{}` is a different
field and is still required.)

**2. A failed refresh was completely silent.** The log shows two
`NetworkMgr:enableWifi: Connection failed!` entries at 20:08 with *no* dashboard
line after them. Reading the source explains why — `runWhenOnline`'s own
documentation says:

> If you're currently connected but without Internet access, it will just
> attempt to re-connect, *without* running the callback.

So when wifi fails to associate, our callback never fires: the user taps refresh
and gets nothing at all — no image change, no error, no indication the tap
registered. The obvious alternative, `goOnlineToRun`, is the wrong tool: it
blocks the UI, kills pending callbacks, and only works when `wifi_enable_action`
is `turn_on`.

The fix keeps `runWhenOnline` and adds a deadline. A `started` flag is set on
entry to the callback, and a 25-second `UIManager:scheduleIn` reports failure if
it was never set. Because the flag is set on *entry*, a merely slow fetch cannot
trip it — only never getting online does.

This is the class of bug that only ever appears in the field: everything is
correct, nothing throws, and the feature just quietly does nothing.

---

## 18. The wind forecast, second attempt

§16 admitted the line chart read as shape, not value — 88 px over a 0–35 kt
range is about 2.5 kt per 10 px. On glass that turned out to be the weakest
thing on the page, so it was rebuilt as blocks, following the pattern from the
existing ROBN4 web dashboard.

**Why 12 blocks and not 24.** 24 columns in 984 px is 41 px each, which cannot
hold a number like `11.5` at a legible size. Twelve two-hour blocks give 76 px
per column — comfortable for a 28 px figure — and still cover the full 24 hours.

**Each block reports its maximum, not a sample.** Sampling the hourly series
every two hours would silently drop any peak falling between samples, which on a
wind forecast is the one thing you cannot afford to lose. Each block carries the
highest wind and highest gust inside its window, and the direction arrow comes
from the hour that produced the peak wind.

**The gust chip breaks the hatch convention, deliberately.** Everywhere else on
the page, more ink means less light or more intensity — the moon's unlit limb,
night in the daylight band, the old index scales. The gust chip carries a
*number*, and text over a hatch pattern is unreadable on e-ink. So intensity is
encoded as border weight and inversion instead, on Beaufort boundaries:

| Gust | Chip |
|---|---|
| < 17 kt (below F5) | thin border, regular weight |
| 17–27 kt (F5–F6) | heavy border, semibold |
| ≥ 28 kt (F7+) | solid black, reversed out |

Three states rather than five, because legibility beat granularity. The
underlying `band` value in the view model still has all five levels, so a future
layout with more room can use them.

**It degrades better than the chart did.** When an active alert claims its 44 px
back, the arrows drop out and the type tightens, but all twelve blocks and every
number survive — where the line chart simply became an illegible 44 px smear.

Read across the live strip and the forecast tells itself: `4.7 4.3 2.7` with
thin chips overnight, climbing through `9.0 9.1 9.3`, then `14.0 14.7` under
solid black chips at `30` and `32` by evening.

---

## 19. Moving the clock off GitHub

The design assumed the hosting choice could own the schedule too. That was the
one wrong call in the deployment, and it was wrong in a way worth recording,
because the symptom looked exactly like the failure mode the whole staleness
system was built to expose.

**What happened.** The dashboard rendered perfectly and then stopped updating.
Not broken — frozen, with a correct-looking page from 20:39 and a device badge
honestly reporting its age. The tally after 3h20m:

| Trigger | Fired |
|---|---|
| `push` | 7 of 7 |
| `workflow_dispatch` | 4 of 4 |
| `schedule` | **1 of ~46** |

Eleven for eleven on everything that wasn't the scheduler. One for forty-six on
the scheduler, across two cron expressions and 11.6 hours — and that single
delivery landed three minutes off its slot. A 2% delivery rate is not a slow
scheduler; it is an absent one that occasionally remembers.

**What it wasn't.** Workflow on the default branch, API reporting
`state=active`, not a fork, valid YAML, no 60-day inactivity disable. The usual
suspects were all cleared. Offsetting cron to `7,22,37,52` to dodge the
top-of-hour stampede — the documented mitigation — changed nothing, because the
runs were not being delayed. Forty-five of forty-six were never created.

**The reasoning error.** GitHub's docs say `schedule` "can be delayed during
periods of high loads" and guarantee no delivery on any plan. That was read as
a latency caveat and mitigated as one, with a staleness badge to tell the truth
about late renders. But for a dashboard the schedule is not a supporting detail
— it *is* the product. A renderer that produces a perfect PNG on demand and a
device that honestly reports a six-hour-old image still add up to a dashboard
nobody wants. Best-effort was the wrong reliability tier for the one component
that had to work unattended, and no amount of honesty downstream fixes that.

**The fix: separate the clock from the renderer.**

```
Cloudflare cron  ->  workflow_dispatch  ->  Actions renders  ->  Pages  ->  Kindle
   (says "now")        (the one API call)     (unchanged)
```

Cloudflare delivers cron triggers; `workflow_dispatch` fired 4 of 4. Compose the
two and the dashboard runs on the paths that were observed to work, rather than
on the one that was not. Everything downstream is untouched: same `render.js`,
same workflow, same Pages deployment, same plugin.

**What it costs.** One credential, where the project previously had none — a
GitHub fine-grained token, scoped to Actions: write on this single repository,
stored as a Worker secret. That is the honest price, and the reason GitHub's own
scheduler was given every chance first. The scope is as small as the grant can
be made: that token can start a workflow in one repo and do nothing else. Not a
classic `repo` token, which would carry write access to everything.

**Three ways the new single point of failure announces itself.** A token has a
finite life, so the day it expires is a scheduled outage:

- the device badges the image with its real age — the failure the user sees;
- the Worker's health page flips `healthy: false`, from the public manifest and
  no token at all;
- `wrangler tail` prints `dispatch failed 401`, naming the cause.

The first one is what mattered. Throughout the outage the Kindle kept telling
the truth about what it was showing, which is why the problem was diagnosable at
all rather than a dashboard quietly lying about the tide.

**What stayed.** GitHub's `schedule` block is still in the workflow, dormant,
with the `concurrency` group making a duplicate render harmless on the rare
occasion it does fire. The launchd plist stays too, uninstalled, as a one-command bridge
that needs no credential — useful precisely when the token is the thing that
broke.

**Measured, after the switch.** Cloudflare fired its first slot one second late:

| | |
|---|---|
| cron slot | 14:30:07Z |
| Worker invoked | 14:30:08Z (+1.0 s) |
| GitHub run created | 14:45:18Z (next slot, after a token fix) |
| published | 14:45:26Z |

Against GitHub's one delivery in forty-six, that is the whole argument. The
15:00 slot is not an improvement on the 14:30 slot — it is the point: a clock
that is boring is a clock that works.

**Two things went wrong in the setup, and both are worth recording because
neither was a code fault.**

The first was mine to own: the token was stored as the secret *name* rather than
its value. Secret names are not secret — they appear in `wrangler secret list`,
in deploy output and in the dashboard — so the token had to be revoked and
replaced. The cause was ergonomic. A copyable one-liner ending in
`secret put GITHUB_TOKEN` invites pasting the token onto the end of it. The fix
is to remove the choice: `npm run secret` hardcodes the name, so the only thing
left to type is the hidden prompted value.

The second was a permission, and the useful part is how cheaply it localised.
`403 Resource not accessible by personal access token` means the token
authenticated and was then refused, which is a different fault from `401` (bad
token) and `404` (wrong repo) — one glance, no guessing. The underlying trap:
choosing *Public Repositories (read-only)* for Repository access grants
read-only no matter what the Permissions section then says.

**And one design idea that did not survive contact.** The health page reports
`token_bound`, which was true throughout the 403 and therefore told nobody
anything. The obvious fix — probe the token with a cheap authenticated read —
is worse than nothing: on a *public* repo even a read-only token passes such a
read, so the page would have shown a green light on a chain that could not
dispatch. There is no introspection endpoint for a fine-grained token's
permissions, so the only honest test of "can this token dispatch" is
dispatching. A health page can report the last *observed* dispatch outcome; it
cannot predict the next one. Reporting history beats asserting capability.

## 20. The cache that undid the honesty

Every layer of this project was built to be honest about staleness, and the
layer that finally lied was the one nobody thought of as a layer at all.

**What happened.** Tapping refresh downloaded the new render and left the old
one on screen. Not a failed fetch — a successful one. `crash.log` recorded ten
`new render` lines each followed by `image cached`, the manifest in
`settings/dashboard.lua` held the newest `rendered_at`, and the PNG on disk
matched the live manifest byte for byte at 67427 bytes. The data was always
right. The pixels were hours old.

**What it wasn't.** Not the network: the downloads are in the log. Not
`min_interval` gating the tap — `on_refresh` calls `show(true)` and `force`
short-circuits the freshness check. Not `fetch()`, which writes to
`dashboard.png.part` and only `os.rename`s on success. Not `render()`, which
closes the previous view before building a new one. Every piece the project
owns did its job.

**The mechanism.** `ImageWidget` caches decoded bitmaps, and the key is built
in `frontend/ui/widget/imagewidget.lua:147`:

```lua
local hash = "image|"..self.file.."|"..tostring(width).."|"..tostring(height).."|"..(self.alpha and "alpha" or "flat")
```

No mtime. No size. No content hash. Two further details make that key a
constant here: the cache path never changes, and because `scale_factor` is
always non-nil in this plugin, `imagewidget` deliberately leaves `width` and
`height` out of the key. So every refresh computes

```
image|/mnt/us/koreader/cache/dashboard/dashboard.png|nil|nil|flat
```

and `ImageCache:check(hash)` hands back the first decode of the session,
forever.

**Why it survived development.** The cache lives in RAM, so restarting
KOReader clears it — and the bug needs two renders inside one session to appear
at all. Segmenting `crash.log` by KOReader's startup banner shows development
never produced that condition:

| Session | Began | Renders downloaded | Renders displayed |
|---|---|---|---|
| 14 | 11/11 19:45 | 1 | 1 |
| 15 | 11/11 20:22 | 1 | 1 |
| 17 | 11/11 20:43 | 1 | 1 |
| 18 | 11/11 21:49 | 3 | **1** |
| 19 | 11/11 23:15 | 4 | **1** |
| 20 | 11/12 16:20 | 2 | **1** |

Sessions 14 through 17 are the hardware tests, one render each, KOReader
restarted between them — all correct, and all blind to the defect. Session 19
ran about seventeen hours and showed the 09:40Z render the whole way while
three newer ones landed on disk behind it.

**Why this was worse than a stale picture.** `badge_text` is derived from the
manifest, and the manifest updated correctly. So the stale image was drawn with
a fresh, badge-free footer: the device asserting the picture was current while
showing numbers hours old. That is precisely the failure §19's whole staleness
apparatus exists to prevent, arriving from the one direction it was not
watching.

**The fix.**

```lua
file_do_cache = false,
```

KOReader documents it as "Whether BlitBuffer rendered from file should be
cached", default `true`. It is the correct setting here on its own merits,
independent of the bug: a 1072x1448 one-shot bitmap is roughly 1.5 MB of a
shared cache budget, evicting icons to hold something replaced every fifteen
minutes. It also sets `_bb_disposable`, so the buffer is freed when the view
closes rather than held for a hit that would be wrong anyway.

Before trusting it, the layer underneath was checked too:
`RenderImage:renderImageFile` does a plain `io.open` / `read("*a")` / decode on
every call, and its only mentions of caching are comments saying it deliberately
does not. One cache layer, now bypassed. A fix that removed one of two would
have looked identical and failed later.

**The lesson, which is not "caches are tricky".** The staleness defences are
all computed from metadata — `rendered_at` from the manifest, compared against
the device clock, rendered as a badge. The thing being defended is a bitmap.
Nothing in the system ever compared those two against each other, so a fault
that corrupted only the bitmap passed every check and inherited the badge's
credibility. A guarantee derived from metadata cannot detect a failure in the
payload; it can only vouch for the metadata, and it will vouch just as
confidently when the payload is wrong.

The cheap version of that check, worth having if this ever recurs: the manifest
already carries `bytes`, so the plugin could compare it against the size of the
file it is about to display and refuse to draw a mismatch. That catches a
truncated or wrong-file case. It would *not* have caught this one — the file on
disk was always correct — which is the sharper point. The corruption was between
the file and the screen, a span nothing was instrumented to observe.

---

## 21. A second dashboard, and the week it disagreed about

The brief was a daily page: date, how much of the week and year is gone, a small
calendar, the weather we already fetch, the next federal holiday, a habit
checklist, a quote. Three layouts were drawn and rendered through the real
pipeline — not mocked in a design tool, because the only honest preview of an
e-ink page is a 16-grey PNG at 1072 × 1448. The almanac layout won: a masthead
date, a two-column body with the day on the left and the sky on the right, then
the habits full width.

### What was already there

Nothing new had to be fetched. Every weather item on the list was already in the
ROBN4 payload and simply unused by the marine dashboard: `air.humidity_pct`,
`pressure.inHg` and `.trend`, `aqi.current` and `.band`, `sun.sunrise_local` and
`.sunset_local`, the whole `moon` block including `next_full_local`, and
`hourly.periods` — 25 hours of conditions and temperatures that the marine page
never shows. The second dashboard is almost entirely a second *view* of data the
first one already pays for.

Federal holidays are computed, not fetched. The rules are arithmetic — fixed
dates plus nth-weekday-of-month — and 5 U.S.C. 6103's observance shift (Saturday
→ the Friday before, Sunday → the Monday after) is four lines. A network call
here would have added a failure mode to replace a calculation that cannot fail.

### One renderer, two targets

The temptation was `render-daily.js`. Everything below the view model — finding
Chrome, the `data-render` guard, the canvas-size check, the 16-grey reduction
with dithering off, the manifest — is failure handling that took §13, §16 and
§20 to get right. A copy would have been a second place to forget to fix. So
`render.js` grew a `TARGETS` table holding only what genuinely differs: the
template, the derive function, the output name, the fail-closed guard, and the
one-line summary.

The guards had to differ. The marine dashboard is worthless without water, so it
refuses when air, wind and tide are all empty. The daily dashboard's left column
is computed locally and *cannot* fail, so refusing on a weather outage would
throw away a page that is still three-quarters useful; it refuses only when there
is neither a temperature nor an hourly forecast, and degrades everything else to
labelled gaps. Same policy, different vital signs.

### The coupling that is deliberate

Both dashboards must render or neither is published. That is not conservatism,
it is a property of §19's publishing model: the workflow force-pushes `out/` as a
fresh orphan commit, so a file missing from `out/` is **deleted** from
`gh-pages`. A failed daily render would not leave a stale daily dashboard — it
would leave a 404, and a device showing nothing at all. Failing the job keeps the
previous commit, with both dashboards, live and intact.

The cost is real and worth stating: a bug in the daily renderer stops the marine
one updating too. That is the right trade while they share one payload and one
publish. It is the first thing to revisit if they ever diverge.

### The week they disagreed about

The daily dashboard shipped its own week number, and the first side-by-side
render showed the marine page saying **Week 49** and the daily page saying
**Week 48** on the same device, on the same day.

The marine dashboard had always used ISO-8601. The daily one had deliberately
not, because ISO is wrong for a panel that prints a week number next to a date:
under ISO, 1 January 2027 falls in 2026-W53, so the page would have read
"Week 53 · 52.0 weeks left in 2027" on New Year's Day. The question a
year-progress bar answers is *how much of the year is left*, and the answer on
1 January is *all of it*.

So the bug was not that the daily dashboard chose wrong. It was that the choice
had been made twice. ISO was not a deliberate decision on the marine page either
— it was the obvious thing to reach for, and it carried the same New Year's wart
unnoticed for the whole life of the project, because nobody had looked at the
dashboard on 1 January.

`weekOfYear` and `weeksOfYear` now live in `derive.js` and both dashboards import
them. Weeks are counted from 1 January: a partial week at each end, monotonic,
which is what a progress bar needs. The visible effect is that the marine
dashboard's week number is now sometimes one lower than it used to be. That is a
change to a working page that nobody asked for, and it is still correct to make
it — two dashboards on one device that disagree about what week it is are worse
than either answer alone.

**The lesson is the one §20 taught in a different key.** There, a guarantee
computed from metadata could not see a fault in the payload. Here, a fact
computed twice was free to come out two ways. A second implementation of
something is not duplication to be cleaned up later; it is a disagreement
waiting for a date when the two copies happen to differ.

### Boxes that are only boxes

The habit checklist is printed, not interactive. The dashboard is a static PNG
rendered in a GitHub runner every fifteen minutes; it has no idea what has been
done. Three options were weighed: tap zones plus a state file on the device, a
write path to the server so ticks are baked into the render, or printed boxes
ticked mentally.

The third was chosen, by the person who has to use it. It is also the only one
that costs nothing: no plugin state, no new auth surface on a device that so far
only issues GETs, and the render stays a pure function of the payload and the
clock. The boxes are 26 px with a 3 px rule — sized to be read at arm's length
rather than tapped.

### What the pressure said

The first live render — as opposed to fixture render — printed the pressure
trend as `rising_r…`. The worker says `rising_rapidly`, and the cell ellipsised
exactly the half of the word that carries the meaning. Fixtures had hidden it
because the saved payload happened to say `falling`.

It is a one-line fix and a standing reminder: a fixture is a photograph of one
moment upstream, and the fields it happens to contain are not the fields the
field contains.

---

## 22. The download that paid for nothing

The daily dashboard was built, deployed, and about to be installed when a
question — how often does the weather actually refresh? — turned up a cost
nobody had priced.

The chain has four cadences and only one of them is ours. The station feed
samples every six minutes (239 history points, every gap exactly six). The NWS
hourly series moves once an hour. We render every fifteen minutes. Pages serves
`max-age=600`, and the device checks at most every ten minutes. End to end the
weather on the panel is typically ten to twenty-five minutes old.

That part was fine. The part that was not: the plugin decided whether to
download by comparing `rendered_at`.

```lua
if cached.rendered_at == manifest.rendered_at and fileExists(...) then -- skip
```

`rendered_at` says the renderer ran. It does not say the picture changed. On the
marine dashboard the distinction never mattered, because that page has a clock
on it and genuinely differs every fifteen minutes. The daily dashboard has no
clock. Its view model was diffed against itself at +15 minutes and +2 hours with
the payload held constant: **nothing changes**. Overnight, with the temperature
flat, it renders byte-identical for hours — and the Kindle pulled all 48 KB of
it, every ten minutes, to redraw what was already on the screen.

The fix is a `sha256` of the final PNG in the manifest, which is what actually
answers the question. It costs about 75 bytes on a request the device makes
anyway. `rendered_at` stays as the fallback for a manifest published before the
field existed, so an old render on the branch still behaves.

### The signal that went with it

Skipping the download raised a question that looked like bookkeeping and was
not. If no bytes move, should the cached manifest be updated?

It has to be. The staleness badge measures time since the render that produced
what you are looking at, and a render at 02:15 that reproduces 23:45's pixels
has *confirmed* them — the picture is current as of 02:15. Keeping the old
`rendered_at` would have a perfectly current dashboard accuse itself of being an
hour old.

But that reasoning has a hole, and it is §20's hole wearing different clothes.
The badge's honesty depends on the render being a fresh look at the world. If
the *upstream* froze, the worker would keep returning the same numbers, the
render would keep producing the same pixels, the badge would keep resetting, and
the daily dashboard — unlike the marine one — had nothing on it that would say
so. The page would have been confidently, repeatedly wrong.

So the daily dashboard now carries the feed chip too: inverted, unmissable,
drawn only when the worker says its feed is not fresh. A clean page when all is
well, an explicit mark when it is not.

**The lesson, third time asked.** §20: a guarantee computed from metadata cannot
detect a fault in the payload. §21: a fact computed twice is free to come out
two ways. Here: removing a check is only safe if you know what the check was
quietly also telling you. The download comparison was wasteful, but while it
existed it meant a badge could only reset when something genuinely changed.
Deleting the waste deleted the accident, and the accident had been load-bearing.

---

## 23. The box that looked full and wasn't

A humidity reading of 100% pushed "Dew 61° · RH 100%" onto the vertical rule
between the temperature and the wind. Three characters where there are normally
two, and the line crossed into the divider.

The tempting fix was to shave something — drop the `·`, tighten the gap, take a
point off the type — because the two halves of that row both *looked* full. The
left half is a 100px numeral and three lines of meta; the right half is a
compass rose, another 100px numeral and three more lines. Neither looked like it
had anything to give.

### What the browser actually said

Rather than guess, the fix came from rendering payloads and reading the boxes
back:

| case | left box needs | box is | over |
|---|---|---|---|
| today, RH 100% | 376 | 362 | 14 |
| dew −10°, RH 100% | 391 | 362 | 29 |
| three-digit air temperature | 437 | 362 | 75 |

So the overflow was not new. At 362px the box had been marginal for ordinary
readings all along; a three-character humidity is simply the first value common
enough to expose it. The dashboard had been one unusually humid morning away
from this since the layout was written.

The right half reported `scrollWidth` 620 against a 622px box, which reads as
*completely full* — two pixels of slack. It is not what it looks like.
**`scrollWidth` returns the content width only when the content overflows; when
it fits, it returns the element's own client width.** The right half's text
actually ends 100px short of its own edge, even at the widest strings the worker
can produce: `Gust 100.4 kt / From WNW · 285° / F12 hurricane force`. The
measurement that mattered was not `scrollWidth` at all but the right edge of the
innermost text node compared with the right edge of its container.

Had the first reading been believed, the fix would have been to compress the
left half into a box that was already too small — shaving the separator and the
leading until it technically fit, degrading the typography to protect space that
was never in contention.

### Two problems, two fixes

The left box is now 410px, which clears the realistic worst case with 19px to
spare and still leaves the wind half about 50px of slack.

A three-digit air temperature is a different problem and did not deserve the
same answer. A third digit adds 61px to a 100px numeral — more than any fixed
width can absorb without taking it off the other half, and the rule would have
had to move a long way to accommodate a reading that happens on a handful of
days a decade. But those are precisely the days the dashboard would be worth
reading, and a layout that breaks at 100°F is a layout that breaks in a
heatwave. `.bignum.long` drops the numeral to 82px at three digits instead, so
the rule stays where it is and the page survives a temperature it will almost
never see.

### The instrument lied too

The page-level overflow probe used to check the rest of the layout reported ten
findings: tide labels and daylight-band hour marks apparently spilling hundreds
of pixels past their containers. Every one was false. They are absolutely
positioned inside a relative container, and a `scrollWidth` comparison cannot
read those at all.

They were only identifiable as noise by stashing the change and running the same
probe against the unmodified page, which produced the identical ten findings.
That is the general move: **a checker you have not run against a known-good
state is not a checker, it is a source of plausible-looking output.**

This is the third instrument in this project to need checking before it could be
trusted. The skipped-download line was `logger.dbg`, which KOReader suppresses,
so the mechanism it reported would have left no trace in `crash.log` and its
absence would have been read as "never skipped" (fixed in `1d45f0d`, along with
tagging every line with which dashboard it belongs to — with two of them sharing
one log, an untagged line cannot be attributed to either). `crash.log` itself
contains NUL bytes, so plain `grep` treats it as binary and silently returns
nothing; it needs `-a`, and the first three greps run against it came back empty
and nearly produced the conclusion that the plugin had logged nothing at all.
And now a probe that answers confidently and wrongly.

Silence, a wrong answer, and a right answer about the wrong thing. The last is
the worst of the three, because it is the only one that looks like a finding.

---

## 24. Eight ways the marine page could mislead

An audit on 29 Dec 2026 compared the live page with the payload it was drawn
from. The pipeline was healthy; the page was not always honest.

| What it did | What it does now |
|---|---|
| Footer printed `72%` and `wifi off`, left over from the mockup | Removed. A PNG rendered in CI cannot know either |
| A dead alerts feed drew nothing, the same as no alerts | Outlined `ALERTS UNAVAILABLE` bar |
| The alert bar showed whichever alert came first | Worst first (warning, watch, advisory; then hazard), the others named |
| Marine chips used the period's opening wind and waves | They use `wind_peak` and `waves_peak` |
| No arrow for `rising_rapidly` / `falling_rapidly` | `↑↑` / `↓↓`; an unknown word prints `?` |
| Wind forecast and tidal current carried no provenance | `Open-Meteo model` and `Current pred.` |
| No wind direction drew an arrow as if from the north | No arrow |
| The staleness badge aged the render | It ages the wind observation |

**The rapid-pressure gap had already been found once.** §21 records the worker
saying `rising_rapidly` and fixes it in the daily dashboard. The marine one had
its own map, with `?? ''` as the fallback, so it lost the arrow in silence.

**Why the badge was wrong.** §17 says "the moment the clock could be wrong, there
is a badge saying so". That was true of the picture and not of the wind in it. The
worker calls an observation fresh up to 20 minutes, and the badge allowed another
30 after the render, so wind could be about 50 minutes old under a `FRESH` chip.
The marine manifest now carries `obs_at`, and the plugin badges on that at
`stale_after`. Without the field it falls back to `rendered_at`, as before.

The badge was also decided only when the view was painted, so a dashboard left
open never acquired one. The plugin now repaints when the badge falls due, once
per `stale_after` after that, and on wake if the badge text has changed. That
costs a full e-ink refresh each time.

**What is verified.** The derivation cases, and the badge logic in the real
`main.lua` run under a Lua VM (fengari) with KOReader's widgets stubbed and a fake
clock. **Not verified on hardware**: the timer, `onResume`, and what the extra
refreshes cost in battery. The badge change does nothing until the plugin folder
is copied to the Kindle again.

## 25. The badge, seen by the log

§24 left the badge's timer and wake check unverified on hardware. Both have now
run on the Paperwhite (KOReader v2026.07.2), once each, on 29 Dec 2026:

| EST | `crash.log` |
|---|---|
| 15:18:44 | `new render - marine 2026-12-29T20:15:45.747Z`, wind observed at 15:06:00 |
| 15:36:01 | `badge drawn - marine timer - STALE — wind obs 30m old` |
| 15:38:33 | asleep |
| 15:45:24 | awake |
| 15:45:25 | `badge drawn - marine wake - STALE — wind obs 39m old` |

The badge was due at 15:36:00 and the timer is set one second late on purpose. The
device log prints these times an hour ahead, because its clock is on UTC-4; the
badge compares epoch seconds, so it is not affected.

**The first test proved nothing.** A badge was seen and nearly recorded here as a
pass. KOReader had run for 98 seconds and the wind badge was not due for another
19 minutes, so it was almost certainly the older render-age badge, on an image
cached that morning. The plugin logged fetches but not badges, so the log could
not have shown which. It now logs each badge it draws with what caused the paint:
`open`, `refresh`, `timer` or `wake`.

**Still not verified**: what the extra full refreshes cost in battery, the second
and later timer repaints of a page left open, and a badge that falls due while the
device is asleep. Here it was already showing when the device went to sleep.

## 26. The wave the chip left out

On 29 Dec 2026 the marine row read `2–4 ft` beside its own forecast text, "Waves
2 to 4 ft, occasionally to 5 ft". The worker parses the 5 into a separate field,
`waves_occasional_ft`, and the chip never read it. §24 had just moved the chip to
`waves_peak`, which does not help: the peak is the highest *range* in the period,
and an occasional height is not part of any range.

The chip now reads `2–4 occ 5 ft`. It is not folded into `2–5 ft`, because the
forecast does not say 5 ft is part of the usual sea. `occ` appears only when it
is above the top of the range, and stands alone if the forecast gives no range.

**The cost** is width: about 60 px less for the forecast text on a row that has
it. That text is clamped to two lines, so a forecast already too long for the row
loses a few more words. The live forecast that prompted this still fits.

**What is verified.** Nine derivation cases, chip and text measured in Chrome
with one- and two-digit heights, and renders of the live payload and the alert,
degraded and empty fixtures. No fixture carries an occasional height.

## 27. Undoing the coupling

§21 published both dashboards or neither, and named the cost: a daily failure stops
the marine page too. It has now been paid. Three runs, on 17 Dec 2026 at 18:00 UTC
and 18 Dec at 00:00 and 01:00, rendered the marine page and then threw it away
because the daily one had no temperature and no hourly forecast. For a page where
30-minute-old wind is already too old, that is the wrong page to hold back.

§21's reason still stands: a file missing from `out/` is deleted from `gh-pages`,
and the device gets a 404. What was wrong was the conclusion that the job had to
fail to avoid that. The previous daily pair is still on `gh-pages`, so the
workflow now fetches it and puts it back.

**This is not a fallback render.** Nothing is drawn to stand in for the failed
page. The PNG and manifest are the ones already live, byte for byte, with their
original `rendered_at`, so the badge gives their true age. Stamping them with a
new time would be the lie this design exists to prevent.

| What fails | Marine | Daily | Run |
|---|---|---|---|
| Nothing | new | new | green |
| Daily has no data, or its template throws | new | previous, unchanged | red |
| Marine | not published | not published | red |
| Daily, and the previous pair cannot be fetched | not published | not published | red |
| Daily, and the previous PNG does not match its `sha256` | not published | not published | red |

The run goes red after marine is live, on purpose. A green run with a warning
would let the daily page go stale unnoticed. The coupling is undone in one
direction only: a marine failure still stops the daily page.

**What is verified.** Every row above, by running the workflow's own step scripts
against a local copy of `gh-pages`. **Not verified**: the failure path on a real
GitHub runner. It runs there the next time a daily render fails.

## 28. Three lines that did not fit, one of them new

On 29 Dec 2026 the live page read "F4 moderate breez" and drew "H 4.61" against the
"LOW" in the table above it.

| | Before | After |
|---|---|---|
| `F4 moderate breeze` | 11 px past the page edge | 7 px inside |
| `F12 hurricane force` | 8 px past | 10 px inside |
| High-tide label against the table | under 4 px clear, or overlapping, in 96 of 138 simulated tides | at least 9 px clear in all 138 |
| `Current pred.` line | wrapped in 6 of 12 simulated cases | fits in all 12 |

**The wind label corrects §23.** That section took 48 px from the wind half on the
grounds that its text ended 100 px short of the edge, even at F12. Measured again,
F4 and F12 both run past it. The room now comes from the wind half's own gaps: 24
px of padding and 14 px between items, down from 30 and 20.

**The tide label** is a collision between two boxes that each look right alone. The
three-row table is taller than its 80 px row and overhangs the curve below. The
rows are 4 px closer, the curve starts 8 px lower and is that much shorter, and
labels sit 4 px nearer their dots.

**The current line was broken by §24.** Adding "pred." made it too long for "near
slack after flood", so it wrapped onto a second line and through the rule above.
The old label fits in all 12 cases. The check run at the time compared the text's
right edge with the page's, and wrapped text never passes the right edge, so it
reported a fit. **A width check has to forbid wrapping first.** The line is now
21 px instead of 23, and `nowrap`.

**What is verified.** The cases above, measured in Chrome at every Beaufort force
and at spring, neap and current tide ranges, with and without an alert bar, plus
renders of the live payload and the three fixtures. The wind probe gave the same
11 px and 8 px on the unmodified page as an earlier, separate one.

**Not fixed.** At 100 kt and over the wind text still runs off the edge, by 51 px at
F12. "NOW" sits very close to a low-tide label when the low is two to three hours
away.

## 29. The hash that was carried and never checked

§22 put a `sha256` in the manifest to answer "did the picture change", and the
plugin used it only for that. It never compared the hash with the file it had just
downloaded. The guards on a download were HTTP 200 and a size of at least 1024
bytes.

Anything that passed those was stored under the **new** manifest, so the badge aged
it as current. The worst case is not a visibly broken image. It is the previous
picture arriving with the new manifest: Pages sends both files with `max-age=600`,
so a cache could hold one from each render. Old wind would then show with no badge.

It also stuck. The stored manifest already carried the new hash, so the next refresh
logged `unchanged, skipped download` and kept the bad file until another render.

The plugin now hashes the `.part` file, read back from disk so that a bad write
counts too, and compares it before the swap. On a mismatch the old image **and**
the old manifest stay. Keeping both is the point: the badge goes on ageing the
picture that is really on screen, and the next refresh downloads again. There is no
bypass. Only a manifest with no `sha256` at all skips the check. The hash is
KOReader's own `ffi/sha2`.

**No sign this ever happened.** Both images on the Kindle matched their manifests
when checked on 29 Dec 2026.

**Verified on hardware**, 29 Dec 2026 (EST), KOReader v2026.07.2:

| | `crash.log` |
|---|---|
| 16:32:24 | `image cached - marine 67077 bytes - sha256 ok` |
| 16:33:01 | `image cached - daily 50164 bytes - sha256 ok` |

Each came within one second of its `new render` line, at the log's one-second
resolution. Three further refreshes skipped the download as before.

**Verified off the device only**: rejection. The real `main.lua` and the Kindle's
own `sha2.lua` were run under fengari, with KOReader's other modules stubbed and a
real render as the image. One changed byte, a short file, the previous picture, a
wifi login page, a bad write and an unreadable file were all refused. The previous
plugin, given the first five, stored every one of them with no badge.

## 30. "NOW" belongs with the hours

"NOW" was drawn inside the tide chart, at the left edge just above the baseline.
The curve and the first tide label use the same space. On 29 Dec 2026 at 16:41 EST,
with low water 2 h 15 min away, the live page printed "NOW" over "L -0.33".

**§28 made this worse.** It moved the tide labels 4 px closer to the curve to clear
the table above, and measured them only against that table. Counted over 2,232
simulated combinations (first extreme 0.2 to 6.2 h away, high or low, three tidal
ranges, twelve clock times):

| | before §28 | after §28 | now |
|---|---|---|---|
| "NOW" overlaps a tide label | 264 | 384 | 0 |
| the curve runs through "NOW" | 888 | 936 | 0 |

"NOW" is the label for hour zero, so it now sits in the hour row under the baseline,
where neither the curve nor a tide label goes. Nudging it inside the chart would
only have moved the collision to another state of the tide.

**The cost.** An hour whose label would land beside "NOW" keeps its gridline and
loses its label: 372 of the 2,232 cases, 17%. The table above still gives the exact
time of each extreme.

A full page rendered from live data at 16:44 EST looks right. The three fixtures
render, but none of them has a tide curve, so they do not exercise this. Not yet
seen on the Kindle.

## 31. The forecast text repeated its own chips, then ran out of room

The 17:02 EST forecast on 29 Dec 2026 ended "Rain likely after midnight,…". What was
cut was "then chance of rain and snow late". The two lines had been spent on "NW
winds 5 to 10 kt. Waves 2 to 3 ft.", which the chips beside them already said.

This changes §6, which kept the forecast verbatim and clamped it to two lines. Its
reason still holds: NWS wording is precise and must not be paraphrased. What is
shown is still word for word. But the clamp was already dropping words, and it
dropped whatever came last, which is where the change in the weather usually is.

**Repeats are dropped, but only exact ones.** `dropRepeats` in `derive.js` removes a
sentence only if the whole of it matches a plain wind or wave pattern and spells the
very chip on that row. "W winds 10 to 15 kt, becoming NW 5 to 10 kt late" stays,
because the chip shows only the peak. So does "2 to 4 ft, occasionally to 5 ft" if
the chip lacks the 5. If nothing would be left, the text stays whole: a blank there
would read as missing data. The one thing lost is "around", as in "around 2 ft".

**Text still too long gets three lines at 19 px** instead of two at 23 px. The
template measures this after the fonts load. It compares the height with and without
the clamp; `scrollHeight` was tried first and flagged forecasts that fitted, because
the lines are set tighter than the font's own box. Rows went from 70 to 74 px to
hold the third line. Past three lines it still ends in "…".

**One number is not a range.** "Around 2 ft" arrives as low 2, high 2 and was drawn
`2–2 ft`. It now reads `2 ft`, and the wind chip follows the same rule.

Measured on 872 forecast periods from 90 NWS Atlantic zones, issued 29 Dec 2026.
The chips for these were approximated from the text, not taken from the worker:

| periods cut short | New York Harbor (11) | all zones (872) |
|---|---|---|
| before | 3 | 314 |
| smaller text only | 0 | 83 |
| repeats dropped, then smaller text | 0, all at 23 px | 67 |

Rendered with the live forecast, made-up short and long ones, a long one with an
alert, and the three fixtures. Not yet seen on the Kindle.

## 32. Fixtures expired, so they stopped testing the page

The fixtures were saved on 11 Nov 2026 and drawn against today's clock. By December
their tides and forecasts were all in the past, so the page dropped them, correctly,
and no fixture drew a tide curve. The layouts most worth checking, an alert above a
full page, were being checked with that part of the page blank.

**New data alone was not the fix.** It would have expired the same way within a day.
`render.js` now draws a fixture at its own `updated` time. Only `--fixture` gets this.
A live payload is always judged by the real clock, because a page drawn at the time
its feed died would look fresh. A fixture with no `updated` also uses the real clock.

All four fixtures now come from one live payload saved at 17:32 EST on 29 Dec 2026.
The alert one also carries a wind shift, an occasional sea and text long enough for
the small type of §31, and its reading time now agrees with its 73-minute badge. The
degraded one also loses the wind forecast.

Checked on 29 Dec 2026: all four fixtures, on both pages, were byte-identical with the
clock set to 15 June 2027. A live render under that same clock was dated June, so it
did not take the payload's time. A payload with no vital data and a template that
throws, on either page, still exit 1 and leave the previous image alone.

The new fixtures show two layout faults that are not fixed here: "UV unavailable" runs
into AQI, and the gust boxes lose their bottom border when an alert is showing.

## 33. The strip and the alert-day gust boxes did not fit their space

§32's fixtures showed both. Measured in Chrome at 1072 px:

**The five strip cells had fixed shares of the width**, tuned to one day's text. "UV —
unavailable" ended 38 px past its cell and ran into AQI. Each cell is now as wide as
its text, plus an equal share of what is left, so the dividers move a little between
renders. The gaps in the CSS are minimums, seen only when the strip is full.

Four words are shorter on this page only: "n/a" for a missing UV or AQI, as visibility
already said, "Sens. groups" for "Unhealthy for Sensitive Groups", and "V." for "Very".
The number stays beside each. The long names were taken from the standard UV and AQI
scales; they have not been seen in the live feed.

**On an alert day the wind rows needed 67 px and had 62**, so the gust boxes lost their
bottom border. The line heights are tighter now and the type sizes are the same.

Forty cells over eight renders, the four fixtures and four with made-up long labels:
none overflow. The longest combination has about 1 px to spare. The Daily page is
byte-identical for all four fixtures. Not yet seen on the Kindle.

Left alone: on an alert day F5-F6 gusts are bold but do not get the heavy border they
have on other days.

## 34. Four small things that misread

**Strong gusts on an alert day.** §33 left F5-F6 gusts bold but without the heavy border
they have on other days, because a 4 px border needs height the alert layout does not
have. The extra 2 px is now drawn inwards. The digits also sat high in the box and
touched it, so they are centred.

**"High" is only the high so far.** Both pages show the day's observed high and low, and
"High 45°" reads like a forecast. The Daily page switched to "So far" when the worker set
`partial_day`, but at 17:32 EST on 29 Dec 2026 that was false with the day still running.
Neither page depends on it now: both always say "so far". To make room beside a
three-character temperature (100° and up, -10° and down) the numeral there goes from
82 to 78 px.

**A forecast with no wind speeds** drew "—–— kt". It now draws one dash: "NW — kt G25", or
just "—" when there is no direction, speed or gust.

**From 100 kt the wind has no decimal.** "104.3" pushed "F12 hurricane force" 51 px off the
page. "104" keeps its full size and leaves 33 px.

Twelve Marine and four Daily renders: the four fixtures on both pages, and eight Marine
ones with made-up values, up to 148.8 kt and from -10° to 104°. The Marine conditions
text fits on all twelve. The missing wind speeds are made up too; none have been seen in
the live feed. Not yet seen on the Kindle.

## 35. The Daily page, rearranged

The habit list is gone: it is tracked elsewhere, and §21's printed boxes could never know
what had been done. The page now runs weather on the left, sun and moon on the right, one
full-width band for the week and the year, then this month and next beside a list of the
next eight dates. The federal holiday box went too, because the list says the same thing.

**Weeks start on Sunday**, in both calendars and in the week bar. §21 had them on Monday.

**Whichever moon is next comes first.** Both pages put the full moon first even when the
new one was sooner: on 29 Dec 2026 that meant 22 January ahead of 7 January. `moonAhead`
in `derive.js` sorts them, and both pages use it.

**Dates ahead** holds federal holidays on the day they are observed, both daylight saving
changes, the next full and new moon, and the next solstice or equinox, never more than
one. Only the moon needs the feed, so without it the list is still full. Some names are
short because a name has about 195 px: "DST begins", "MLK Jr. Day", "July 4th".

**Solstices and equinoxes are computed**, from the formula in Meeus, so there is no table
to run out. The moment matters and not only the day: the 2027 winter solstice is 02:42 UTC
on 22 December, which is the 21st in New York. All 52 from 2026 to 2038 are within 1.5
minutes of the US Naval Observatory's times, and none falls on the wrong New York date.

**Wind.** The first box is the ROBN4 observation. The forecast wind and gusts are the
over-water model the marine page uses, so the two pages cannot disagree. Wind, gust and
rain are the highest of the hours each 4-hour block covers; temperature is for the hour
named. Gusts are boxed as on the marine page: thin under 17 kt, thick to 27, solid from
28. The sky wording made room for them, so only the current hour has words now. The page
does not say how old the wind reading is, only when the whole feed is late or stale.

Checked on every day from 29 Dec 2026 to the end of 2037: 4,021 days, with every clock
change right and the correct solstice or equinox always listed. 82 of those pages were
measured in Chrome with storm-force values and nothing overflowed. An empty payload and a
page that throws are both still refused. Not yet seen on the Kindle.

## 36. Weeks, sun times and gust boxes that disagreed with the page

**Week numbers follow the calendar.** §21 counted blocks of seven days from 1 January. In
2026 that made weeks run Thursday to Wednesday, so 29 December read "52 of 53" in the last
week on the calendar, and §35 moved the calendars to Sunday without moving the count. Weeks
now run Sunday to Saturday and week 1 holds 1 January. It is still not ISO, for §21's
reason. The first and last weeks are usually short, so a year has 53, or 54 in 2028. In the
last one the year bar says "last week". Right on both pages for all 4,383 days from 2026 to
2037.

**Sun times are today's until midnight.** In the evening the feed moves on to the next day:
at 19:05 on 29 December every sun time in it was for the 30th, under a page dated the 29th.
Labelling them "tomorrow" was drafted and dropped, because the page is about today. The
feed no longer has today's by then, so `sunToday` computes them for Robbins Reef Light from
the NOAA solar equations, all day, so nothing shifts in the evening. Of 120 rise, set and
civil twilight times over 30 dates, 116 match the US Naval Observatory to the minute and 4
are a minute out. Nautical twilight was not in that data, so it is unchecked. The sun no longer
depends on the feed, so it still shows when the feed's sun section is missing.

**The gust box follows the number printed in it.** The box was chosen from the exact gust
and the number was rounded, so 16.5 kt read "17" in the thin box meant for under 17. Now
16.5 counts as 17 and 27.5 as 28, on both pages.

"1 days left" on 30 December is now "1 day left". Not yet seen on the Kindle.
