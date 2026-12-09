import {isPlatformBrowser} from '@angular/common';
import {computed, inject, Injectable, PLATFORM_ID, signal} from '@angular/core';
import type {FirebaseApp} from 'firebase/app';
import type {Auth, User} from 'firebase/auth';
import type {Firestore, Unsubscribe} from 'firebase/firestore';

import {AtmosphericPalette, FavoriteArtistItem, Track, UserPlaylist} from './music-models';

export interface CloudUser {
  uid: string;
  email: string;
  displayName: string;
  photoURL: string;
}

export type SyncStatus = 'guest' | 'syncing' | 'synced' | 'error';

export interface CloudLibrarySnapshot {
  likedSongs?: Track[];
  playlists?: UserPlaylist[];
  favoriteArtists?: FavoriteArtistItem[];
}

const MAX_DURATION_MS = 86_400_000;
const FIREBASE_APP_NAME = 'a7-music-web-cloud';

function sanitizeHttpUrl(raw?: string | null): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048 || /[\r\n]/.test(trimmed)) return '';
  return /^https?:\/\//i.test(trimmed) ? trimmed : '';
}

function sanitizeVideoId(rawId?: string | null): string {
  if (typeof rawId !== 'string') return '';
  return rawId.trim().replace(/\//g, '_').slice(0, 128);
}

export function normalizeArtistKey(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '_') || 'artist';
}

function formatDurationLabel(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function parseDurationToSeconds(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    // Mobile app stores duration in milliseconds (e.g. 228000 for 3:48)
    return raw > 10_000 ? Math.round(raw / 1000) : Math.round(raw);
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.includes(':')) {
      const parts = trimmed.split(':').map((p) => Number(p));
      if (parts.length >= 2 && parts.every((n) => Number.isFinite(n) && n >= 0)) {
        return parts.reduce((acc, val) => acc * 60 + val, 0);
      }
    }
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed > 10_000 ? Math.round(parsed / 1000) : Math.round(parsed);
    }
  }
  return 0;
}

function toDurationMs(track: Track): number {
  const sec = Number.isFinite(track.durationSec) && track.durationSec > 0 ? track.durationSec : 0;
  return Math.max(0, Math.min(MAX_DURATION_MS, Math.round(sec * 1000)));
}

