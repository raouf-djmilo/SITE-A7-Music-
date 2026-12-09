import {DOCUMENT, isPlatformBrowser} from '@angular/common';
import {computed, DestroyRef, effect, inject, Injectable, PLATFORM_ID, signal} from '@angular/core';

import {upgradeArtworkToHd} from '../../app/core/music-models';
import {
  AutoPipActionDetails,
  MediaSessionController,
} from '../../app/core/playback/media-session.controller';
import {PlayerEngine} from '../../app/core/player-engine';

export interface PiPLyricCue {
  text: string;
  translation: string | null;
  isInterlude: boolean;
}

export interface AttachedVideoMeta {
  title: string;
  artist: string;
  coverUrl?: string;
}

interface DocumentPictureInPictureApi {
  requestWindow(options?: {
    width?: number;
    height?: number;
    disallowReturnToOpener?: boolean;
  }): Promise<Window>;
  window?: Window | null;
}

interface WebKitPiPVideoElement extends HTMLVideoElement {
  webkitSupportsPresentationMode?: (mode: 'inline' | 'fullscreen' | 'picture-in-picture') => boolean;
  webkitSetPresentationMode?: (mode: 'inline' | 'fullscreen' | 'picture-in-picture') => void;
  webkitPresentationMode?: 'inline' | 'fullscreen' | 'picture-in-picture';
  webkitEnterFullscreen?: () => void;
  webkitSupportsFullscreen?: boolean;
}

interface BorrowedVideoOrigin {
  videoEl: HTMLVideoElement;
  parent: Node;
  nextSibling: ChildNode | null;
  prevClassName: string;
}

interface PipDomRefs {
  win: Window;
  coverImg: HTMLImageElement;
  titleEl: HTMLElement;
  artistEl: HTMLElement;
  lyricEl: HTMLElement;
  transEl: HTMLElement;
  playBtn: HTMLButtonElement;
  mediaSlot: HTMLElement;
  artWrap: HTMLElement;
}

/**
 * Cross-Platform Floating Picture-in-Picture Controller.
 *
 * Smart platform routing:
 * 1. Desktop Chrome / Edge: Interactive Document Picture-in-Picture window with active video
 *    (or HD cover art) + live synced lyrics + Previous / Play-Pause / Next transport controls,
 *    plus Chrome Automatic PiP via `navigator.mediaSession.setActionHandler('enterpictureinpicture')`.
 * 2. iOS Safari: Native Apple PiP via `webkitSetPresentationMode('picture-in-picture')` on a real
 *    HTML5 `<video playsinline webkit-playsinline>` element.
 * 3. Android Chrome / Edge & Desktop Safari/Firefox: Native `HTMLVideoElement.requestPictureInPicture()`.
 * 4. Mobile YouTube iframe bridge: Because mobile browsers block floating an embedded YouTube `<iframe>`
 *    outside the browser, tapping PiP in Video mode switches seamlessly to a direct IP-bound signed
 *    HTML5 `<video>` stream (`/api/downloads/stream?token=...&inline=1`) synced to current playback time.
 */
@Injectable({providedIn: 'root'})
export class PipController {
  private readonly platformId = inject(PLATFORM_ID);
  private readonly document = inject(DOCUMENT);
  private readonly destroyRef = inject(DestroyRef);
  private readonly player = inject(PlayerEngine);
  private readonly mediaSession = inject(MediaSessionController);
  private readonly isBrowser = isPlatformBrowser(this.platformId);

  readonly isPiPOpen = signal(false);
  readonly pipMode = signal<'none' | 'document' | 'video' | 'webkit-video'>('none');
  readonly documentPipSupported = signal(false);
  readonly videoPipSupported = signal(false);
  readonly webkitVideoPipSupported = signal(false);
  readonly isIOS = signal(false);
  readonly isMobile = signal(false);
  readonly isSandboxedPreview = signal(false);
  readonly autoPipRegistered = signal(false);
  readonly liveCue = signal<PiPLyricCue>({text: '', translation: null, isInterlude: false});

