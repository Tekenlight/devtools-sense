# How devtools-sense works

This guide explains how `devtools-sense` tells whether DevTools is open, why it
was built this way, what it was tested against, and where it stops working.
For installation and the API, see the [README](../README.md).

- [The short version](#the-short-version)
- [Why not window size?](#why-not-window-size)
- [The core idea: the console behaves differently when someone is watching](#the-core-idea)
- [Anatomy of one probe](#anatomy-of-one-probe)
- [The decision rule](#the-decision-rule)
- [Choosing the probe size](#choosing-the-probe-size)
- [The polling loop](#the-polling-loop)
- [The optional `debugger` checker](#the-optional-debugger-checker)
- [Approaches that were tried and rejected](#approaches-that-were-tried-and-rejected)
- [How it was tested](#how-it-was-tested)
- [Performance](#performance)
- [Limits: what this can and cannot do](#limits)
- [FAQ](#faq)

---

## The short version

When DevTools is attached to a page, every `console` call is sent to DevTools
to be displayed. `console.table()` has to package up **all** of its data for
that, which takes measurable time. `console.log()` sends only a small preview,
which stays cheap. With DevTools closed, nobody is listening, so both calls are
nearly free.

So, about once a second, the detector:

1. logs a fixed table-shaped array with `console.log()` and times it,
2. logs the same array with `console.table()` and times it,
3. clears the console,
4. reports **open** if `table` took more than 5× as long as a typical `log` (and over 2 ms),
   after a second `table` confirms it when the state would change from closed to open,
5. and, once open, reports **closed** only when `table` drops back under 2 ms.

That's the whole trick. Everything else is about making it reliable and cheap.

---

## Why not window size?

The classic approach compares `window.outerWidth - window.innerWidth` (and the
height equivalent). If the gap is large, DevTools is probably docked inside the
window and taking up space. It fails in common cases:

| Situation | Size check |
|---|---|
| DevTools undocked into its own window | ❌ misses it: the page keeps its full size |
| DevTools docked, but small | ❌ misses it: the gap is under the threshold |
| Browser zoom ≠ 100% | ❌ false alarms: inner/outer sizes scale differently |
| Side panels, bookmarks bar, some mobile browsers | ❌ false alarms |

`devtools-sense` never reads window dimensions. It watches *behavior* instead
of *layout*, so docking position, zoom and screen size don't matter.

---

<a id="the-core-idea"></a>
## The core idea: the console behaves differently when someone is watching

Inside the browser, the JavaScript engine has an inspector component. When
DevTools (or any debugging client) connects, the inspector starts turning every
console call's arguments into data it can send over the debugging connection.

```mermaid
flowchart LR
    subgraph Closed["DevTools closed"]
        A1[console.table data] --> B1[Nobody connected] --> C1[Cheap: nothing to send]
    end
    subgraph Open["DevTools open"]
        A2[console.table data] --> B2[Inspector packages<br/>every row and column] --> C2[Sent to DevTools<br/>takes ms]
    end
```

The two console methods differ in how much they send:

| Method | What the inspector sends to DevTools | Cost with DevTools open |
|---|---|---|
| `console.log(array)` | A small, lazy preview (the first few entries). The rest is fetched only if you expand it in the console. | Low, and grows slowly with data size |
| `console.table(array)` | The data for the whole table, because DevTools needs it to draw the grid | Grows with rows × columns |

With DevTools closed, both are close to 0 ms. With it open, `table` on a
30 × 300 array takes ~14 ms on a desktop while `log` stays around 0.3 ms. That
gap is the signal.

Comparing `table` against `log` instead of against a fixed number of ms also
makes the check **self-calibrating**. A slow phone makes both calls slower, so
the *ratio* still holds where a fixed cut-off wouldn't.

---

## Anatomy of one probe

Source: [`src/checkers/consoleTiming.ts`](../src/checkers/consoleTiming.ts)

```mermaid
sequenceDiagram
    participant D as Detector
    participant C as console
    participant I as Inspector / DevTools
    D->>C: console.log(data) ⏱ start
    C-->>I: small preview (only if attached)
    C-->>D: return ⏱ logTime
    D->>C: console.table(data) ⏱ start
    C-->>I: full table (only if attached)
    C-->>D: return ⏱ tableTime
    D->>D: slow = tableTime > max(5 × typical log, 2 ms)
    opt slow, and last result was closed
        D->>C: console.table(data) again ⏱
        D->>D: slow = second time is over the bar too
    end
    D->>C: console.clear()
```

Details that matter:

- **The probe data is built once.** It's an array of 30 references to the
  *same* object with 300 numeric keys (`k0…k299`). That makes it cheap to keep
  in memory (a few KB) while still giving `console.table` 9,000 cells to handle.
- **Timing uses `performance.now()`** (with a `Date.now()` fallback). Browsers
  round this timer for privacy (to around 0.1 ms in Chrome, 1 ms in Firefox),
  which is why the rule has a 2 ms floor; see below.
- **`console.clear()` runs after every probe** by default, open *or closed*.
  Browsers keep console messages logged while DevTools is closed and show them
  when it opens, so without the clear, one 30 × 300 table per second would pile
  up there. The cost is that it also wipes the page's own earlier messages
  (see [Limits](#limits-what-this-can-and-cannot-do)). You can turn it off with `clearConsole: false`.

---

## The decision rule

```
while closed:  open  =  tableTime > bar  (twice: probe + confirmation)
               bar   =  max( 5 × lowerMedian(last 5 logTimes),  2 ms )
               (on the very first probe, with one log sample: bar = 2 ms)
while open:    open  =  tableTime > 2 ms
```

Each part has a reason:

### "5×"

With DevTools open, Chromium measured `table` at **~40–80×** a `log` for the same
data (~40× at the chosen size, ~80× at 50 × 500). Firefox is much closer: its
timer only counts whole milliseconds, an open `log` reads ~1 ms, and `table`
reads 7–27 ms. The confirmation `table` (see below), run straight after the
first, is cheaper still in Firefox: 6–10 ms.

An earlier version used **10×** with a 1 ms floor. In Firefox that put the bar at
10 ms, right on top of the open timings, so only **44 / 80** open checks were
reported and the result flickered. Replaying the same recorded timings, 5× with a
2 ms floor detects **80 / 80** while still giving **0 / 374** false alarms with
DevTools closed. With it closed, both timings are at timer resolution (≈ 0 ms) in
both browsers, so the floor, not the ratio, decides the closed case.

### "lower median of the last 5 log times"

An earlier version compared against the **slowest `log` ever seen**. That
broke: one slow `log`, which a garbage-collection pause can easily cause, raised
the bar permanently.

| Version | After one 30 ms `log` spike, DevTools open |
|---|---|
| all-time max | detected **0 / 6** (threshold stuck at 300 ms) |
| lower median of last 5 | detected **6 / 6** |

A **median** ignores one-off spikes, and keeping only the **last 5** means old
outliers drop out. With an even number of samples, the *lower* of the two middle
values is used. With only 2 samples, an ordinary median would be the average,
and a single spike would still dominate.

### "2 ms floor"

With DevTools closed, both timings are around 0–0.2 ms (Chromium) or 0–1 ms
(Firefox), and 5 × 0 is 0. Without a floor, timer rounding alone could flip the
result. In Firefox a closed `table` sometimes reads exactly 1 ms, so the floor
must sit above one timer tick: 2 ms. A real DevTools `table` (6 ms or more in
every measurement) still clears it easily.

### "confirm before switching to open"

A garbage-collection pause that happens to land during `console.table` looks
exactly like DevTools rendering it. In stress tests (500 probes while the page
churns memory, run 3 times), that caused about **1 false alarm per 500 probes**,
whatever the shape of the probe data.

So when a probe says "open" but the previous one said "closed", the checker runs
`console.table` once more and reports open only if that's also over the bar.
Real DevTools is slow every time, and two GC pauses in a row practically never
happen.

| | False alarms with DevTools closed (3 × 500 probes) |
|---|---|
| without confirmation | 0, 1, 2 → **3 / 1,500** |
| with confirmation | 0, 0, 0 → **0 / 1,500** |

The extra `table` runs only on the closed→open transition. While DevTools stays
open, each probe still runs `table` once, so the steady-state cost is unchanged.
The opening probe costs about twice as much (~30 ms), once.

### "the first probe uses only the floor"

The first `console.log` after DevTools opens pays a one-time warm-up: 8–33 ms
in Firefox docked, up to 171 ms when DevTools opens as a separate window. On the
very first probe that one slow sample *is* the baseline, so 5× it put the bar
far above a real `table`, and a page that loaded with DevTools already open was
missed until the next probe. With a single sample there's no way to tell
warm-up from typical, so the first probe uses only the 2 ms floor. That's safe
closed: `table` measured ≤ 1 ms there in both browsers, and the confirmation
step still guards against a GC pause.

### "once open, only the floor decides"

Leaving the open state uses a different test from entering it: `table` must
drop under the 2 ms floor. Closed, `table` is ≤ 1 ms in every measurement; open,
it is ≥ 6 ms. The floor alone separates them, so the `log` ratio isn't needed
here, and it was harmful: when Firefox opens DevTools as a separate window,
`log` stays slow and noisy for several probes (171, 15, 1, 7, 1 ms), the bar
rose to 35–75 ms, and the result flickered open → closed ×4 → open, which would
fire false "closed" events. With the floor-only exit, that same recorded run
gives one transition and **40 / 40** open.

### Worked example

| | DevTools closed | DevTools open |
|---|---|---|
| typical `log` | 0.2 ms | 0.4 ms |
| bar = max(5 × log, 2 ms) | 2 ms | 2 ms |
| `table` | 0.0 ms | 14 ms |
| result | 0.0 > 2 → **closed** | 14 > 2 → **open** |

---

## Choosing the probe size

Bigger data gives a clearer signal, but it also freezes the page for longer on
every probe while DevTools is open. Measured in Chromium with DevTools open (median of 8 runs; 30 × 300 over 2 separate browser launches). The size was chosen when the bar was 10 × `log`; both margins are shown:

| Rows × columns | `log` | `table` | Margin over 10× / over 5× + 2 ms | Verdict |
|---|---|---|---|---|
| 50 × 500 | 0.5 ms | 40.8 ms (min 34.1) | ~8× / ~16× | works, but heavy |
| **30 × 300** | **0.35 ms** | **14.2 ms (min 12.8)** | **~4× / ~7×** | **chosen** |
| 20 × 200 | 0.3 ms | 8.4 ms (min 6.4) | ~2–3× / ~4× | too little headroom for Firefox, where `table` runs 6–10 ms even at 30 × 300 |
| 10 × 100 | 0.4 ms | 1.6 ms | none | fails |
| 5 × 50 | 0.3 ms | 0.6 ms | none | fails |

With DevTools closed, every size measured ≈ 0 ms for `table`.

---

## The polling loop

Source: [`src/detector.ts`](../src/detector.ts)

```mermaid
stateDiagram-v2
    [*] --> Closed: start()
    Closed --> Closed: probe says closed<br/>wait interval (1 s)
    Closed --> Open: probe says open<br/>→ onChange({open:true})
    Open --> Open: probe says open<br/>wait openInterval (5 s)
    Open --> Closed: probe says closed<br/>→ onChange({open:false})
    Open --> Stopped: once: true
    Closed --> Stopped: stop()
    Open --> Stopped: stop()
    Stopped --> [*]
```

- **The first probe runs just after `start()`**, on the next tick, so `start()`
  itself never blocks. Read `isOpen` from an `onChange` listener, not right after
  `start()`.
- **Two speeds.** While closed, it probes every `interval` (default 1 s), so an
  opening is noticed quickly. While open, each probe briefly freezes the page and
  clears the console where the person can see it, so it slows to every
  `openInterval` (default 5 s). That's also how long a close can take to be
  noticed.
- **A `setTimeout` chain, not `setInterval`.** Each tick schedules the next one
  after it finishes, using the delay that fits the new state. Probes never
  overlap or queue up. Calling `stop()` and then `start()` from inside a
  listener still leaves exactly one chain. A negative or non-numeric
  `interval`/`openInterval` falls back to the default rather than polling
  nonstop.
- **`once: true`** stops after the first "open". There's no further cost, and
  nothing more appears in the console.
- **Hidden tabs are skipped.** If `document.visibilityState === 'hidden'`, the
  tick doesn't probe (the timer keeps going, so checks resume when the tab is
  visible again). Turn this off with `pauseWhenHidden: false`.
- **Listeners fire only on change.** Ten "open" probes in a row produce one
  `onChange` call.
- **Errors are contained.** A checker that throws counts as "can't tell". A
  listener that throws doesn't stop the other listeners or the loop; its error is
  rethrown asynchronously so it still shows up in your error tracking.
- **SSR-safe.** `start()`, `check()` and `isDevtoolsOpen()` do nothing outside a
  browser (no probe, no server log output), so importing the package during
  server rendering is fine.

---

## The optional `debugger` checker

Source: [`src/checkers/debuggerPause.ts`](../src/checkers/debuggerPause.ts)

A `debugger;` statement does nothing unless DevTools is attached. When it's
attached, execution **pauses** there. So:

```ts
const t = performance.now();
pause();                                     // contains `debugger;`
const open = performance.now() - t > 100;    // paused → DevTools is open
```

It's **off by default** because the pause freezes the whole page until the user
clicks resume, which is a terrible experience for a curious user or a legitimate
developer. It's also easy to defeat ("Deactivate breakpoints" in DevTools).

Implementation notes:
- The statement lives in `new Function('debugger')`, so minifiers can't strip it.
- That function is created **inside `check()`**, not up front. Sites with a strict
  Content Security Policy (no `'unsafe-eval'`) block `new Function`. Creating it
  lazily means the checker just reports "can't tell" instead of crashing the
  detector's constructor. A blocked attempt is remembered and never retried:
  each attempt fires a CSP violation (and possibly a `report-uri` request), which
  would otherwise happen on every poll.

Enable it as a second line of defense:

```ts
new DevtoolsDetector({ checkers: ['console-timing', 'debugger'] });
```

---

## Approaches that were tried and rejected

Several well-known tricks were tested in current Chromium. They either no
longer work or cause false alarms.

| Technique | Idea | Result | Why it's out |
|---|---|---|---|
| Window size | outer − inner size is large | misses undocked DevTools | see [above](#why-not-window-size) |
| `Error` with a `stack` getter | DevTools reads `.stack` to show the error | **never fired**, even with DevTools open | patched in current browsers |
| `Error` with a `message` getter | same idea | **fired with DevTools closed** | the browser always builds a text version of console messages, so it's a false positive for every user |
| `Image` with an `id` getter | DevTools reads `id` to preview an element | never fired | patched |
| Plain object with a getter | the preview reads properties | never fired | previews don't invoke getters |
| `Date` / `RegExp` with custom `toString` | the console stringifies it | fired with DevTools closed | always called, so a false positive |

Each of these was checked both with DevTools open and closed. A technique has to
be quiet when closed *and* fire when open; only console timing did both.

---

## How it was tested

**Unit tests** (`test/detector.test.ts`, vitest) mock the console and simulate
DevTools by making `console.table` slow. They cover the decision rule, recovery
after a slow `log`, console clearing, the two polling speeds, `once`, hidden
tabs, a throwing listener, the `debugger` checker under a strict CSP, and the
confirmation step (a single slow `table` isn't reported; confirmation runs only
on the closed→open transition).

**Real-browser tests** need care, because automation tools such as Playwright and
Puppeteer attach the same debugging connection DevTools uses. A page driven by
them always looks like "DevTools open". So the closed baseline was measured with
**plain Chromium and no automation attached**. The test page ran the probes
itself and `fetch()`-POSTed its results to a small local server. For the open
cases, Chromium was started with `--auto-open-devtools-for-tabs`, and the
DevTools window was confirmed through the browser's target list.

**Chrome, current rule.** Google Chrome 156 (Linux), plain browser with a fresh
profile and no automation, run unattended by `test/browser/chrome-auto.sh`:
DevTools is opened by Chrome's own `--auto-open-devtools-for-tabs` flag, and a
pre-written profile `Preferences` file sets the dock state and starting panel.
With 5× / 2 ms:

| Scenario | Result |
|---|---|
| DevTools closed, 300 checks | **0** false alarms (`table` ≤ 0.2 ms) |
| Closed, 300 checks under GC churn | **0** false alarms (`table` ≤ 0.3 ms) |
| Open, docked, Console panel | **40 / 40** (`log` 0.3 ms, `table` median 11.4 ms) |
| Open, docked, Elements panel | **40 / 40** (`table` median 14.0 ms) |
| Open, undocked window | **40 / 40** (`table` median 13.1 ms) |
| `isDevtoolsOpen()` one-off calls, closed / docked | **0 / 40** / **40 / 40** |

Chrome's first probe after DevTools opens was detected even before the
floor-only first probe was added. The same script runs any Chromium browser
(`BROWSER=brave-browser`), and it passes identically on a virtual display
(`xvfb-run`), which is how CI runs it.

**Continuous check.** `.github/workflows/browser-check.yml` runs both scripts
weekly (and on pushes touching `src/` or `test/browser/`) against the runner's
current stable Chrome and Firefox under `xvfb-run`, then
`test/browser/check-results.mjs` fails the job on any false alarm in a closed
phase, under 90% detection in an open phase, or a missing phase. Raw results
are uploaded as a build artifact. Browser console internals can change in any
release; this is how a break gets noticed.

**Chromium, earlier rule.** Chromium 14x, Linux, desktop, with 10× / 1 ms:

| Scenario | Result |
|---|---|
| DevTools closed | closed 6/6 |
| Closed, 3 × 500 probes while the page churns memory (forcing GC) | **0** false alarms (3 / 1,500 before the confirmation step was added) |
| Open, docked, Elements panel | open 6/6 |
| Open, docked, Console panel | open 6/6 |
| Open, undocked window | open 6/6 |
| Open, after an artificially slow `console.log` | open 6/6 |
| Probe timing at 30 × 300 (2 launches each) | closed: `table` 0.0 ms · open: `table` 12.8–14.3 ms vs `log` 0.3–0.4 ms |

**Firefox.** Firefox 159 (snap, Linux), plain browser with a fresh profile and
no automation, using `test/browser/run.html` + `test/browser/server.mjs`.
`test/browser/firefox-auto.sh` runs it unattended: DevTools is opened by
Firefox's own `--devtools` flag, with profile prefs choosing docked or a separate
window and the starting panel.

With the current rule (5× / 2 ms, floor-only first probe, floor-only exit
from open):

| Scenario | Result |
|---|---|
| DevTools closed, 300 checks | **0** false alarms (`table` ≤ 1 ms) |
| Closed, 300 checks under GC churn | **0** false alarms |
| Open, docked, Console panel | **40 / 40** detected (`log` ≈ 1 ms, `table` median 14 ms) |
| Open, docked, Inspector panel | **40 / 40** detected (`table` median 19 ms) |
| Open, separate window | **40 / 40** detected (`table` median 16 ms) |
| `isDevtoolsOpen()` one-off calls, closed / docked | **0 / 40** / **40 / 40** |

Before the two latest changes, each open run missed its **first** probe (the
first `console.log` after DevTools opens costs 8–171 ms of warm-up, which lifted
the bar above that `table`), and one separate-window run flickered to 34 / 40;
see [the decision rule](#the-decision-rule).

With the earlier 10× / 1 ms rule, Firefox detected only **44 / 80** open checks
(`table` 7–27 ms against a 10 ms bar; the confirmation `table` only 6–10 ms),
which is why the rule changed. Closing DevTools (done by hand; can't be
automated without attaching a debugger) made `table` drop back to 0 ms from the
very next probe: **0 / 100** false alarms right after closing.

**Not yet verified:** Safari. Its Web Inspector uses different internals, so
test with `test/browser/run.html` before relying on it.

---

## Performance

| Situation | Cost per probe | How often | Effect |
|---|---|---|---|
| DevTools closed (almost every user) | under 1 ms | every `interval` (1 s) | ~0.03% of the main thread, not noticeable |
| DevTools open | ~14 ms freeze (~30 ms on the probe that detects the opening) | every `openInterval` (5 s) | one or two dropped frames every few seconds |
| Tab hidden | nothing | — | skipped |
| `debugger` checker, DevTools open | page frozen until resumed | — | opt-in only |

Memory is a few KB for the probe data. The console is cleared after each probe,
so nothing accumulates unless you set `clearConsole: false`; then the browser's
stored console history grows by one probe table per check until DevTools is
opened or the browser's own message limit is reached.

To make it lighter: raise `interval` and `openInterval`, use `once: true`, start
the detector only on pages that need it, and don't run it in development builds.

---

<a id="limits"></a>
## Limits: what this can and cannot do

**It's a signal, not a lock.** All of this runs in the user's browser, which the
user controls. Someone determined can get around any client-side check, for
example by:

- stubbing `console.table` / `console.log` before this script runs (with an
  extension or a DevTools local override),
- blocking or editing the script with a proxy,
- reading your network traffic with a proxy or `curl`, which needs no DevTools at all,
- debugging the page remotely from another machine,
- using a modified browser.

So use it for things where a signal is enough:

- ✅ pause a video, blur content, or show a notice
- ✅ log "DevTools opened" as one input to a risk score or an exam integrity report
- ✅ deter casual copying or tampering
- ❌ hiding secrets, answers, API keys, or anything the server already sent
- ❌ access control: enforce that on the server

**Other known effects:**

- Automation (Playwright, Puppeteer, Selenium with CDP) reads as "open". That can
  be useful as a weak bot signal, but it also affects your own end-to-end tests.
  Don't start the detector in test builds, or expect "open" there.
- The console is cleared on every probe, **including while DevTools is
  closed**. That wipes the page's own messages logged before DevTools was
  opened, which is exactly what someone opening DevTools to investigate an error
  wants to see. It affects developers too. Run the detector only in production
  builds, use `once: true`, or accept piled-up probe tables with
  `clearConsole: false`.
- With DevTools' "Preserve log" setting on, `console.clear()` doesn't remove
  anything, so probe tables pile up.
- Browser updates can change console internals. If a release breaks the timing
  gap, the tests and the demo page are the way to find out.

---

## FAQ

**Does it work if DevTools is undocked or on another monitor?**
Yes. Detection doesn't depend on layout. Undocked was one of the tested cases.

**Will users see anything in their console?**
With DevTools open, they'll see the console clear every few seconds. With it
closed there's nothing to see at the time, but because the console is cleared
on every probe, when they do open DevTools, messages your page logged earlier
are gone (unless `clearConsole: false`).

**How fast does it notice?**
Opening: within `interval` (≤ 1 s by default). Closing: within `openInterval`
(≤ 5 s by default).

**Can I check just once?**
Yes. `isDevtoolsOpen()` runs a single probe and returns `true`/`false`. It
builds a fresh detector each time, so the "typical log" is based on one sample.
For ongoing use, prefer `DevtoolsDetector`.

**Why does my Playwright test always say "open"?**
Because Playwright connects to the browser the same way DevTools does. That's
expected; see [Limits](#limits).

**Why not just combine every technique?**
Because the extra ones either no longer work or fire for users who don't have
DevTools open (see [rejected approaches](#approaches-that-were-tried-and-rejected)).
A false alarm for a real user is worse than a missed detection.
