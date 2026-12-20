# Local Meeting Transcript Recorder

A Chrome extension (Manifest V3) that captures **live captions already rendered on the page** during Google Meet, Microsoft Teams, Zoom, and Webex meetings, builds a timestamped transcript with speaker names when the platform exposes them, and stores everything **locally on your machine** — no backend, no accounts, no telemetry, no audio/video recording, no speech-to-text.

## What this does and does not do

- **Does:** read the caption text the meeting platform already puts in the page's DOM (the same text your eyes see on screen when captions are on), clean it up, deduplicate it, timestamp it, and save it to IndexedDB in your browser profile.
- **Does not:** record microphone/tab/system audio, run speech-to-text, call any external API, upload anything, or work if the meeting app has not rendered captions on the page. If captions are off, there is nothing on the page to capture — turn on "CC" / live captions in the meeting app first.

## Project structure

```
manifest.json
background/
  service-worker.js      entry point (ES module), wires everything up
  message-handler.js      routes messages from content scripts, persists to IndexedDB
  session-manager.js      session lifecycle -> storage + live broadcast to popup/dashboard
  tab-manager.js           tab<->session mapping (chrome.storage.session) + badge icon
content/
  content-script.js        per-tab entry point, message protocol with popup
  caption-observer.js      bridges adapter DOM events -> Deduplication -> entries
  caption-parser.js        shared "is this a name" / "Speaker: text" heuristics
  core/
    transcript-engine.js    capture lifecycle (start/pause/resume/stop), messaging
    deduplication.js        the caption-identity/merge engine (see below)
    timestamp-manager.js    meeting-relative timestamps
  adapters/
    base-adapter.js          shared adapter plumbing (stream ids, container watchdog)
    google-meet.js           ✅ primary, most-developed adapter
    microsoft-teams.js       ⚠️ experimental — see "Known limitations"
    zoom.js                  ⚠️ experimental
    webex.js                 ⚠️ experimental
    generic-adapter.js       manual click-to-select fallback for any other site
storage/
  indexeddb.js              raw IndexedDB wrapper (sessions + entries + rawEvents stores)
  transcript-repository.js  the only module the rest of the app talks to for data
  settings.js               chrome.storage.local wrapper for small preferences
popup/                      the toolbar popup (current meeting + live transcript)
dashboard/                  full-page "View All Meetings" history dashboard
utils/
  logger.js, platform-detector.js, export-manager.js (TXT/JSON/SRT builders)
tests/                      node:test unit tests for the caption-processing core
  mocks/fake-indexeddb.js    minimal in-memory IndexedDB used to test storage/* in Node
  fixtures/demo-scenarios.js  representative raw-event sequences (see below)
  merge-preview.js           CLI: run any event sequence through the merger, see before/after
icons/                      placeholder PNG icons (swap with your own artwork)
```

No build step, no bundler, no TypeScript compile — content-script files are classic scripts loaded in order by `manifest.json` and share a `window.MTR` namespace; the background worker, popup, and dashboard use native ES modules (`import`/`export`), which Chrome supports directly for extension pages and MV3 service workers.

## Why it's architected this way

**Dependency-free, incremental persistence.** Every caption update — even partial, still-growing ones — is sent from the content script to the background worker and written straight into IndexedDB. The service worker never relies on in-memory state surviving a suspend; if Chrome kills it, the next message wakes it up and it writes to IndexedDB again. Capture itself lives in the content script, so closing the popup does nothing to it.

**The merging engine (`content/core/deduplication.js`)** is the piece most caption extensions get wrong, so it's unit-tested (29 cases in `tests/deduplication.test.js`) and has a CLI tool for inspecting its behavior (see "Intelligent caption merging" below). It's also generic across platforms now — Google Meet's rolling-buffer handling used to be special-cased in that one adapter; it's implemented once in the engine instead, so Teams/Zoom/Webex/generic get the same sophistication automatically.

**Platform adapters are isolated** (`content/adapters/*.js`) so a selector change on one platform never touches another, and each adapter implements the same small interface (`isInMeeting`, `findCaptionContainer`, `observeContainer`, `getMeetingTitle`). A `BaseAdapter` watchdog re-finds the caption container every 2s if it's been removed/replaced, which is normal behavior for all of these single-page apps.

## Intelligent caption merging

