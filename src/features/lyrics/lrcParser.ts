/**
 * Fast, zero-dependency lyrics & transcript parser.
 * Converts LRC, Enhanced LRC (word-level karaoke), WebVTT, SRT, and plain text
 * ONCE upon fetch into a monotonically sorted array ready for O(log N) binary search.
 */

export interface LyricWord {
  text: string;
  startMs: number;
  endMs: number;
}

export interface LyricLine {
  index: number;
  startMs: number;
  endMs: number;
  text: string;
  words?: LyricWord[];
}

export type LyricsSource = 'lrclib' | 'youtube-timedtext' | 'plain';

export interface ParsedLyrics {
  trackKey: string;
  synced: boolean;
  hasWordTimings: boolean;
  instrumental: boolean;
  source: LyricsSource;
  lines: LyricLine[];
  plainText: string;
  language?: string;
  isLiveEstimated?: boolean;
  manualSelection?: boolean;
  offsetMs?: number;
  schemaVersion?: number;
  fetchedAt: number;
}

const LINE_TIMESTAMP_RE = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
const ENHANCED_WORD_RE = /<(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?>([^<]*)/g;
const OFFSET_TAG_RE = /^\[offset\s*:\s*([+-]?\d+)\s*\]$/i;
const METADATA_TAG_RE = /^\[(ti|ar|al|au|by|length|re|ve|la|id)\s*:.*\]$/i;

function toMs(minutesStr: string, secondsStr: string, fracStr?: string): number {
  const mins = Number.parseInt(minutesStr, 10) || 0;
  const secs = Number.parseInt(secondsStr, 10) || 0;
  let ms = 0;
  if (fracStr) {
    if (fracStr.length === 1) ms = Number.parseInt(fracStr, 10) * 100;
    else if (fracStr.length === 2) ms = Number.parseInt(fracStr, 10) * 10;
    else ms = Number.parseInt(fracStr.slice(0, 3), 10);
  }
  return mins * 60_000 + secs * 1_000 + ms;
}

function parseVttTimestamp(raw: string): number {
  const cleaned = raw.trim().replace(',', '.');
  const parts = cleaned.split(':');
  if (parts.length === 3) {
    const hours = Number.parseInt(parts[0], 10) || 0;
    const mins = Number.parseInt(parts[1], 10) || 0;
    const [secStr, msStr = '0'] = parts[2].split('.');
    return hours * 3_600_000 + toMs(String(mins), secStr, msStr);
  }
  if (parts.length === 2) {
    const [secStr, msStr = '0'] = parts[1].split('.');
    return toMs(parts[0], secStr, msStr);
  }
  return 0;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, code) => String.fromCharCode(Number.parseInt(code, 10)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => String.fromCharCode(Number.parseInt(hex, 16)));
}

function stripTags(input: string): string {
  return decodeHtmlEntities(input.replace(/<[^>]+>/g, ''))
    .replace(/\s+/g, ' ')
    .trim();
}

function finalizeLines(
  rawLines: {startMs: number; endMs?: number; text: string; words?: LyricWord[]}[],
): {lines: LyricLine[]; hasWordTimings: boolean} {
  const sorted = rawLines
    .filter((entry) => entry.text.length > 0)
    .sort((a, b) => a.startMs - b.startMs);

  let hasWordTimings = false;
  const lines: LyricLine[] = sorted.map((entry, idx) => {
    const nextStart = sorted[idx + 1]?.startMs;
    const fallbackEnd =
      nextStart !== undefined && nextStart > entry.startMs
        ? nextStart
        : entry.startMs + 5_000;
    const endMs =
      entry.endMs !== undefined && entry.endMs > entry.startMs
        ? Math.min(entry.endMs, nextStart !== undefined && nextStart > entry.startMs ? nextStart : entry.endMs)
        : fallbackEnd;

    let words = entry.words;
    if (words && words.length > 0) {
      hasWordTimings = true;
      words = words.map((w, wi) => {
        const nextWordStart = words![wi + 1]?.startMs;
        const wEnd =
          w.endMs > w.startMs
            ? w.endMs
            : nextWordStart !== undefined && nextWordStart > w.startMs
              ? nextWordStart
              : endMs;
        return {
          text: w.text,
          startMs: w.startMs,
          endMs: Math.max(w.startMs + 80, wEnd),
        };
      });
    }

    return {
      index: idx,
      startMs: entry.startMs,
      endMs: Math.max(entry.startMs + 250, endMs),
      text: entry.text,
      ...(words && words.length > 0 ? {words} : {}),
    };
  });

  return {lines, hasWordTimings};
}

/**
 * Parses standard `[mm:ss.xx]` LRC and Enhanced LRC `<mm:ss.xx>` word-level timestamps.
 */