function hslToHex(h: number, s: number, l: number): string {
  const hf = ((h % 360) + 360) % 360;
  const sf = s / 100;
  const lf = l / 100;
  const a = sf * Math.min(lf, 1 - lf);
  const f = (n: number) => {
    const k = (n + hf / 30) % 12;
    const color = lf - a * Math.max(Math.min(k - 3, 9 - k, 1), -1);
    return Math.round(255 * color)
      .toString(16)
      .padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

function derivePalette(seed: string): AtmosphericPalette {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const hue = Math.abs(hash) % 360;
  return {
    primary: hslToHex(hue, 84, 54),
    secondary: hslToHex((hue + 38) % 360, 82, 52),
    glow: hslToHex((hue + 320) % 360, 78, 56),
    accent: hslToHex(hue, 90, 58),
  };
}

function firestoreItemToWebTrack(item: Record<string, unknown>, fallbackId?: string): Track | null {
  const rawVid = typeof item['videoId'] === 'string' ? item['videoId'] : fallbackId ?? '';
  const videoId = sanitizeVideoId(rawVid);
  if (!videoId) return null;

  const title =
    typeof item['title'] === 'string' && item['title'].trim() ? item['title'].trim() : 'Untitled';
  const artist =
    typeof item['artist'] === 'string' && item['artist'].trim() ? item['artist'].trim() : 'Artist';
  const rawThumb = typeof item['thumbnail'] === 'string' ? sanitizeHttpUrl(item['thumbnail']) : '';
  const thumbnail = rawThumb || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  const durationSec = parseDurationToSeconds(item['duration'] ?? item['durationSec']) || 210;

  return {
    id: videoId,
    videoId,
    title,
    artist,
    album: typeof item['album'] === 'string' ? item['album'] : undefined,
    thumbnail,
    durationSec,
    durationLabel: formatDurationLabel(durationSec),
    category: 'library',
    isOfficial: true,
    artworkSource: rawThumb.includes('mzstatic.com') ? 'studio' : 'fallback',
    isSquareArt: rawThumb.includes('mzstatic.com'),
    palette: derivePalette(videoId),
  };
}

function webTrackToPortableFirestoreTrack(track: Track): Record<string, unknown> {
  const videoId = sanitizeVideoId(track.videoId);
  return {
    videoId,
    title: String(track.title || 'Untitled').trim().slice(0, 300) || 'Untitled',
    artist: String(track.artist || 'Artist').trim().slice(0, 200),
    thumbnail: sanitizeHttpUrl(track.thumbnail),
    duration: toDurationMs(track),
    isOfficial: true,
  };
}

function parseTimestampMs(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string') {
    const t = Date.parse(raw);
    if (!Number.isNaN(t)) return t;
  }
  if (raw && typeof raw === 'object' && 'toMillis' in raw && typeof (raw as {toMillis?: unknown}).toMillis === 'function') {
    return (raw as {toMillis: () => number}).toMillis();
  }
  return Date.now();
}

/**
 * Shared Firebase Auth & Cloud Firestore Sync Service for A7 Music Web Player.
 *
 * Connects to the exact same `a7-music-app-dz` project & `users/{uid}` schema
 * as A7 Music for iPhone & Android — strictly lazy-loaded in the browser so
 * SSR prerendering and landing-page initial bundle sizes stay unaffected.
 */
@Injectable({providedIn: 'root'})
export class CloudAccountService {
  private readonly platformId = inject(PLATFORM_ID);

  private app: FirebaseApp | null = null;
  private auth: Auth | null = null;
  private db: Firestore | null = null;
  private initPromise: Promise<void> | null = null;
  private authUnsub: Unsubscribe | null = null;
  private snapshotUnsubs: Unsubscribe[] = [];
  private snapshotListener: ((snap: CloudLibrarySnapshot) => void) | null = null;
  private signInMergeProvider: (() => {liked: Track[]; playlists: UserPlaylist[]}) | null = null;

  readonly user = signal<CloudUser | null>(null);
  readonly isSignedIn = computed(() => this.user() !== null);
  readonly authReady = signal(false);
  readonly signingIn = signal(false);
  readonly syncStatus = signal<SyncStatus>('guest');
  readonly authError = signal<string | null>(null);
  readonly favoriteArtists = signal<FavoriteArtistItem[]>([]);

  readonly favoriteArtistKeys = computed(() => {
    const keys = new Set<string>();
    for (const a of this.favoriteArtists()) {
      keys.add(normalizeArtistKey(a.name));
      if (a.channelId) {
        keys.add(a.channelId.toLowerCase());
      }
      keys.add(a.name.toLowerCase());
    }
    return keys;
  });

  registerLibraryHandlers(
    onSnapshotUpdate: (snap: CloudLibrarySnapshot) => void,
    getLocalGuestData: () => {liked: Track[]; playlists: UserPlaylist[]},
  ): void {
    this.snapshotListener = onSnapshotUpdate;
    this.signInMergeProvider = getLocalGuestData;
  }

  /** Lazily initializes Firebase Auth + Firestore on the client browser only. */
  async ensureInitialized(): Promise<void> {
    if (!isPlatformBrowser(this.platformId)) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = this.initFirebaseBrowser().catch((err) => {
      console.warn('[A7 Cloud] Firebase init failed:', err);
      this.authReady.set(true);
      this.syncStatus.set('guest');
      this.initPromise = null;
    });
    return this.initPromise;
  }

  private async initFirebaseBrowser(): Promise<void> {
    const [appMod, authMod, fsMod] = await Promise.all([
      import('firebase/app'),
      import('firebase/auth'),
      import('firebase/firestore'),
    ]);

    const host = window.location.hostname.toLowerCase();
    const authDomain =
      host === 'music.a7guide.click' ? 'music.a7guide.click' : 'a7-music-app-dz.firebaseapp.com';

    const firebaseConfig = {
      apiKey: 'AIzaSyAEU3BZteq_OvKEWmK7GKJZAZH5zV4WTNs',
      authDomain,
      projectId: 'a7-music-app-dz',
      storageBucket: 'a7-music-app-dz.firebasestorage.app',
      messagingSenderId: '311336299532',
      appId: '1:311336299532:web:87de6d86f7bb0c755a1229',
    };

    const existing = appMod.getApps().find((a) => a.name === FIREBASE_APP_NAME);
    this.app = existing ?? appMod.initializeApp(firebaseConfig, FIREBASE_APP_NAME);
    this.auth = authMod.getAuth(this.app);
    this.db = fsMod.getFirestore(this.app);

    await authMod.setPersistence(this.auth, authMod.browserLocalPersistence).catch(() => undefined);

    // Complete pending redirect sign-in on mobile browsers if popup was blocked
    await authMod.getRedirectResult(this.auth).catch(() => null);

    this.authUnsub?.();
    this.authUnsub = authMod.onAuthStateChanged(this.auth, (fbUser) => {
      void this.handleAuthStateChanged(fbUser);
    });
  }

  private async handleAuthStateChanged(fbUser: User | null): Promise<void> {
    this.detachSnapshots();
    this.authReady.set(true);

    if (!fbUser) {
      this.user.set(null);
      this.favoriteArtists.set([]);
      this.syncStatus.set('guest');
      this.snapshotListener?.({});
      return;
    }

    const cloudUser: CloudUser = {
      uid: fbUser.uid,
      email: fbUser.email ?? '',
      displayName: fbUser.displayName ?? fbUser.email?.split('@')[0] ?? 'A7 Listener',
      photoURL: fbUser.photoURL ?? '',
    };
    this.user.set(cloudUser);
    this.syncStatus.set('syncing');
    this.authError.set(null);

    try {
      await this.upsertUserProfile(cloudUser);
      await this.mergeGuestLibraryIntoCloud(cloudUser.uid);
      await this.attachRealtimeSnapshots(cloudUser.uid);
    } catch (err) {
      console.warn('[A7 Cloud] Sync setup failed:', err);
      this.syncStatus.set('error');
    }
  }

  async signInWithGoogle(): Promise<boolean> {
    if (!isPlatformBrowser(this.platformId)) return false;
    this.authError.set(null);
    this.signingIn.set(true);

    try {
      await this.ensureInitialized();
      if (!this.auth) {
        this.authError.set('Unable to initialize authentication.');
        return false;
      }

      const authMod = await import('firebase/auth');
      const provider = new authMod.GoogleAuthProvider();
      provider.addScope('profile');
      provider.addScope('email');
      provider.setCustomParameters({prompt: 'select_account'});

      try {
        await authMod.signInWithPopup(this.auth, provider);
        return true;
      } catch (popupErr) {
        const code = (popupErr as {code?: string})?.code ?? '';
        if (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment') {
          await authMod.signInWithRedirect(this.auth, provider);
          return true;
        }
        if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
          return false;
        }
        throw popupErr;
      }
    } catch (err) {
      const code = (err as {code?: string})?.code ?? '';
      if (code === 'auth/unauthorized-domain') {
        this.authError.set('Please open music.a7guide.click to sign in with Google.');
      } else {
        this.authError.set('Sign-in could not be completed. Please try again.');
      }
      return false;
    } finally {
      this.signingIn.set(false);
    }
  }

  async signOut(): Promise<void> {
    if (!isPlatformBrowser(this.platformId)) return;
    this.authError.set(null);
    this.detachSnapshots();
    if (this.auth) {
      const authMod = await import('firebase/auth');
      await authMod.signOut(this.auth).catch(() => undefined);
    }
    this.user.set(null);
    this.favoriteArtists.set([]);
    this.syncStatus.set('guest');
  }

  async refreshCloudLibrary(): Promise<void> {
    const u = this.user();
    if (!u || !this.db) return;
    this.syncStatus.set('syncing');
    this.detachSnapshots();
    try {
      await this.attachRealtimeSnapshots(u.uid);
    } catch {
      this.syncStatus.set('error');
    }
  }

  // ─── Firestore Operations (100% compliant with firestore.rules) ───

  private async upsertUserProfile(u: CloudUser): Promise<void> {
    if (!this.db) return;
    const fsMod = await import('firebase/firestore');
    const ref = fsMod.doc(this.db, 'users', u.uid);
    const snap = await fsMod.getDoc(ref);
    const now = new Date().toISOString();

    const cleanAvatar = sanitizeHttpUrl(u.photoURL);
    const cleanName = u.displayName.trim().slice(0, 100);

    if (snap.exists()) {
      await fsMod.updateDoc(ref, {
        ...(cleanName ? {full_name: cleanName} : {}),
        ...(cleanAvatar ? {avatar_url: cleanAvatar} : {}),
        updated_at: now,
      });
    } else {
      await fsMod.setDoc(ref, {
        id: u.uid,
        email: u.email.trim().slice(0, 320),
        full_name: cleanName,
        avatar_url: cleanAvatar,
        total_listening_seconds: 0,
        created_at: now,
        updated_at: now,
      });
    }
  }

  private async mergeGuestLibraryIntoCloud(uid: string): Promise<void> {
    if (!this.db || !this.signInMergeProvider) return;
    const local = this.signInMergeProvider();
    if (!local.liked.length && !local.playlists.length) return;

    const fsMod = await import('firebase/firestore');

    // Merge guest liked songs that do not yet exist in cloud
    if (local.liked.length > 0) {
      const existingSnap = await fsMod.getDocs(
        fsMod.query(fsMod.collection(this.db, 'users', uid, 'liked_songs'), fsMod.limit(200)),
      );
      const cloudIds = new Set(existingSnap.docs.map((d) => d.id));
      const toUpload = local.liked.filter((t) => {
        const vid = sanitizeVideoId(t.videoId);
        return Boolean(vid) && !cloudIds.has(vid);
      });
      await Promise.allSettled(toUpload.slice(0, 40).map((track) => this.addLikedSong(track)));
    }

    // Merge guest-only playlists (`pl-...`) that are not already in cloud by name
    const guestPlaylists = local.playlists.filter((p) => p.id.startsWith('pl-'));
    if (guestPlaylists.length > 0) {
      const existingPlSnap = await fsMod.getDocs(
        fsMod.query(fsMod.collection(this.db, 'users', uid, 'playlists'), fsMod.limit(50)),
      );
      const cloudNames = new Set(
        existingPlSnap.docs.map((d) => String(d.data()['name'] ?? '').trim().toLowerCase()),
      );
      for (const pl of guestPlaylists.slice(0, 10)) {
        if (!cloudNames.has(pl.name.trim().toLowerCase())) {
          await this.createPlaylistWithTracks(pl.name, pl.tracks).catch(() => null);
        }
      }
    }
  }

  private async attachRealtimeSnapshots(uid: string): Promise<void> {
    if (!this.db) return;
    const fsMod = await import('firebase/firestore');

    let likedLoaded = false;
    let playlistsLoaded = false;
    let artistsLoaded = false;
    const markSyncedIfReady = () => {
      if (likedLoaded && playlistsLoaded && artistsLoaded) {
        this.syncStatus.set('synced');
      }
    };

    // 1. Live Liked Songs (`users/{uid}/liked_songs`)
    const likedQuery = fsMod.query(
      fsMod.collection(this.db, 'users', uid, 'liked_songs'),
      fsMod.orderBy('likedAt', 'desc'),
      fsMod.limit(200),
    );
    const unsubLiked = fsMod.onSnapshot(
      likedQuery,
      (snap) => {
        const tracks: Track[] = [];
        for (const d of snap.docs) {
          const parsed = firestoreItemToWebTrack(d.data() as Record<string, unknown>, d.id);
          if (parsed) tracks.push(parsed);
        }
        likedLoaded = true;
        this.snapshotListener?.({likedSongs: tracks});
        markSyncedIfReady();
      },
      () => {
        this.syncStatus.set('error');
      },
    );

    // 2. Live Playlists (`users/{uid}/playlists`)
    const playlistsQuery = fsMod.query(
      fsMod.collection(this.db, 'users', uid, 'playlists'),
      fsMod.orderBy('updatedAt', 'desc'),
      fsMod.limit(50),
    );
    const unsubPlaylists = fsMod.onSnapshot(
      playlistsQuery,
      (snap) => {
        const playlists: UserPlaylist[] = snap.docs.map((d) => {
          const data = d.data() as Record<string, unknown>;
          const rawTracks = Array.isArray(data['tracks']) ? data['tracks'] : [];
          const tracks: Track[] = [];
          for (const raw of rawTracks) {
            if (raw && typeof raw === 'object') {
              const parsed = firestoreItemToWebTrack(raw as Record<string, unknown>);
              if (parsed) tracks.push(parsed);
            }
          }
          return {
            id: d.id,
            name: typeof data['name'] === 'string' && data['name'].trim() ? data['name'].trim() : 'Playlist',
            description: typeof data['description'] === 'string' ? data['description'] : undefined,
            cover: typeof data['cover'] === 'string' ? sanitizeHttpUrl(data['cover']) : undefined,
            createdAt: parseTimestampMs(data['createdAt']),
            updatedAt: parseTimestampMs(data['updatedAt']),
            tracks,
          };
        });
        playlistsLoaded = true;
        this.snapshotListener?.({playlists});
        markSyncedIfReady();
      },
      () => {
        this.syncStatus.set('error');
      },
    );

    // 3. Live Favorite Artists (`users/{uid}/favorite_artists`)
    const artistsQuery = fsMod.query(
      fsMod.collection(this.db, 'users', uid, 'favorite_artists'),
      fsMod.limit(100),
    );
    const unsubArtists = fsMod.onSnapshot(
      artistsQuery,
      (snap) => {
        const artists: FavoriteArtistItem[] = snap.docs.map((d) => {
          const data = d.data() as Record<string, unknown>;
          return {
            id: d.id,
            name: typeof data['name'] === 'string' && data['name'].trim() ? data['name'].trim() : d.id,
            avatar: typeof data['avatar'] === 'string' ? sanitizeHttpUrl(data['avatar']) : '',
            channelId: typeof data['channelId'] === 'string' && data['channelId'].trim() ? data['channelId'].trim() : undefined,
            addedAt: typeof data['addedAt'] === 'string' ? data['addedAt'] : new Date().toISOString(),
          };
        });
        artists.sort((a, b) => b.addedAt.localeCompare(a.addedAt));
        this.favoriteArtists.set(artists);
        artistsLoaded = true;
        this.snapshotListener?.({favoriteArtists: artists});
        markSyncedIfReady();
      },
      () => {
        this.syncStatus.set('error');
      },
    );

    this.snapshotUnsubs = [unsubLiked, unsubPlaylists, unsubArtists];
  }

  private detachSnapshots(): void {
    for (const unsub of this.snapshotUnsubs) {
      try {
        unsub();
      } catch {
        // Ignore teardown errors
      }
    }
    this.snapshotUnsubs = [];
  }

  async addLikedSong(track: Track): Promise<void> {
    const uid = this.auth?.currentUser?.uid;
    const videoId = sanitizeVideoId(track.videoId);
    if (!uid || !this.db || !videoId) return;

    const fsMod = await import('firebase/firestore');
    await fsMod.setDoc(fsMod.doc(this.db, 'users', uid, 'liked_songs', videoId), {
      videoId,
      title: String(track.title || 'Untitled').trim().slice(0, 300) || 'Untitled',
      artist: String(track.artist || 'Artist').trim().slice(0, 200),
      thumbnail: sanitizeHttpUrl(track.thumbnail),
      duration: toDurationMs(track),
      likedAt: new Date().toISOString(),
    });
  }

  async removeLikedSong(videoId: string): Promise<void> {
    const uid = this.auth?.currentUser?.uid;
    const cleanId = sanitizeVideoId(videoId);
    if (!uid || !this.db || !cleanId) return;

    const fsMod = await import('firebase/firestore');
    await fsMod.deleteDoc(fsMod.doc(this.db, 'users', uid, 'liked_songs', cleanId));
  }

  async createPlaylist(name: string, initialTrack?: Track): Promise<UserPlaylist | null> {
    return this.createPlaylistWithTracks(name, initialTrack ? [initialTrack] : []);
  }

  private async createPlaylistWithTracks(name: string, tracks: Track[]): Promise<UserPlaylist | null> {
    const uid = this.auth?.currentUser?.uid;
    const trimmed = name.trim().slice(0, 100);
    if (!uid || !this.db || !trimmed) return null;

    const fsMod = await import('firebase/firestore');
    const nowIso = new Date().toISOString();
    const ref = fsMod.doc(fsMod.collection(this.db, 'users', uid, 'playlists'));
    const cleanTracks = tracks
      .filter((t) => Boolean(sanitizeVideoId(t.videoId)))
      .slice(0, 200)
      .map(webTrackToPortableFirestoreTrack);
    const cover = sanitizeHttpUrl(tracks[0]?.thumbnail);

    await fsMod.setDoc(ref, {
      name: trimmed,
      description: '',
      cover,
      tracks: cleanTracks,
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    const nowMs = Date.parse(nowIso);
    return {
      id: ref.id,
      name: trimmed,
      description: '',
      cover,
      createdAt: nowMs,
      updatedAt: nowMs,
      tracks,
    };
  }

  async deletePlaylist(playlistId: string): Promise<void> {
    const uid = this.auth?.currentUser?.uid;
    if (!uid || !this.db || !playlistId) return;

    const fsMod = await import('firebase/firestore');
    await fsMod.deleteDoc(fsMod.doc(this.db, 'users', uid, 'playlists', playlistId));
  }

  async addTrackToPlaylist(playlistId: string, track: Track): Promise<void> {
    const uid = this.auth?.currentUser?.uid;
    const videoId = sanitizeVideoId(track.videoId);
    if (!uid || !this.db || !playlistId || !videoId) return;

    const fsMod = await import('firebase/firestore');
    const ref = fsMod.doc(this.db, 'users', uid, 'playlists', playlistId);
    const snap = await fsMod.getDoc(ref);
    if (!snap.exists()) return;

    const data = snap.data() as Record<string, unknown>;
    const existing = Array.isArray(data['tracks'])
      ? (data['tracks'] as Record<string, unknown>[])
      : [];
    if (existing.some((t) => sanitizeVideoId(String(t['videoId'] ?? '')) === videoId)) return;

    const updated = [webTrackToPortableFirestoreTrack(track), ...existing].slice(0, 200);
    const cover = sanitizeHttpUrl(String(data['cover'] ?? '')) || sanitizeHttpUrl(track.thumbnail);
    await fsMod.updateDoc(ref, {
      tracks: updated,
      cover,
      updatedAt: new Date().toISOString(),
    });
  }

  async removeTrackFromPlaylist(playlistId: string, videoId: string): Promise<void> {
    const uid = this.auth?.currentUser?.uid;
    const cleanId = sanitizeVideoId(videoId);
    if (!uid || !this.db || !playlistId || !cleanId) return;

    const fsMod = await import('firebase/firestore');
    const ref = fsMod.doc(this.db, 'users', uid, 'playlists', playlistId);
    const snap = await fsMod.getDoc(ref);
    if (!snap.exists()) return;

    const data = snap.data() as Record<string, unknown>;
    const existing = Array.isArray(data['tracks'])
      ? (data['tracks'] as Record<string, unknown>[])
      : [];
    const updated = existing.filter(
      (t) => sanitizeVideoId(String(t['videoId'] ?? '')) !== cleanId,
    );
    await fsMod.updateDoc(ref, {
      tracks: updated,
      updatedAt: new Date().toISOString(),
    });
  }

  async toggleFavoriteArtist(artist: {
    name: string;
    avatar?: string;
    channelId?: string;
  }): Promise<boolean> {
    const uid = this.auth?.currentUser?.uid;
    const cleanName = artist.name.trim().slice(0, 200);
    if (!uid || !this.db || !cleanName) return false;

    const fsMod = await import('firebase/firestore');
    const key = normalizeArtistKey(cleanName);
    const ref = fsMod.doc(this.db, 'users', uid, 'favorite_artists', key);
    const snap = await fsMod.getDoc(ref);

    if (snap.exists()) {
      await fsMod.deleteDoc(ref);
      return false;
    }

    await fsMod.setDoc(ref, {
      name: cleanName,
      avatar: sanitizeHttpUrl(artist.avatar),
      channelId: String(artist.channelId ?? '').trim().slice(0, 128),
      addedAt: new Date().toISOString(),
    });
    return true;
  }
}