Meeting platforms update captions progressively, so the same sentence often arrives as several fragments (`"We need to"` → `"We need to complete"` → `"...the deployment by Friday."`). The merging engine in `content/core/deduplication.js` consolidates these deterministically — no fuzzy-only matching, no LLM, no network call — using, per incoming raw caption event, this priority order:

1. **Identical re-fire** — the exact same text arriving again (a duplicate mutation) is a no-op.
2. **Prefix growth** — new text starts with the old text: the platform resent the whole growing line; just take the added suffix.
3. **Sliding-window overlap** — the platform's caption buffer dropped old content from the front while appending new content at the end (confirmed live on Google Meet, which keeps a rolling multi-sentence buffer in one DOM element). Detected by finding the longest word-sequence overlap (≥2 words, to rule out a coincidental shared word) between the end of the old text and the start of the new text; only the genuinely new tail words are appended, so content already committed is never re-emitted and content still pending is never lost.
4. **Correction** — the new text is close in length and shares most of its leading words with the old text, but isn't a prefix/suffix of it (`"...on Thursday."` → `"...on Friday."`). Detected with a token-prefix-overlap ratio plus a Jaccard-similarity confirmation — structural agreement is the decider, similarity is only a secondary signal, per the "don't rely on fuzzy similarity alone" requirement. This replaces the earlier entry **in place** (reusing its id) rather than appending a duplicate, and works even if the original had already been finalized (e.g. it looked like a complete sentence before being revised).
5. **Incremental addition** — same speaker (or both unknown), arriving within a short gap (4s; halved to 1.5s when speaker identity is unavailable on either side, per the "be conservative without a speaker" rule), and the pending text doesn't already end in sentence-ending punctuation: concatenate with a space. This is what turns `"The deployment is"` + `"scheduled for"` + `"next Monday."` into one sentence even though none of them is a prefix of the next.
6. **Otherwise** — treated as a new, unrelated utterance. The old pending fragment is preserved as its own finalized entry (never discarded), and a new one starts. This is the fallback for "if uncertain, keep separate."

Independently of all of the above, **every event is re-scanned for English sentence terminators (`.`/`!`/`?`)** the instant it's seen, and each complete sentence is split off and finalized as its own entry right away — only the trailing, not-yet-terminated remainder stays "live." This is what makes two complete sentences never merge (rule 4 from the spec) and what makes a comma-joined clause (`"The project is ready,"` + `"but we still need approval."`) correctly become one entry while the next, separate sentence does not. A speaker change always finalizes whatever was pending under the old speaker first — entries never mix speakers. Timestamps are preserved, not fabricated: a consolidated entry's timestamp is when its first fragment appeared, not when it was finalized.

### Scenario-by-scenario results

Run `node tests/merge-preview.js` to see all of these (and the real Google Meet rolling-buffer case) executed live, before/after:

| # | Input fragments | Output |
|---|---|---|
| A | `"We should discuss"` → `"...the new architecture"` → `"...tomorrow."` | one entry: `"We should discuss the new architecture tomorrow."` |
| B | `"The deployment is"` / `"scheduled for"` / `"next Monday."` (disjoint) | one entry: `"The deployment is scheduled for next Monday."` |
| C | 3 independent complete sentences | 3 separate entries |
| D | John's sentence, then Sarah's | 2 entries, correctly attributed, never mixed |
| E | `"...on Thursday."` then `"...on Friday."` | 1 entry, replaced in place: `"...on Friday."` |
| F | `"I think, I think we should reconsider."` | preserved verbatim — repetition is part of the text, not a merge artifact |
| G | `"The project is ready,"` / `"but we still need approval."` / `"Once approval arrives, we can proceed."` | 2 entries: the comma-joined clause merges, the next sentence doesn't |
| Real Meet sample | 1 DOM update revealing 6 complete sentences, then the buffer slides (drops the earliest ones, adds a new clause) | 7 correctly separated entries, nothing dropped by the slide |

### Raw caption events (section 8 design trade-off)

Every raw, pre-merge adapter event is also appended to a new `rawEvents` IndexedDB store (`storage/transcript-repository.js`: `addRawEvent`/`getRawEvents`), independent of what the merging algorithm decides to do with it. This means the original captured fragments are never thrown away, so the merge logic can be improved later and historical sessions could in principle be reprocessed from their raw events instead of being stuck with whatever the algorithm produced at capture time.

