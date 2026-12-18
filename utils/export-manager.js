// Builds TXT/JSON/SRT representations of a transcript and triggers a local
// download via chrome.downloads — no network requests, no servers.

function pad(n, len = 2) {
  return String(n).padStart(len, '0');
}

function secondsToHMS(totalSeconds) {
  const s = Math.max(0, Math.round(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${pad(h)}:${pad(m)}:${pad(sec)}`;
}

function secondsToSrtTime(totalSeconds) {
  const s = Math.max(0, totalSeconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = Math.floor(s % 60);
  const ms = Math.round((s - Math.floor(s)) * 1000);
  return `${pad(h)}:${pad(m)}:${pad(sec)},${pad(ms, 3)}`;
}

function formatDate(ms) {
  if (!ms) return 'Unknown date';
  const d = new Date(ms);
  return d.toLocaleDateString(undefined, { day: '2-digit', month: 'long', year: 'numeric' });
}

export function sanitizeFilename(name) {
  return (name || 'meeting').replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, '_').slice(0, 80);
}

export function buildFilenameBase(session) {
  const date = session.startTime ? new Date(session.startTime) : new Date();
  const dateStr = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(
    date.getHours()
  )}${pad(date.getMinutes())}`;
  return `${sanitizeFilename(session.title)}_${dateStr}`;
}

export function buildTxt(session, entries) {
  const lines = [];
  lines.push(`Meeting: ${session.title || 'Untitled meeting'}`);
  lines.push(`Platform: ${session.platformLabel || session.platform}`);
  lines.push(`Date: ${formatDate(session.startTime)}`);
  if (session.meetingUrl) lines.push(`URL: ${session.meetingUrl}`);
  lines.push('');

  for (const entry of entries) {
    const hms = secondsToHMS(entry.relativeTimestamp);
    const speaker = entry.speaker || 'Unknown speaker';
    lines.push(`[${hms}] ${speaker}:`);
    lines.push(entry.text);
    lines.push('');
  }

  return lines.join('\n');
}

export function buildJson(session, entries) {
  return JSON.stringify(
    {
      meeting: {
        id: session.id,
        title: session.title,
        platform: session.platform,
        platformLabel: session.platformLabel,
        meetingUrl: session.meetingUrl,
        startTime: session.startTime,
        endTime: session.endTime,
        duration: session.duration,
        status: session.status,
        speakers: session.speakers || []
      },
      entries
    },
    null,
    2
  );
}

/**
 * SRT requires an end time per subtitle, which captions DOM rarely exposes.
 * We derive it from the next entry's start time (capped so slow speech
 * doesn't produce an absurdly long subtitle), falling back to a fixed
 * duration for the final entry. This is a presentation heuristic only —
 * it does not affect the stored transcript data.
 */
export function buildSrt(session, entries) {
  const MIN_DURATION = 1.2;
  const MAX_DURATION = 7;
  const FINAL_DURATION = 4;

  const blocks = entries.map((entry, i) => {
    const start = entry.relativeTimestamp;
    const next = entries[i + 1];
    let end;
    if (next) {
      end = Math.min(next.relativeTimestamp, start + MAX_DURATION);
      end = Math.max(end, start + MIN_DURATION);
    } else {
      end = start + FINAL_DURATION;
    }
    const text = entry.speaker ? `${entry.speaker}: ${entry.text}` : entry.text;
    return `${i + 1}\n${secondsToSrtTime(start)} --> ${secondsToSrtTime(end)}\n${text}\n`;
  });

  return blocks.join('\n');
}

const MIME = { txt: 'text/plain', json: 'application/json', srt: 'application/x-subrip' };

export async function downloadExport(session, entries, format) {
  const builders = { txt: buildTxt, json: buildJson, srt: buildSrt };
  const builder = builders[format];
  if (!builder) throw new Error(`Unsupported export format: ${format}`);

  const content = builder(session, entries);
  const filename = `${buildFilenameBase(session)}.${format}`;
  const blob = new Blob([content], { type: MIME[format] });
  const url = URL.createObjectURL(blob);

  try {
    await chrome.downloads.download({ url, filename, saveAs: false });
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  return filename;
}