  readonly pipNotice = signal<string | null>(null);

  /**
   * Smart PiP button visibility in the Full-Screen Stage header:
   * - Desktop Chrome/Edge (Document PiP): available in BOTH Music and Video modes.
   * - Mobile (iOS Safari / Android Chrome) & browsers without Document PiP:
   *   shown whenever in Video mode OR when the unified direct H.264 `<video>` is already live.
   */
  readonly canShowStagePipButton = computed(() => {
    if (this.documentPipSupported()) {
      return true;
    }
    const nativeVideoCapable = this.webkitVideoPipSupported() || this.videoPipSupported();
    if (!nativeVideoCapable) return false;
    return (
      this.player.stageMode() === 'video' ||
      (this.player.stageVideoReady() &&
        Boolean(this.player.stageVideoUrl()) &&
        !this.player.stageVideoFallbackToYoutube())
    );
  });

  private pipRefs: PipDomRefs | null = null;
  private borrowedVideo: BorrowedVideoOrigin | null = null;
  private attachedVideoEl: HTMLVideoElement | null = null;
  private attachedVideoMeta: AttachedVideoMeta | null = null;
  private videoLeaveHandler: (() => void) | null = null;
  private webkitModeHandler: (() => void) | null = null;
  private noticeTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    if (this.isBrowser) {
      let inIframe = false;
      try {
        inIframe = window.self !== window.top;
      } catch {
        inIframe = true;
      }
      this.isSandboxedPreview.set(inIframe);

      const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
      const ios =
        /iphone|ipad|ipod/i.test(ua) ||
        (typeof navigator !== 'undefined' &&
          navigator.platform === 'MacIntel' &&
          navigator.maxTouchPoints > 1);
      const mobile = ios || /android|mobile|silk|tablet/i.test(ua);
      this.isIOS.set(ios);
      this.isMobile.set(mobile);

      const docPip = this.getDocumentPipApi();
      this.documentPipSupported.set(Boolean(docPip && typeof docPip.requestWindow === 'function'));

      const standardVideoPip =
        typeof HTMLVideoElement !== 'undefined' &&
        'requestPictureInPicture' in HTMLVideoElement.prototype &&
        Boolean(this.document.pictureInPictureEnabled);
      this.videoPipSupported.set(standardVideoPip);

      let webkitPip = false;
      try {
        const probeVideo = this.document.createElement('video') as WebKitPiPVideoElement;
        const supportsPresentationPip =
          typeof probeVideo.webkitSetPresentationMode === 'function' &&
          (typeof probeVideo.webkitSupportsPresentationMode !== 'function' ||
            probeVideo.webkitSupportsPresentationMode('picture-in-picture'));
        const supportsNativeIosFullscreen =
          ios && typeof probeVideo.webkitEnterFullscreen === 'function';
        webkitPip = supportsPresentationPip || supportsNativeIosFullscreen;
      } catch {
        webkitPip = false;
      }
      this.webkitVideoPipSupported.set(webkitPip);

      // Register Chrome 142+ / Edge 156+ Automatic PiP handler whenever playback is active
      effect(() => {
        const active =
          this.player.hasStartedPlayback() ||
          this.player.stageVideoReady() ||
          Boolean(this.attachedVideoEl);
        if (
          active &&
          (this.documentPipSupported() ||
            this.videoPipSupported() ||
            this.webkitVideoPipSupported())
        ) {
          this.mediaSession.setPictureInPictureHandler((details?: AutoPipActionDetails) => {
            // Handle Chrome 142+ / Edge 156+ automatic tab-switch & contentoccluded triggers
            const isAutoReason =
              !details?.reason ||
              details.reason === 'contentoccluded' ||
              details.reason === 'tabswitch' ||
              details.reason === 'mediaPlayback';
            if (isAutoReason) {
              void this.openPictureInPicture({automatic: true});
            }
          });
          this.autoPipRegistered.set(true);
        }
      });

      // Keep Document PiP window live-synced with Track, Play/Pause state & Synced Lyric Cue
      effect(() => {
        const refs = this.pipRefs;
        const open = this.isPiPOpen();
        const track = this.player.currentTrack();
        const playing = this.player.isPlaying();
        const cue = this.liveCue();

        if (!open || !refs) return;

        const title = this.attachedVideoMeta?.title || track?.title || 'A7 Music';
        const artist = this.attachedVideoMeta?.artist || track?.artist || '';
        const art =
          this.attachedVideoMeta?.coverUrl ||
          (track?.thumbnail ? upgradeArtworkToHd(track.thumbnail, 600) : '/app-icon.png');

        refs.titleEl.textContent = title;
        refs.artistEl.textContent = artist;
        if (refs.coverImg.getAttribute('src') !== art) {
          refs.coverImg.setAttribute('src', art);
        }

        const videoPlaying = this.attachedVideoEl ? !this.attachedVideoEl.paused : playing;
        refs.playBtn.textContent = videoPlaying ? '❚❚' : '▶';
        refs.playBtn.setAttribute('aria-label', videoPlaying ? 'Pause' : 'Play');

        if (cue.isInterlude) {
          refs.lyricEl.textContent = '• • •';
          refs.transEl.textContent = '';
          refs.transEl.style.display = 'none';
        } else if (cue.text) {
          refs.lyricEl.textContent = cue.text;
          if (cue.translation && cue.translation !== cue.text) {
            refs.transEl.textContent = cue.translation;
            refs.transEl.style.display = 'block';
          } else {
            refs.transEl.textContent = '';
            refs.transEl.style.display = 'none';
          }
        } else {
          refs.lyricEl.textContent = artist ? `${title} — ${artist}` : title;
          refs.transEl.textContent = '';
          refs.transEl.style.display = 'none';
        }
      });
    }