**Trade-off, stated plainly:** this adds one `chrome.runtime.sendMessage` + one IndexedDB write per raw adapter event (i.e., per debounced DOM mutation during active speech — not per keystroke), which is more write volume than the consolidated-entries-only approach. That's the simplest version that satisfies "retained wherever practical" without restructuring the whole pipeline (e.g. without batching, compressing, or capping retention) — a reasonable next step if this ever shows up as a real bottleneck, but not implemented here since it hasn't been needed. The schema change itself is purely additive: `DB_VERSION` went from 1 to 2, the upgrade only ever adds the new store, and `tests/indexeddb-persistence.test.js` verifies a database seeded at v1 keeps its existing sessions and entries completely untouched after the v2 upgrade runs.

**No automatic reprocessing of historical transcripts is implemented.** Existing saved sessions keep whatever entries they already have; nothing in this change touches them. Raw events only start accumulating for sessions recorded after this update. Building a "re-run the merger over an old session's raw events and preview the result before applying it" tool would be a reasonable follow-up — `tests/merge-preview.js` already contains the exact logic such a tool would reuse (`runPreview`, exported) — but it doesn't exist yet, so no historical data has been or will be silently rewritten.

## What's actually verified vs. experimental

- **Google Meet — verified against a live call (2026-12-18).** The first implementation used a plausible-but-wrong strategy (an `aria-live` region heuristic) and it broke exactly as you'd expect: it latched onto an unrelated, invisible screen-reader announcer element and, on one run, onto the pre-join lobby toast ("Your meeting's ready…") instead of real captions. A live DOM dump showed Meet's actual caption markup — `div.nMcdL.bj4p3b` per line, speaker name in `.NWpY1d`, caption text in `.ygicle.VbkSUe` — and, importantly, that **a single line element holds a rolling multi-sentence buffer**, not one sentence at a time, and can drop old sentences from the front once it's full. The adapter and the dedup engine were both rewritten around this: each punctuation-terminated sentence in the buffer is split out and finalized the moment it's seen (so a sentence can never be silently dropped when the window slides), and only the trailing, still-forming fragment is treated as a growing live entry. This is now the most-verified adapter; container discovery no longer depends on `aria-live` at all for Meet.
- **Microsoft Teams, Zoom, Webex** — still unverified against a live call, explicitly marked `EXPERIMENTAL` in the adapter source. Given what Meet's "verify before trusting an aria-live/heuristic guess" lesson showed, treat these as a starting point only — if captions aren't picked up, open DevTools on the real caption element (right-click the caption text → Inspect → Copy outerHTML a couple of parent levels up) and update the `SELECTORS` object at the top of that one adapter file.
- **Generic fallback** — click-to-select any element on any page; this has no platform-specific assumptions to go stale, so it's the most durable option for a site not covered above.

**If an adapter doesn't pick up captions on your platform:** open DevTools on the caption region, confirm its current selectors, and update the `SELECTORS` object at the top of that one adapter file — nothing else needs to change.

## Installing (Load Unpacked)

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select this project folder (the one containing `manifest.json`).
4. Pin the extension (puzzle-piece icon → pin) for easy access.

## Using it

1. Join a meeting on Google Meet / Teams / Zoom / Webex and turn on live captions ("CC") in that app.
2. Click the extension icon. It auto-detects the platform; if captions aren't visible on the page yet you'll see a banner asking you to enable them.
3. Click **Start Capture**. The toolbar badge shows `REC` while capturing.
4. Captions appear live in the popup, grouped by speaker when the platform exposes a name (shown as *Unknown speaker* otherwise).
5. Close the popup any time — capture keeps running in the tab. Reopen the popup to see it's still going and to see transcript updates so far.
6. **Pause/Resume** as needed; **Stop & Save** finalizes the session.
7. **Export** (txt / json / srt) from the popup, or click **History** to open the full dashboard, browse every past meeting, search across all transcripts, multi-select for bulk export/delete, or delete history permanently.

For a site not in the supported list, open the popup on that page and click **Select caption area manually**, then click the on-page element that contains the live captions.

## Export formats

