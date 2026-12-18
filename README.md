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
  indexeddb.js              raw IndexedDB wrapper (sessions + entries object stores)
  transcript-repository.js  the only module the rest of the app talks to for data
  settings.js               chrome.storage.local wrapper for small preferences
popup/                      the toolbar popup (current meeting + live transcript)
dashboard/                  full-page "View All Meetings" history dashboard
utils/
  logger.js, platform-detector.js, export-manager.js (TXT/JSON/SRT builders)
tests/                      node:test unit tests for the caption-processing core
icons/                      placeholder PNG icons (swap with your own artwork)
```

No build step, no bundler, no TypeScript compile — content-script files are classic scripts loaded in order by `manifest.json` and share a `window.MTR` namespace; the background worker, popup, and dashboard use native ES modules (`import`/`export`), which Chrome supports directly for extension pages and MV3 service workers.

## Why it's architected this way

**Dependency-free, incremental persistence.** Every caption update — even partial, still-growing ones — is sent from the content script to the background worker and written straight into IndexedDB. The service worker never relies on in-memory state surviving a suspend; if Chrome kills it, the next message wakes it up and it writes to IndexedDB again. Capture itself lives in the content script, so closing the popup does nothing to it.

**The deduplication engine (`content/core/deduplication.js`)** is the piece most caption extensions get wrong, so it's unit-tested (`tests/deduplication.test.js`). Each caption-rendering DOM element is treated as a "stream." For each stream:
- Growing text (`"We should"` → `"We should complete the deployment"`) updates the *same* transcript entry — no duplicate rows for interim updates.
- A genuinely new sentence appearing in the same DOM slot (common once a platform recycles a caption line for the next utterance) **finalizes the old entry and starts a new one**, so words are never overwritten/lost.
- A speaker change on the same DOM slot does the same.
- A short exact-duplicate window (800ms) absorbs double-fired mutation events without touching legitimate repeated speech seconds/minutes later.
- A stream that goes quiet for 2.5s with no explicit "ended" signal is finalized automatically (handles elements that just disappear).

**Platform adapters are isolated** (`content/adapters/*.js`) so a selector change on one platform never touches another, and each adapter implements the same small interface (`isInMeeting`, `findCaptionContainer`, `observeContainer`, `getMeetingTitle`). A `BaseAdapter` watchdog re-finds the caption container every 2s if it's been removed/replaced, which is normal behavior for all of these single-page apps.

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

This runs `node --test tests/`, covering the deduplication engine (growing captions, finalize-and-new on sentence/speaker change, concurrent-speaker isolation, duplicate suppression, stale-stream flushing), the speaker-parsing heuristics, and the TXT/JSON/SRT export builders. These are unit tests against pure logic — they do not and cannot substitute for testing against a real meeting's DOM.

## Known limitations

- Teams/Zoom/Webex selectors are best-effort and unverified against a live call (see above) — expect to need to adjust `SELECTORS` in those three adapter files.
- The Google Meet sentence-splitter treats any `.`/`!`/`?` as a sentence end, so abbreviations/decimals (e.g. "Dr. Smith", "v2.5") can occasionally split into an extra short entry. This only ever produces *more, smaller* entries — it cannot lose words — so it's a cosmetic issue, not a data-loss one.
- The generic fallback assumes captions render as either per-line child elements or a single evolving text block; wildly different caption UIs (e.g., canvas-rendered captions, which cannot be read from the DOM by any extension) are out of scope by design.
- Speaker identification quality depends entirely on what the platform exposes in the DOM; some platforms don't label every line.
- SRT end-times are heuristic, as noted above.

## Replacing the icons

`icons/*.png` are flat placeholder squares generated for this build. Swap them with real artwork at the same four sizes (16/32/48/128) whenever you like — nothing else needs to change.
