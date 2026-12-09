import {isPlatformBrowser} from '@angular/common';
import {inject, Injectable, PLATFORM_ID} from '@angular/core';

import {Track} from '../../app/core/music-models';
import {
  LyricLine,
  ParsedLyrics,
  parseLrc,
  parsePlainLyrics,
  parseVttOrSrt,
  parseYoutubeJson3,
  YoutubeJson3Payload,
} from './lrcParser';
import {
  SanitizedLyricsQuery,
  sanitizeTrackForLyrics,
  scoreLyricsCandidate,
} from './lyricsQueryCleaner';

const DB_NAME = 'a7_music_lyrics_v1';
const DB_VERSION = 1;
const STORE_LYRICS = 'lyrics';
const STORE_TRANSLATIONS = 'translations';
const CACHE_TTL_MS = 1000 * 60 * 60 * 24 * 30; // 30 days offline persistence
const LYRICS_SCHEMA_VERSION = 2; // Bumped to auto-invalidate pre-Artist-Gate auto-matches

export interface LrcLibRecord {
  id: number;
  name?: string;
  trackName?: string;
  artistName?: string;
  albumName?: string;
  duration?: number;
  instrumental?: boolean;
  plainLyrics?: string | null;
  syncedLyrics?: string | null;
}

export interface ManualLyricsCandidate {
  id: number;
  trackName: string;
  artistName: string;
  albumName: string;
  durationSec: number;
  durationLabel: string;
  synced: boolean;
  hasPlain: boolean;
  record: LrcLibRecord;
}

interface CachedTranslationRecord {
  cacheKey: string;
  trackKey: string;
  targetLang: string;
  lines: string[];
  fetchedAt: number;
}

export interface TranslationResult {
  targetLang: string;
  lines: string[];
  cached: boolean;
}

const YOUTUBE_ID_RE = /^[a-zA-Z0-9_-]{11}$/;