export function parseLrc(
  rawLrc: string,
  trackKey: string,
  source: LyricsSource = 'lrclib',
): ParsedLyrics {
  const rows = rawLrc.replace(/\r\n?/g, '\n').split('\n');
  let offsetMs = 0;

  const extracted: {startMs: number; text: string; words?: LyricWord[]}[] = [];

  for (const rawRow of rows) {
    const row = rawRow.trim();
    if (!row) continue;

    const offsetMatch = OFFSET_TAG_RE.exec(row);
    if (offsetMatch) {
      offsetMs = Number.parseInt(offsetMatch[1], 10) || 0;
      continue;
    }

    if (METADATA_TAG_RE.test(row)) continue;

    LINE_TIMESTAMP_RE.lastIndex = 0;
    const timestamps: number[] = [];
    let match: RegExpExecArray | null;
    let lastMatchEnd = 0;

    while ((match = LINE_TIMESTAMP_RE.exec(row)) !== null) {
      const ms = Math.max(0, toMs(match[1], match[2], match[3]) + offsetMs);
      timestamps.push(ms);
      lastMatchEnd = LINE_TIMESTAMP_RE.lastIndex;
    }

    if (timestamps.length === 0) continue;

    const remainder = row.slice(lastMatchEnd).trim();
    if (!remainder) continue;

    // Detect Enhanced LRC inline word timestamps `<mm:ss.xx>word`
    ENHANCED_WORD_RE.lastIndex = 0;
    const rawWords: {startMs: number; text: string}[] = [];
    let wMatch: RegExpExecArray | null;
    while ((wMatch = ENHANCED_WORD_RE.exec(remainder)) !== null) {
      const wText = wMatch[4].trim();
      if (!wText) continue;
      rawWords.push({
        startMs: Math.max(0, toMs(wMatch[1], wMatch[2], wMatch[3]) + offsetMs),
        text: wText,
      });
    }

    const cleanText =
      rawWords.length > 0
        ? rawWords.map((w) => w.text).join(' ').replace(/\s+/g, ' ').trim()
        : remainder.replace(/\s+/g, ' ').trim();

    if (!cleanText) continue;

    for (const startMs of timestamps) {
      const words: LyricWord[] | undefined =
        rawWords.length > 0
          ? rawWords.map((w, wi) => ({
              text: w.text,
              startMs: w.startMs,
              endMs: rawWords[wi + 1]?.startMs ?? w.startMs + 450,
            }))
          : undefined;
      extracted.push({startMs, text: cleanText, words});
    }
  }

  const {lines, hasWordTimings} = finalizeLines(extracted);
  const plainText = lines.map((l) => l.text).join('\n');

  return {
    trackKey,
    synced: lines.length > 0,
    hasWordTimings,
    instrumental: false,
    source,
    lines,
    plainText,
    fetchedAt: Date.now(),
  };
}

/**
 * Parses WebVTT and SRT captions (including YouTube inline `<hh:mm:ss.xxx><c>word</c>` cues).
 */
export function parseVttOrSrt(
  raw: string,
  trackKey: string,
  source: LyricsSource = 'youtube-timedtext',
): ParsedLyrics {
  const normalized = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const blocks = normalized.split(/\n{2,}/);
  const extracted: {startMs: number; endMs?: number; text: string; words?: LyricWord[]}[] = [];

  for (const block of blocks) {
    const blockLines = block
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (blockLines.length === 0) continue;
    if (blockLines[0].startsWith('WEBVTT') || blockLines[0].startsWith('NOTE')) continue;

    const arrowIdx = blockLines.findIndex((l) => l.includes('-->'));
    if (arrowIdx === -1) continue;

    const timingLine = blockLines[arrowIdx];
    const [startRaw, endRawWithSettings] = timingLine.split('-->');
    if (!startRaw || !endRawWithSettings) continue;

    const startMs = parseVttTimestamp(startRaw);
    const endToken = endRawWithSettings.trim().split(/\s+/)[0] ?? '';
    const endMs = parseVttTimestamp(endToken);

    const payloadRaw = blockLines.slice(arrowIdx + 1).join(' ');
    if (!payloadRaw) continue;

    // Extract inline WebVTT karaoke cues like `<00:01:12.400><c> word</c>` if present
    const vttWordRe = /<(\d{2}:\d{2}:\d{2}\.\d{3})>(?:<c[^>]*>)?([^<]+)(?:<\/c>)?/g;
    const words: LyricWord[] = [];
    let firstInlineIdx = -1;
    let wm: RegExpExecArray | null;
    while ((wm = vttWordRe.exec(payloadRaw)) !== null) {
      if (firstInlineIdx === -1) firstInlineIdx = wm.index;
      const wStart = parseVttTimestamp(wm[1]);
      const wText = stripTags(wm[2]);
      if (wText) {
        words.push({text: wText, startMs: wStart, endMs: wStart + 350});
      }
    }

    if (words.length > 0 && firstInlineIdx > 0) {
      const leading = stripTags(payloadRaw.slice(0, firstInlineIdx));
      if (leading) {
        words.unshift({text: leading, startMs, endMs: words[0].startMs});
      }
    }

    const cleanText = stripTags(payloadRaw);
    if (!cleanText) continue;

    // Deduplicate overlapping rolling caption lines common in YouTube auto-captions
    const prev = extracted[extracted.length - 1];
    if (prev && prev.text === cleanText && Math.abs(prev.startMs - startMs) < 1200) {
      prev.endMs = Math.max(prev.endMs ?? startMs, endMs);
      continue;
    }

    extracted.push({
      startMs,
      endMs: endMs > startMs ? endMs : undefined,
      text: cleanText,
      words: words.length > 1 ? words : undefined,
    });
  }

  const {lines, hasWordTimings} = finalizeLines(extracted);
  return {
    trackKey,
    synced: lines.length > 0,
    hasWordTimings,
    instrumental: false,
    source,
    lines,
    plainText: lines.map((l) => l.text).join('\n'),
    fetchedAt: Date.now(),
  };
}