    this.destroyRef.onDestroy(() => {
      this.clearNoticeTimer();
      this.mediaSession.setPictureInPictureHandler(null);
      void this.closePictureInPicture();
    });
  }

  isSupported(): boolean {
    return (
      this.documentPipSupported() ||
      this.webkitVideoPipSupported() ||
      this.videoPipSupported()
    );
  }

  getActivePipWindow(): Window | null {
    return this.pipRefs?.win ?? null;
  }

  updateLiveLyricCue(cue: PiPLyricCue): void {
    const prev = this.liveCue();
    if (
      prev.text === cue.text &&
      prev.translation === cue.translation &&
      prev.isInterlude === cue.isInterlude
    ) {
      return;
    }
    this.liveCue.set(cue);
  }

  attachVideoElement(videoEl: HTMLVideoElement | null, meta?: AttachedVideoMeta | null): void {
    if (this.attachedVideoEl && this.attachedVideoEl !== videoEl) {
      this.restoreBorrowedVideo();
    }
    this.attachedVideoEl = videoEl;
    this.attachedVideoMeta = meta ?? null;
    this.player.setActiveHtmlVideoElement(videoEl);

    if (videoEl && this.isBrowser) {
      videoEl.playsInline = true;
      videoEl.setAttribute('playsinline', '');
      videoEl.setAttribute('webkit-playsinline', 'true');
      videoEl.removeAttribute('disablepictureinpicture');
      if ('disablePictureInPicture' in videoEl) {
        videoEl.disablePictureInPicture = false;
      }

      if (this.isSupported()) {
        this.mediaSession.setPictureInPictureHandler((details?: AutoPipActionDetails) => {
          const isAutoReason =
            !details?.reason ||
            details.reason === 'contentoccluded' ||
            details.reason === 'tabswitch' ||
            details.reason === 'mediaPlayback';
          if (isAutoReason) {
            void this.openPictureInPicture({videoEl, automatic: true});
          }
        });
        this.autoPipRegistered.set(true);
      }
    }
  }

  /**
   * Toggles Picture-in-Picture directly inside the user gesture:
   * - Desktop Chrome/Edge: opens Document PiP (live H.264 `<video>` or cover + live lyrics + controls)
   *   with native `<video>.requestPictureInPicture()` fallback.
   * - iOS Safari: invokes `webkitSetPresentationMode('picture-in-picture')` synchronously inside tap gesture.
   * - Android Chrome: invokes `video.requestPictureInPicture()` synchronously inside tap gesture.
   */
  async togglePictureInPicture(videoEl?: HTMLVideoElement | null): Promise<void> {
    if (this.isPiPOpen()) {
      await this.closePictureInPicture();
      return;
    }

    let activeVideo =
      videoEl ?? this.attachedVideoEl ?? this.player.getActiveHtmlVideoElement();

    if (!this.documentPipSupported() && !activeVideo) {
      if (this.player.stageMode() !== 'video') {
        this.flashNotice('Switch to Video mode to float Picture-in-Picture on mobile.');
        return;
      }
      if (this.player.stageVideoLoading()) {
        this.flashNotice('Preparing direct H.264 video — tap PiP again in a moment.');
        return;
      }
      // If currently playing via YouTube iframe fallback, attempt direct H.264 promotion first
      if (this.player.stageVideoFallbackToYoutube()) {
        const promoted = await this.player.promoteVideoToDirectH264ForPip();
        if (promoted) {
          activeVideo = promoted;
        } else {
          this.flashNotice(
            'This official video is using YouTube embed — OS PiP needs a direct H.264 stream.',
          );
          return;
        }
      } else {
        this.flashNotice(
          'Direct video stream unavailable for this track — try another video for floating PiP.',
        );
        return;
      }
    }

    // If a direct HTML5 video exists but is paused, start playback before requesting OS PiP
    if (activeVideo && activeVideo.paused && activeVideo.readyState >= 2) {
      try {
        await activeVideo.play();
      } catch {
        // Continue to OS PiP attempt inside user gesture
      }
    }

    const entered = await this.openPictureInPicture({videoEl: activeVideo, automatic: false});
    if (!entered && !this.documentPipSupported()) {
      if (this.isSandboxedPreview()) {
        this.flashNotice(
          'Preview frames block OS PiP — open music.a7guide.click directly in Safari or Chrome.',
        );
        return;
      }
      const videoActuallyPlaying =
        this.player.isPlaying() || Boolean(activeVideo && !activeVideo.paused);
      if (videoActuallyPlaying) {
        this.flashNotice(
          this.isIOS()
            ? 'Tap the video fullscreen button, then swipe Home to float.'
            : 'Floating Picture-in-Picture is blocked by this browser view.',
        );
      } else {
        this.flashNotice('Start video playback first, then tap PiP to float.');
      }
    }
  }

  async openPictureInPicture(opts?: {
    videoEl?: HTMLVideoElement | null;
    automatic?: boolean;
  }): Promise<boolean> {
    if (!this.isBrowser) return false;

    const targetVideo = opts?.videoEl ?? this.attachedVideoEl ?? this.player.getActiveHtmlVideoElement();

    // 1. Primary on Desktop Chrome / Edge: Interactive Document Picture-in-Picture Window
    const docPip = this.getDocumentPipApi();
    if (docPip && typeof docPip.requestWindow === 'function') {
      try {
        if (this.pipRefs && !this.pipRefs.win.closed) {
          this.pipRefs.win.focus();
          return true;
        }

        const pipWin = await docPip.requestWindow({
          width: targetVideo ? 440 : 400,
          height: targetVideo ? 360 : 260,
        });

        this.mountDocumentPipUi(pipWin, targetVideo);
        this.isPiPOpen.set(true);
        this.pipMode.set('document');
        return true;
      } catch {
        // Fall through to native HTML5 Video PiP
      }
    }

    // 2. Native iOS Safari PiP (`webkitSetPresentationMode('picture-in-picture')`)
    //    with automatic fallback to `webkitEnterFullscreen()` (which enables Apple's native swipe-home Auto-PiP)
    if (targetVideo) {
      const webkitVideo = targetVideo as WebKitPiPVideoElement;
      const canPresentationPip =
        typeof webkitVideo.webkitSetPresentationMode === 'function' &&
        (typeof webkitVideo.webkitSupportsPresentationMode !== 'function' ||
          webkitVideo.webkitSupportsPresentationMode('picture-in-picture'));

      if (canPresentationPip) {
        try {
          if (targetVideo.paused) {
            void targetVideo.play().catch(() => undefined);
          }
          // Invoke synchronously inside user tap gesture for iOS Safari reliability
          webkitVideo.webkitSetPresentationMode!('picture-in-picture');
          this.isPiPOpen.set(true);
          this.pipMode.set('webkit-video');
          this.bindWebKitPresentationListener(webkitVideo);
          return true;
        } catch {
          // Fall through to iOS native fullscreen Auto-PiP fallback
        }
      }

      if (this.isIOS() && !opts?.automatic && typeof webkitVideo.webkitEnterFullscreen === 'function') {
        try {
          if (targetVideo.paused) {
            void targetVideo.play().catch(() => undefined);
          }
          webkitVideo.webkitEnterFullscreen();
          this.flashNotice('Opened native fullscreen — swipe Home to auto-float video.');
          return true;
        } catch {
          // Fall through to standard requestPictureInPicture
        }
      }
    }

    // 3. Native Android Chrome / Edge & Desktop Safari/Firefox: Standard HTML5 Video PiP
    if (targetVideo && typeof targetVideo.requestPictureInPicture === 'function') {
      try {
        if (targetVideo.paused) {
          await targetVideo.play().catch(() => undefined);
        }
        await targetVideo.requestPictureInPicture();
        this.isPiPOpen.set(true);
        this.pipMode.set('video');

        if (this.videoLeaveHandler) {
          targetVideo.removeEventListener('leavepictureinpicture', this.videoLeaveHandler);
        }
        this.videoLeaveHandler = () => {
          this.isPiPOpen.set(false);
          this.pipMode.set('none');
        };
        targetVideo.addEventListener('leavepictureinpicture', this.videoLeaveHandler, {once: true});
        return true;
      } catch {
        return false;
      }
    }

    return false;
  }

  async closePictureInPicture(): Promise<void> {
    if (!this.isBrowser) return;

    if (this.pipRefs) {
      const win = this.pipRefs.win;
      this.restoreBorrowedVideo();
      this.pipRefs = null;
      this.isPiPOpen.set(false);
      this.pipMode.set('none');
      try {
        if (!win.closed) win.close();
      } catch {
        // Ignore close errors
      }
      return;
    }

    if (this.pipMode() === 'webkit-video' && this.attachedVideoEl) {
      const webkitVideo = this.attachedVideoEl as WebKitPiPVideoElement;
      try {
        if (typeof webkitVideo.webkitSetPresentationMode === 'function') {
          webkitVideo.webkitSetPresentationMode('inline');
        }
      } catch {
        // Ignore
      }
      this.isPiPOpen.set(false);
      this.pipMode.set('none');
      return;
    }

    if (this.document.pictureInPictureElement) {
      try {
        await this.document.exitPictureInPicture();
      } catch {
        // Ignore
      }
    }
    this.isPiPOpen.set(false);
    this.pipMode.set('none');
  }

  private bindWebKitPresentationListener(video: WebKitPiPVideoElement): void {
    if (this.webkitModeHandler) {
      video.removeEventListener('webkitpresentationmodechanged', this.webkitModeHandler);
    }
    this.webkitModeHandler = () => {
      const inPip = video.webkitPresentationMode === 'picture-in-picture';
      this.isPiPOpen.set(inPip);
      this.pipMode.set(inPip ? 'webkit-video' : 'none');
    };
    video.addEventListener('webkitpresentationmodechanged', this.webkitModeHandler);
  }

  private flashNotice(message: string): void {
    this.clearNoticeTimer();
    this.pipNotice.set(message);
    this.noticeTimer = setTimeout(() => {
      this.pipNotice.set(null);
      this.noticeTimer = null;
    }, 4500);
  }

  private clearNoticeTimer(): void {
    if (this.noticeTimer !== null) {
      clearTimeout(this.noticeTimer);
      this.noticeTimer = null;
    }
  }

  private getDocumentPipApi(): DocumentPictureInPictureApi | null {
    if (!this.isBrowser || typeof window === 'undefined') return null;
    const win = window as unknown as {documentPictureInPicture?: DocumentPictureInPictureApi};
    return win.documentPictureInPicture ?? null;
  }

  private mountDocumentPipUi(pipWin: Window, videoEl: HTMLVideoElement | null): void {
    const pipDoc = pipWin.document;
    pipDoc.title = 'A7 Music — Floating Player';

    const style = pipDoc.createElement('style');
    style.textContent = `
      * { box-sizing: border-box; margin: 0; padding: 0; }
      html, body {
        width: 100%; height: 100%; overflow: hidden;
        background: #0e0e12; color: #ffffff;
        font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Inter", system-ui, sans-serif;
        -webkit-font-smoothing: antialiased;
      }
      .shell {
        display: flex; flex-direction: column; width: 100%; height: 100%;
        background: radial-gradient(120% 90% at 10% 0%, #23232f 0%, #0d0d11 72%);
      }
      .media {
        flex: 1 1 auto; min-height: 0; position: relative;
        display: flex; align-items: center; justify-content: center;
        background: #050507; overflow: hidden;
      }
      .media video {
        width: 100%; height: 100%; object-fit: contain; background: #000;
      }
      .art-card {
        display: flex; align-items: center; gap: 14px; padding: 14px 16px; width: 100%;
      }
      .art-card img {
        width: 64px; height: 64px; border-radius: 12px; object-fit: cover; flex-shrink: 0;
        box-shadow: 0 8px 24px rgba(0,0,0,0.45); border: 1px solid rgba(255,255,255,0.14);
      }
      .meta { min-width: 0; flex: 1; }
      .title {
        font-size: 15px; font-weight: 700; letter-spacing: -0.02em;
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      }
      .artist {
        font-size: 12.5px; color: rgba(255,255,255,0.68); margin-top: 2px;
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      }
      .lyrics-strip {
        padding: 10px 16px; background: rgba(255,255,255,0.06);
        border-top: 1px solid rgba(255,255,255,0.08);
        border-bottom: 1px solid rgba(255,255,255,0.08);
        text-align: center; min-height: 54px;
        display: flex; flex-direction: column; justify-content: center; gap: 3px;
      }
      .lyric-line {
        font-size: 14.5px; font-weight: 700; line-height: 1.3; color: #ffffff;
        unicode-bidi: plaintext;
        display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
      }
      .lyric-trans {
        font-size: 12px; font-weight: 500; line-height: 1.25; color: rgba(255,255,255,0.72);
        unicode-bidi: plaintext;
        display: none;
      }
      .controls {
        display: flex; align-items: center; justify-content: center; gap: 14px;
        padding: 10px 14px; background: rgba(12,12,16,0.92);
      }
      .btn {
        border: 0; cursor: pointer; border-radius: 9999px;
        display: inline-flex; align-items: center; justify-content: center;
        color: #fff; background: rgba(255,255,255,0.12);
        width: 36px; height: 36px; font-size: 13px; font-weight: 700;
        transition: background-color 140ms ease, transform 120ms ease;
      }
      .btn:hover { background: rgba(255,255,255,0.22); }
      .btn:active { transform: scale(0.94); }
      .btn-primary {
        width: 42px; height: 42px; background: #ffffff; color: #111113; font-size: 14px;
      }
      .btn-primary:hover { background: rgba(255,255,255,0.9); }
    `;
    pipDoc.head.appendChild(style);

    const shell = pipDoc.createElement('div');
    shell.className = 'shell';

    const mediaSlot = pipDoc.createElement('div');
    mediaSlot.className = 'media';

    const artWrap = pipDoc.createElement('div');
    artWrap.className = 'art-card';

    const coverImg = pipDoc.createElement('img');
    coverImg.alt = 'Track cover';
    coverImg.referrerPolicy = 'no-referrer';

    const meta = pipDoc.createElement('div');
    meta.className = 'meta';
    const titleEl = pipDoc.createElement('div');
    titleEl.className = 'title';
    const artistEl = pipDoc.createElement('div');
    artistEl.className = 'artist';
    meta.append(titleEl, artistEl);
    artWrap.append(coverImg, meta);

    if (videoEl && videoEl.parentNode) {
      this.borrowedVideo = {
        videoEl,
        parent: videoEl.parentNode,
        nextSibling: videoEl.nextSibling,
        prevClassName: videoEl.className,
      };
      videoEl.className = '';
      mediaSlot.appendChild(videoEl);
      artWrap.style.display = 'none';
    } else {
      mediaSlot.appendChild(artWrap);
    }

    const lyricsStrip = pipDoc.createElement('div');
    lyricsStrip.className = 'lyrics-strip';
    const lyricEl = pipDoc.createElement('div');
    lyricEl.className = 'lyric-line';
    lyricEl.setAttribute('dir', 'auto');
    const transEl = pipDoc.createElement('div');
    transEl.className = 'lyric-trans';
    transEl.setAttribute('dir', 'auto');
    lyricsStrip.append(lyricEl, transEl);

    const controls = pipDoc.createElement('div');
    controls.className = 'controls';

    const prevBtn = pipDoc.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'btn';
    prevBtn.textContent = '⏮';
    prevBtn.setAttribute('aria-label', 'Previous track');
    prevBtn.addEventListener('click', () => this.player.previous());

    const playBtn = pipDoc.createElement('button');
    playBtn.type = 'button';
    playBtn.className = 'btn btn-primary';
    playBtn.textContent = this.player.isPlaying() ? '❚❚' : '▶';
    playBtn.setAttribute('aria-label', 'Play or pause');
    playBtn.addEventListener('click', () => {
      if (this.attachedVideoEl && this.attachedVideoEl.dataset['a7StageDirect'] !== '1') {
        if (this.attachedVideoEl.paused) void this.attachedVideoEl.play();
        else this.attachedVideoEl.pause();
        playBtn.textContent = this.attachedVideoEl.paused ? '▶' : '❚❚';
      } else {
        this.player.togglePlay();
      }
    });

    const nextBtn = pipDoc.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'btn';
    nextBtn.textContent = '⏭';
    nextBtn.setAttribute('aria-label', 'Next track');
    nextBtn.addEventListener('click', () => this.player.next());

    controls.append(prevBtn, playBtn, nextBtn);
    shell.append(mediaSlot, lyricsStrip, controls);
    pipDoc.body.replaceChildren(shell);

    this.pipRefs = {
      win: pipWin,
      coverImg,
      titleEl,
      artistEl,
      lyricEl,
      transEl,
      playBtn,
      mediaSlot,
      artWrap,
    };

    pipWin.addEventListener(
      'pagehide',
      () => {
        this.restoreBorrowedVideo();
        this.pipRefs = null;
        this.isPiPOpen.set(false);
        this.pipMode.set('none');
      },
      {once: true},
    );
  }

  private restoreBorrowedVideo(): void {
    const borrowed = this.borrowedVideo;
    if (!borrowed) return;
    this.borrowedVideo = null;
    try {
      borrowed.videoEl.className = borrowed.prevClassName;
      if (borrowed.nextSibling && borrowed.nextSibling.parentNode === borrowed.parent) {
        borrowed.parent.insertBefore(borrowed.videoEl, borrowed.nextSibling);
      } else {
        borrowed.parent.appendChild(borrowed.videoEl);
      }
    } catch {
      // Host modal may already have unmounted
    }
  }
}