function formatDurationLabel(sec: number): string {
  const s = Math.max(0, Math.round(sec || 0));
  if (s <= 0) return '';
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${mins}:${String(rem).padStart(2, '0')}`;
}

/**
 * Stable track key for IndexedDB persistence.
 * Binds cleanly to `videoId` when available so noisy YouTube uploads (e.g. "Mega Mix")
 * always reload the user's matched or manually selected lyrics in 0ms offline.
 */
export function buildLyricsTrackKey(track: Pick<Track, 'id' | 'videoId' | 'title' | 'artist'>): string {
  const vid = (track.videoId || '').trim();
  if (vid && !vid.startsWith('resolve:')) {
    return `vid:${vid}`;
  }
  const sanitized = sanitizeTrackForLyrics(track.title || '', track.artist || '');
  const key = sanitized.scoringText || sanitized.displayQuery.toLowerCase();
  if (key) return `meta:${key}`;
  return `id:${(track.id || 'unknown').trim().toLowerCase()}`;
}

/**
 * 4-Tier Zero-Server-Bloat Synced Lyrics Service:
 * - Tier 1: Local IndexedDB + In-Memory LRU (0ms, 100% offline, persists manual selections forever)
 * - Tier 2: Metadata Sanitizer + Strict & Multi-Variant Fuzzy LRCLIB Search (0 backend server traffic!)
 * - Tier 3: Lightweight YouTube TimedText Captions (`/api/lyrics/captions` — json3 & vtt)
 * - Tier 4: Plain Lyrics fallback mode + Interactive Manual Search saved directly to IndexedDB
 */
@Injectable({providedIn: 'root'})
export class LyricsService {
  private readonly platformId = inject(PLATFORM_ID);

  private dbPromise: Promise<IDBDatabase | null> | null = null;
  private readonly memoryCache = new Map<string, ParsedLyrics | null>();
  private readonly inFlight = new Map<string, Promise<ParsedLyrics | null>>();
  private readonly translationMemory = new Map<string, string[]>();
  private readonly translationInFlight = new Map<string, Promise<TranslationResult | null>>();

  /**
   * Computes a clean, user-editable default search query for a track (e.g. "Cheb Khaled Nebghik").
   */
  getSanitizedQuery(track: Pick<Track, 'title' | 'artist'>): SanitizedLyricsQuery {
    return sanitizeTrackForLyrics(track.title || '', track.artist || '');
  }

  /**
   * Resolves synced (or plain) lyrics for a track using the 4-tier Client-First waterfall.
   */
  async getLyrics(track: Track, opts?: {forceRefresh?: boolean}): Promise<ParsedLyrics | null> {
    if (!isPlatformBrowser(this.platformId)) return null;

    const trackKey = buildLyricsTrackKey(track);
    if (!opts?.forceRefresh && this.memoryCache.has(trackKey)) {
      return this.memoryCache.get(trackKey) ?? null;
    }

    const pending = this.inFlight.get(trackKey);
    if (pending && !opts?.forceRefresh) {
      return pending;
    }

    const work = this.resolveFourTierWaterfall(track, trackKey, Boolean(opts?.forceRefresh))
      .then((res) => {
        this.rememberInMemory(trackKey, res);
        return res;
      })
      .finally(() => {
        this.inFlight.delete(trackKey);
      });

    this.inFlight.set(trackKey, work);
    return work;
  }

  /**
   * Direct browser search against LRCLIB `/api/search?q=...` for the interactive
   * Manual Lyrics Search inside LyricsOverlayView (0 backend load).
   */
  async searchManualCandidates(
    rawQuery: string,
    targetDurationSec = 0,
  ): Promise<ManualLyricsCandidate[]> {
    if (!isPlatformBrowser(this.platformId)) return [];
    const cleaned = rawQuery.trim();
    if (cleaned.length < 2) return [];

    const records = await this.fetchLrcLibJson<LrcLibRecord[]>(
      `https://lrclib.net/api/search?q=${encodeURIComponent(cleaned)}`,
    );
    if (!records || records.length === 0) return [];

    const queryInfo = sanitizeTrackForLyrics(cleaned, '');
    const seen = new Set<number>();
    const ranked: {score: number; item: ManualLyricsCandidate}[] = [];

    for (const rec of records) {
      if (seen.has(rec.id)) continue;
      if (!rec.syncedLyrics && !rec.plainLyrics) continue;
      seen.add(rec.id);

      const dur = typeof rec.duration === 'number' ? Math.round(rec.duration) : 0;
      const score = scoreLyricsCandidate(rec, queryInfo, targetDurationSec, {
        enforceArtistGate: false,
      });
      ranked.push({
        score,
        item: {
          id: rec.id,
          trackName: (rec.trackName || rec.name || 'Untitled').trim(),
          artistName: (rec.artistName || 'Unknown Artist').trim(),
          albumName: (rec.albumName || '').trim(),
          durationSec: dur,
          durationLabel: formatDurationLabel(dur),
          synced: Boolean(rec.syncedLyrics?.trim()),
          hasPlain: Boolean(rec.plainLyrics?.trim()),
          record: rec,
        },
      });
    }

    ranked.sort((a, b) => {
      // Prioritize synced results, then similarity + duration score
      if (a.item.synced !== b.item.synced) return a.item.synced ? -1 : 1;
      return b.score - a.score;
    });

    return ranked.slice(0, 8).map((r) => r.item);
  }

  /**
   * Permanently saves a user-picked manual search candidate into IndexedDB for `track`
   * so future plays open instantly in 0ms offline without re-searching.
   */
  async saveManualSelection(
    track: Track,
    candidate: ManualLyricsCandidate,
  ): Promise<ParsedLyrics | null> {
    if (!isPlatformBrowser(this.platformId)) return null;
    const trackKey = buildLyricsTrackKey(track);
    const parsed = this.convertLrcLibRecord(candidate.record, trackKey);
    if (!parsed || parsed.lines.length === 0) return null;

    parsed.manualSelection = true;
    parsed.schemaVersion = LYRICS_SCHEMA_VERSION;
    parsed.isLiveEstimated = false;
    parsed.offsetMs = 0;

    for (const key of this.translationMemory.keys()) {
      if (key.startsWith(`${trackKey}::`)) {
        this.translationMemory.delete(key);
      }
    }

    this.rememberInMemory(trackKey, parsed);
    await this.writeLyricsToIdb(parsed);
    return parsed;
  }

  /**
   * Persists a user's per-track lyric timing offset (in milliseconds) permanently
   * inside IndexedDB (`a7_music_lyrics_v1`) so Live recordings & YouTube videos
   * with intro silence stay synced across future sessions.
   */
  async saveTrackOffset(trackKey: string, offsetMs: number): Promise<void> {
    if (!isPlatformBrowser(this.platformId) || !trackKey) return;
    const clamped = Math.max(-120_000, Math.min(120_000, Math.round(offsetMs)));

    const mem = this.memoryCache.get(trackKey);
    if (mem) {
      const updated: ParsedLyrics = {...mem, offsetMs: clamped};
      this.memoryCache.set(trackKey, updated);
      await this.writeLyricsToIdb(updated);
      return;
    }

    const existing = await this.readLyricsFromIdb(trackKey);
    if (existing) {
      const updated: ParsedLyrics = {...existing, offsetMs: clamped};
      this.rememberInMemory(trackKey, updated);
      await this.writeLyricsToIdb(updated);
    }
  }

  /**
   * Batch-translates all lyric lines once in full context and caches locally in IndexedDB.
   */
  async translateLyrics(
    trackKey: string,
    lines: readonly LyricLine[],
    targetLang: string,
  ): Promise<TranslationResult | null> {
    if (!isPlatformBrowser(this.platformId) || lines.length === 0) return null;

    const lang = targetLang.trim().toLowerCase() || 'en';
    const cacheKey = `${trackKey}::v${LYRICS_SCHEMA_VERSION}::t3::${lang}`;

    const mem = this.translationMemory.get(cacheKey);
    if (mem && mem.length === lines.length) {
      return {targetLang: lang, lines: mem, cached: true};
    }

    const pending = this.translationInFlight.get(cacheKey);
    if (pending) return pending;

    const work = (async (): Promise<TranslationResult | null> => {
      // Tier 1: Local IndexedDB translation cache (0ms, works offline)
      const cached = await this.readTranslationFromIdb(cacheKey);
      if (cached && cached.lines.length === lines.length) {
        this.translationMemory.set(cacheKey, cached.lines);
        return {targetLang: lang, lines: cached.lines, cached: true};
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 14_000);
      try {
        const res = await fetch('/api/lyrics/translate', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({
            targetLang: lang,
            lines: lines.map((l) => l.text),
          }),
          signal: controller.signal,
        });
        if (!res.ok) return null;
        const data = (await res.json()) as {lines?: string[]};
        if (!Array.isArray(data.lines) || data.lines.length === 0) return null;

        const aligned = lines.map((orig, idx) => data.lines?.[idx]?.trim() || orig.text);
        this.translationMemory.set(cacheKey, aligned);
        void this.writeTranslationToIdb({
          cacheKey,
          trackKey,
          targetLang: lang,
          lines: aligned,
          fetchedAt: Date.now(),
        });
        return {targetLang: lang, lines: aligned, cached: false};
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
      }
    })().finally(() => {
      this.translationInFlight.delete(cacheKey);
    });

    this.translationInFlight.set(cacheKey, work);
    return work;
  }

  /**
   * Detects a smart default translation language based on the lyrics script
   * (Arabic lyrics -> English translation; non-Arabic lyrics -> Arabic translation).
   */
  detectDefaultTargetLang(lines: readonly LyricLine[]): string {
    const sample = lines
      .slice(0, 8)
      .map((l) => l.text)
      .join(' ');
    const hasArabic = /[\u0600-\u06FF]/.test(sample);
    return hasArabic ? 'en' : 'ar';
  }

  private async resolveFourTierWaterfall(
    track: Track,
    trackKey: string,
    forceRefresh: boolean,
  ): Promise<ParsedLyrics | null> {
    // ── TIER 1: Local IndexedDB Cache (0ms & 100% offline) ──
    if (!forceRefresh) {
      const cached = await this.readLyricsFromIdb(trackKey);
      const isValidSchema = Boolean(
        cached && (cached.manualSelection || (cached.schemaVersion ?? 1) >= LYRICS_SCHEMA_VERSION),
      );
      if (cached && isValidSchema && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
        return cached;
      }
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return null;
    }

    const sanitized = sanitizeTrackForLyrics(track.title || '', track.artist || '');

    // ── TIER 2: Sanitized Strict + Multi-Variant Fuzzy LRCLIB Search (0 Server Load) ──
    const lrcResult = await this.resolveFromLrcLib(track, trackKey, sanitized);
    if (lrcResult.synced && (lrcResult.synced.lines.length > 0 || lrcResult.synced.instrumental)) {
      void this.writeLyricsToIdb(lrcResult.synced);
      return lrcResult.synced;
    }

    // ── TIER 3: Lightweight YouTube TimedText Captions (`/api/lyrics/captions`) ──
    const cleanVideoId = track.videoId?.trim() ?? '';
    if (YOUTUBE_ID_RE.test(cleanVideoId)) {
      const captions = await this.fetchYoutubeCaptionsFallback(
        cleanVideoId,
        trackKey,
        sanitized.languageHint,
      );
      if (captions && captions.lines.length > 0) {
        void this.writeLyricsToIdb(captions);
        return captions;
      }
    }

    // ── TIER 4: Plain Lyrics Graceful Fallback (scrollable readable lyrics instead of empty error) ──
    if (lrcResult.plain && lrcResult.plain.lines.length > 0) {
      void this.writeLyricsToIdb(lrcResult.plain);
      return lrcResult.plain;
    }

    return null;
  }

  private async resolveFromLrcLib(
    track: Track,
    trackKey: string,
    sanitized: SanitizedLyricsQuery,
  ): Promise<{synced: ParsedLyrics | null; plain: ParsedLyrics | null}> {
    const durationSec = Math.round(track.durationSec || 0);

    let bestPlain: ParsedLyrics | null = null;

    // Step 2A: Strict `/api/get` ONLY for non-live tracks with a trusted artist
    // (skip for noisy channels like "Mega Mix" and skip for live concerts where duration differs by >6s)
    if (
      !sanitized.isLive &&
      !sanitized.artistWasNoisyChannel &&
      sanitized.cleanArtist &&
      sanitized.cleanTitle
    ) {
      const exactParams = new URLSearchParams();
      exactParams.set('track_name', sanitized.cleanTitle);
      exactParams.set('artist_name', sanitized.cleanArtist);
      if (track.album && track.releaseKind !== 'single') {
        exactParams.set('album_name', sanitizeTrackForLyrics(track.album, '').cleanTitle || track.album);
      }
      if (durationSec > 15 && durationSec < 1800) {
        exactParams.set('duration', String(durationSec));
      }

      const exact = await this.fetchLrcLibJson<LrcLibRecord>(
        `https://lrclib.net/api/get?${exactParams.toString()}`,
      );
      if (
        exact &&
        scoreLyricsCandidate(exact, sanitized, durationSec, {enforceArtistGate: true}) >= 0
      ) {
        const parsed = this.convertLrcLibRecord(exact, trackKey);
        if (parsed) {
          parsed.schemaVersion = LYRICS_SCHEMA_VERSION;
        }
        if (parsed?.synced || parsed?.instrumental) {
          return {synced: parsed, plain: null};
        }
        if (parsed && parsed.lines.length > 0) {
          bestPlain = parsed;
        }
      }
    }

    // Step 2B: Multi-Variant Fuzzy `/api/search?q=...` guarded by Strict Artist Identity Gate
    // + ±6s duration match (relaxed to ±45s for live performances)
    const variants = sanitized.fuzzyQueries;
    if (variants.length === 0) {
      return {synced: null, plain: bestPlain};
    }

    const candidateMap = new Map<number, LrcLibRecord>();
    const ingestBatch = (lists: (LrcLibRecord[] | null)[]) => {
      for (const list of lists) {
        if (!Array.isArray(list)) continue;
        for (const rec of list) {
          if (rec && typeof rec.id === 'number' && !candidateMap.has(rec.id)) {
            candidateMap.set(rec.id, rec);
          }
        }
      }
    };

    // Wave 1: Fire top 2 sanitized variants in parallel (fast <300ms)
    const wave1 = await Promise.all(
      variants
        .slice(0, 2)
        .map((q) =>
          this.fetchLrcLibJson<LrcLibRecord[]>(
            `https://lrclib.net/api/search?q=${encodeURIComponent(q)}`,
          ),
        ),
    );
    ingestBatch(wave1);

    let bestSyncedRec = this.pickTopCandidate(candidateMap.values(), sanitized, durationSec, true);

    // Wave 2: If no strong synced candidate yet, try remaining sanitized variants (transliteration / title-only)
    if (!bestSyncedRec && variants.length > 2) {
      const wave2 = await Promise.all(
        variants
          .slice(2, 6)
          .map((q) =>
            this.fetchLrcLibJson<LrcLibRecord[]>(
              `https://lrclib.net/api/search?q=${encodeURIComponent(q)}`,
            ),
          ),
      );
      ingestBatch(wave2);
      bestSyncedRec = this.pickTopCandidate(candidateMap.values(), sanitized, durationSec, true);
    }

    if (bestSyncedRec) {
      const parsed = this.convertLrcLibRecord(bestSyncedRec, trackKey);
      if (parsed && (parsed.synced || parsed.instrumental)) {
        parsed.schemaVersion = LYRICS_SCHEMA_VERSION;
        if (sanitized.isLive) {
          parsed.isLiveEstimated = true;
        }
        return {synced: parsed, plain: bestPlain};
      }
    }

    // Preserve best plain lyrics match for Tier 4 if YouTube captions also miss
    if (!bestPlain) {
      const bestPlainRec = this.pickTopCandidate(candidateMap.values(), sanitized, durationSec, false);
      if (bestPlainRec) {
        const parsedPlain = this.convertLrcLibRecord(bestPlainRec, trackKey);
        if (parsedPlain && parsedPlain.lines.length > 0) {
          parsedPlain.schemaVersion = LYRICS_SCHEMA_VERSION;
          if (sanitized.isLive) {
            parsedPlain.isLiveEstimated = true;
          }
          bestPlain = parsedPlain;
        }
      }
    }

    return {synced: null, plain: bestPlain};
  }

  private pickTopCandidate(
    records: Iterable<LrcLibRecord>,
    query: SanitizedLyricsQuery,
    durationSec: number,
    requireSynced: boolean,
  ): LrcLibRecord | null {
    let bestRec: LrcLibRecord | null = null;
    let bestScore = -Infinity;

    for (const rec of records) {
      if (requireSynced && !rec.syncedLyrics?.trim() && !rec.instrumental) continue;
      if (!requireSynced && !rec.plainLyrics?.trim()) continue;

      const score = scoreLyricsCandidate(rec, query, durationSec, {enforceArtistGate: true});
      if (score > bestScore) {
        bestScore = score;
        bestRec = rec;
      }
    }

    // Require reasonable confidence so unrelated songs don't get matched blindly
    const minThreshold = requireSynced ? 46 : 30;
    return bestScore >= minThreshold ? bestRec : null;
  }

  private convertLrcLibRecord(record: LrcLibRecord, trackKey: string): ParsedLyrics | null {
    if (record.syncedLyrics && record.syncedLyrics.trim()) {
      const parsed = parseLrc(record.syncedLyrics, trackKey, 'lrclib');
      if (parsed.lines.length > 0) return parsed;
    }

    if (record.plainLyrics && record.plainLyrics.trim()) {
      const parsed = parsePlainLyrics(record.plainLyrics, trackKey);
      if (parsed.lines.length > 0) return parsed;
    }

    if (record.instrumental) {
      return {
        trackKey,
        synced: false,
        hasWordTimings: false,
        instrumental: true,
        source: 'lrclib',
        lines: [],
        plainText: '',
        fetchedAt: Date.now(),
      };
    }

    return null;
  }

  private async fetchLrcLibJson<T>(url: string): Promise<T | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5_500);
    try {
      const res = await fetch(url, {
        headers: {Accept: 'application/json'},
        signal: controller.signal,
      });
      if (!res.ok) return null;
      return (await res.json()) as T;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private async fetchYoutubeCaptionsFallback(
    videoId: string,
    trackKey: string,
    langHint?: string,
  ): Promise<ParsedLyrics | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7_500);
    try {
      const params = new URLSearchParams({videoId});
      if (langHint) params.set('lang', langHint);
      const res = await fetch(`/api/lyrics/captions?${params.toString()}`, {
        headers: {Accept: 'application/json'},
        signal: controller.signal,
      });
      if (!res.ok) return null;
      const data = (await res.json()) as {
        format?: 'json3' | 'vtt' | 'lrc' | 'plain';
        content?: string;
        language?: string;
      };
      if (!data.content || !data.content.trim()) return null;

      let parsed: ParsedLyrics | null = null;
      if (data.format === 'json3') {
        try {
          const json3 = JSON.parse(data.content) as YoutubeJson3Payload;
          parsed = parseYoutubeJson3(json3, trackKey, 'youtube-timedtext');
        } catch {
          parsed = null;
        }
      } else if (data.format === 'lrc') {
        parsed = parseLrc(data.content, trackKey, 'youtube-timedtext');
      } else if (data.format === 'vtt') {
        parsed = parseVttOrSrt(data.content, trackKey, 'youtube-timedtext');
      } else {
        parsed = parsePlainLyrics(data.content, trackKey);
      }

      if (!parsed || parsed.lines.length === 0) return null;
      if (data.language) parsed.language = data.language;
      parsed.schemaVersion = LYRICS_SCHEMA_VERSION;
      return parsed;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private rememberInMemory(key: string, value: ParsedLyrics | null): void {
    if (this.memoryCache.size >= 40) {
      const oldest = this.memoryCache.keys().next().value;
      if (oldest !== undefined) this.memoryCache.delete(oldest);
    }
    this.memoryCache.set(key, value);
  }

  // ─── Tier 1: Lightweight Native IndexedDB Storage ───

  private openDb(): Promise<IDBDatabase | null> {
    if (!isPlatformBrowser(this.platformId) || typeof indexedDB === 'undefined') {
      return Promise.resolve(null);
    }
    if (this.dbPromise) return this.dbPromise;

    this.dbPromise = new Promise<IDBDatabase | null>((resolve) => {
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_LYRICS)) {
            db.createObjectStore(STORE_LYRICS, {keyPath: 'trackKey'});
          }
          if (!db.objectStoreNames.contains(STORE_TRANSLATIONS)) {
            db.createObjectStore(STORE_TRANSLATIONS, {keyPath: 'cacheKey'});
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });

    return this.dbPromise;
  }

  private async readLyricsFromIdb(trackKey: string): Promise<ParsedLyrics | null> {
    const db = await this.openDb();
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_LYRICS, 'readonly');
        const req = tx.objectStore(STORE_LYRICS).get(trackKey);
        req.onsuccess = () => resolve((req.result as ParsedLyrics | undefined) ?? null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  private async writeLyricsToIdb(record: ParsedLyrics): Promise<void> {
    const db = await this.openDb();
    if (!db) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_LYRICS, 'readwrite');
        tx.objectStore(STORE_LYRICS).put(record);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  private async readTranslationFromIdb(cacheKey: string): Promise<CachedTranslationRecord | null> {
    const db = await this.openDb();
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_TRANSLATIONS, 'readonly');
        const req = tx.objectStore(STORE_TRANSLATIONS).get(cacheKey);
        req.onsuccess = () => resolve((req.result as CachedTranslationRecord | undefined) ?? null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  private async writeTranslationToIdb(record: CachedTranslationRecord): Promise<void> {
    const db = await this.openDb();
    if (!db) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_TRANSLATIONS, 'readwrite');
        tx.objectStore(STORE_TRANSLATIONS).put(record);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }
}