- **TXT** — `Meeting / Platform / Date` header, then `[HH:MM:SS] Speaker:` + caption text per entry.
- **JSON** — full structured dump: session metadata + every entry exactly as defined in the data model below.
- **SRT** — standard subtitle format. **Caption end times are derived, not platform-provided:** each subtitle's end time is the next caption's start time (capped at 7s) or a fixed 4s for the final line. This is a presentation heuristic only; it never affects the stored transcript, and it's documented again at the top of `utils/export-manager.js`.

## Data model

```json
{
  "id": "unique-id",
  "meetingId": "meeting-session-id",
  "speaker": "John Doe",
  "text": "We should complete the deployment by Friday.",
  "timestamp": "2026-12-18T10:35:21.000Z",
  "relativeTimestamp": 125,
  "platform": "google-meet",
  "isFinal": true
}
```

`speaker` is `null` — never a guessed name — when the platform doesn't expose one. `timestamp` is set when the caption line first appeared, not when it was finalized.

Each session also has a `rawEvents` log (same database, separate store) of the original pre-merge caption events, for debugging and potential future reprocessing — see "Intelligent caption merging" above.

## Storage and privacy

- Transcript sessions and entries live in **IndexedDB** (`mtr_transcripts` database), scoped to this extension — nothing leaves your machine.
- Only small preferences live in `chrome.storage.local`.
- No `host_permissions` beyond the four supported meeting domains; the generic fallback uses `activeTab`, which only grants access to the page you're already looking at when you click the extension icon.
- No analytics, no remote logging, no third-party requests of any kind — check `utils/export-manager.js` and `storage/*` if you want to verify there's no network call in the data path.
- **Delete All History** in the dashboard permanently wipes every stored session and entry.
- Transcripts may contain confidential meeting content — they're stored unencrypted in your browser profile's IndexedDB like any other site data; treat the files you export the same way you'd treat any other meeting notes.

## Running the tests

```
npm test
```

This runs `node --test tests/` (42 tests): the merging engine (all scenarios A-G above, duplicate mutations, corrections, missing-speaker conservatism, genuine repeats, sentence boundaries, long pauses, sliding-window overlap, empty captions, unicode/multilingual text, explicit stream lifecycle, timestamp preservation), the speaker-parsing heuristics, the TXT/JSON/SRT export builders, and IndexedDB persistence (schema upgrade safety, a full session lifecycle including a correction, deletion scoping, search) against a minimal in-memory IndexedDB (`tests/mocks/fake-indexeddb.js`, since Node has no native IndexedDB). These are unit tests against pure logic and a DB substitute — they do not and cannot substitute for testing against a real meeting's DOM.

To interactively inspect the merging algorithm on any sequence of raw captions:

```
node tests/merge-preview.js                    # bundled representative scenarios, before/after
node tests/merge-preview.js path/to/events.json  # your own sequence (see the file header for the format)
```

## Known limitations

- Teams/Zoom/Webex selectors are best-effort and unverified against a live call (see above) — expect to need to adjust `SELECTORS` in those three adapter files.
- The sentence splitter treats any `.`/`!`/`?` as a sentence end, so abbreviations/decimals (e.g. "Dr. Smith", "v2.5") can occasionally split into an extra short entry. This only ever produces *more, smaller* entries — it cannot lose words — so it's a cosmetic issue, not a data-loss one. It also doesn't recognize non-ASCII sentence punctuation (e.g. CJK `。！？`), so a caption using only those stays "open" until something else closes it (next unrelated fragment, stream end, or stop-capture) — again no data loss, just later finalization.
- The correction heuristic (token-prefix-overlap + Jaccard similarity) can occasionally mistake a short, structurally-similar-but-actually-new sentence for a correction of the previous one, or miss a correction phrased very differently from the original. Given the explicit priority on not losing information, this only affects which existing entry a replacement lands on — it never deletes content outright.
- The generic fallback assumes captions render as either per-line child elements or a single evolving text block; wildly different caption UIs (e.g., canvas-rendered captions, which cannot be read from the DOM by any extension) are out of scope by design.
- Speaker identification quality depends entirely on what the platform exposes in the DOM; some platforms don't label every line.
- SRT end-times are heuristic, as noted above.

## Replacing the icons

`icons/*.png` are flat placeholder squares generated for this build. Swap them with real artwork at the same four sizes (16/32/48/128) whenever you like — nothing else needs to change.