interface YoutubeJson3Seg {
  utf8?: string;
  tOffsetMs?: number;
}

interface YoutubeJson3Event {
  tStartMs?: number;
  dDurationMs?: number;
  segs?: YoutubeJson3Seg[];
}

export interface YoutubeJson3Payload {
  events?: YoutubeJson3Event[];
}

/**
 * Parses YouTube `fmt=json3` timedtext payload into unified sorted `LyricLine[]`,
 * extracting word-level karaoke timings whenever `tOffsetMs` segment offsets exist.
 */
export function parseYoutubeJson3(
  payload: YoutubeJson3Payload,
  trackKey: string,
  source: LyricsSource = 'youtube-timedtext',
): ParsedLyrics {
  const events = Array.isArray(payload?.events) ? payload.events : [];
  const extracted: {startMs: number; endMs?: number; text: string; words?: LyricWord[]}[] = [];

  for (const ev of events) {
    if (typeof ev.tStartMs !== 'number' || !Array.isArray(ev.segs) || ev.segs.length === 0) {
      continue;
    }

    const startMs = Math.max(0, Math.round(ev.tStartMs));
    const endMs =
      typeof ev.dDurationMs === 'number' && ev.dDurationMs > 0
        ? startMs + Math.round(ev.dDurationMs)
        : undefined;

    const words: LyricWord[] = [];
    const textParts: string[] = [];

    for (const seg of ev.segs) {
      const rawUtf8 = typeof seg.utf8 === 'string' ? seg.utf8 : '';
      const clean = decodeHtmlEntities(rawUtf8).replace(/\s+/g, ' ').trim();
      if (!clean || clean === '\n') continue;
      textParts.push(clean);

      if (typeof seg.tOffsetMs === 'number' && seg.tOffsetMs >= 0) {
        const wStart = startMs + Math.round(seg.tOffsetMs);
        words.push({
          text: clean,
          startMs: wStart,
          endMs: wStart + 320,
        });
      }
    }

    const lineText = textParts.join(' ').replace(/\s+/g, ' ').trim();
    if (!lineText) continue;

    // Skip non-lyric bracket noise like `[Music]` or `[Applause]` only when standalone
    if (/^\[(?:music|applause|laughter|cheering)\]$/i.test(lineText)) continue;

    const prev = extracted[extracted.length - 1];
    if (prev && prev.text === lineText && Math.abs(prev.startMs - startMs) < 1200) {
      prev.endMs = Math.max(prev.endMs ?? startMs, endMs ?? startMs);
      continue;
    }

    extracted.push({
      startMs,
      endMs,
      text: lineText,
      words: words.length > 1 ? words : undefined,
    });
  }

  const {lines, hasWordTimings} = finalizeLines(extracted);
  return {
    trackKey,
    synced: lines.length > 0,
    hasWordTimings,
    instrumental: false,
    source,
    lines,
    plainText: lines.map((l) => l.text).join('\n'),
    fetchedAt: Date.now(),
  };
}

/**
 * Builds an unsynced readable lyric object when only plain text lyrics are available.
 */
export function parsePlainLyrics(rawText: string, trackKey: string): ParsedLyrics {
  const textLines = rawText
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  const lines: LyricLine[] = textLines.map((text, index) => ({
    index,
    startMs: 0,
    endMs: 0,
    text,
  }));

  return {
    trackKey,
    synced: false,
    hasWordTimings: false,
    instrumental: false,
    source: 'plain',
    lines,
    plainText: textLines.join('\n'),
    fetchedAt: Date.now(),
  };
}

/**
 * Pure O(log N) binary search returning the active lyric line index for `positionMs`,
 * or -1 if playback is before the first lyric line or lyrics are unsynced.
 */
export function findActiveLineIndex(lines: readonly LyricLine[], positionMs: number): number {
  const len = lines.length;
  if (len === 0) return -1;
  if (positionMs < lines[0].startMs) return -1;

  let lo = 0;
  let hi = len - 1;
  let best = -1;

  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (lines[mid].startMs <= positionMs) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  return best;
}
