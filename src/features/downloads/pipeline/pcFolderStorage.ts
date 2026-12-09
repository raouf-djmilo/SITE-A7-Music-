import type {LocalDownloadEngine} from '../../../app/core/download-engine';
import type {DownloadDestination} from '../types/universalDownload.types';
import {
  flushTaggedPartsToWritable,
  type TaggedAudioParts,
} from './wasmMetadataPipeline';

export type PcFolderAvailability = 'available' | 'iframe_restricted' | 'unsupported';

export function detectPcFolderAvailability(): PcFolderAvailability {
  if (typeof window === 'undefined') return 'unsupported';
  const win = window as Window & {showDirectoryPicker?: unknown};
  if (typeof win.showDirectoryPicker !== 'function') {
    return 'unsupported';
  }
  try {
    if (window.self !== window.top) {
      return 'iframe_restricted';
    }
  } catch {
    return 'iframe_restricted';
  }
  return 'available';
}

export function isFolderRestrictionError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as {name?: string; message?: string};
  const name = e.name || '';
  const msg = (e.message || '').toLowerCase();
  return (
    name === 'SecurityError' ||
    name === 'NotAllowedError' ||
    name === 'InvalidStateError' ||
    msg.includes('sub frame') ||
    msg.includes('cross origin') ||
    msg.includes('file picker') ||
    msg.includes('not allowed')
  );
}

export interface StorageSaveResult {
  relativePath: string;
  hasOfflineBlob: boolean;
  destination: DownloadDestination;
}

/**
 * Resilient zero-failure saver for tagged audio streams (`.m4a` / `.mp3` / `.webm`).
 *
 * 1. If the user has a granted PC folder (`FileSystemDirectoryHandle`), streams directly
 *    in 512 KiB chunks into the requested subfolder (`Albums/...`, `Playlists/...`, `Music`).
 * 2. If the PC folder is unavailable, revoked, denied, or blocked by an iframe/browser
 *    restriction (`SecurityError` / `NotAllowedError`), NEVER fails the download —
 *    silently falls back to saving the file into the Web Offline Library (`IndexedDB`)
 *    so tracks always complete and play offline inside the Web Player.
 */
export async function saveTaggedAudioWithFallback(opts: {
  downloads: LocalDownloadEngine;
  subfolderSegments: string[];
  fileName: string;
  mimeType: string;
  tagged: TaggedAudioParts;
  triggerBrowserDownloadOnFallback?: boolean;
}): Promise<StorageSaveResult> {
  const {
    downloads,
    subfolderSegments,
    fileName,
    mimeType,
    tagged,
    triggerBrowserDownloadOnFallback = false,
  } = opts;

  if (downloads.hasGrantedFolder()) {
    try {
      const dest = await downloads.createSubfolderWritable(subfolderSegments, fileName);
      if (dest) {
        try {
          await flushTaggedPartsToWritable(dest.writable, tagged);
          return {
            relativePath: dest.relativePath,
            hasOfflineBlob: false,
            destination: 'pc_folder',
          };
        } catch {
          // Clean up any partial disk file and fall through to Browser Offline Library
          try {
            if (dest.writable.abort) await dest.writable.abort();
          } catch {
            // Ignore cleanup abort failure
          }
          await downloads.removeFileAtRelativePath(dest.relativePath).catch(() => undefined);
        }
      }
    } catch {
      // Silently fall back to Browser Offline Library — never fail the download
    }
  }

  const blob = new Blob(tagged.parts as BlobPart[], {type: mimeType});
  const savedInIdb = await downloads.saveOfflineBlob(fileName, blob);

  if (triggerBrowserDownloadOnFallback && !savedInIdb) {
    downloads.triggerExternalBrowserDownload(blob, fileName);
    return {
      relativePath: fileName,
      hasOfflineBlob: false,
      destination: 'browser_download',
    };
  }

  if (triggerBrowserDownloadOnFallback && detectPcFolderAvailability() !== 'iframe_restricted') {
    downloads.triggerExternalBrowserDownload(blob, fileName);
  }

  return {
    relativePath: fileName,
    hasOfflineBlob: savedInIdb,
    destination: savedInIdb ? 'web_offline_library' : 'browser_download',
  };
}

/**
 * Resilient zero-failure saver for video streams (`.mp4` / `.webm`).
 * Streams straight to disk when a PC folder is granted, and automatically falls back
 * to IndexedDB Web Offline Library + browser download if PC folder access is unavailable.
 */
export async function saveVideoStreamWithFallback(opts: {
  downloads: LocalDownloadEngine;
  subfolderSegments: string[];
  fileName: string;
  mimeType: string;
  body: ReadableStream<Uint8Array>;
  totalBytes: number;
  onProgress: (written: number, total: number) => void;
}): Promise<StorageSaveResult & {writtenBytes: number}> {
  const {downloads, subfolderSegments, fileName, mimeType, body, totalBytes, onProgress} = opts;

  if (downloads.hasGrantedFolder()) {
    const dest = await downloads.createSubfolderWritable(subfolderSegments, fileName).catch(() => null);
    if (dest) {
      let writtenBytes = 0;
      let lastUiUpdate = 0;
      const reader = body.getReader();
      try {
        while (true) {
          const {done, value} = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0) {
            await dest.writable.write(value);
            writtenBytes += value.byteLength;
            const now = Date.now();
            if (now - lastUiUpdate >= 160) {
              lastUiUpdate = now;
              onProgress(writtenBytes, totalBytes);
            }
          }
        }
        onProgress(writtenBytes, totalBytes || writtenBytes);
        await dest.writable.close();
        return {
          relativePath: dest.relativePath,
          hasOfflineBlob: false,
          destination: 'pc_folder',
          writtenBytes,
        };
      } catch (err) {
        try {
          if (dest.writable.abort) await dest.writable.abort();
          else await dest.writable.close();
        } catch {
          // Ignore
        }
        await downloads.removeFileAtRelativePath(dest.relativePath).catch(() => undefined);
        throw err;
      }
    }
  }

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let writtenBytes = 0;
  let lastEmit = 0;
  while (true) {
    const {done, value} = await reader.read();
    if (done) break;
    if (value && value.byteLength > 0) {
      chunks.push(value);
      writtenBytes += value.byteLength;
      const now = Date.now();
      if (now - lastEmit >= 160) {
        lastEmit = now;
        onProgress(writtenBytes, totalBytes);
      }
    }
  }
  onProgress(writtenBytes, totalBytes || writtenBytes);

  const blob = new Blob(chunks as BlobPart[], {type: mimeType});
  let hasOfflineBlob = false;
  if (writtenBytes <= 80 * 1024 * 1024) {
    hasOfflineBlob = await downloads.saveOfflineBlob(fileName, blob);
  }
  if (!hasOfflineBlob || detectPcFolderAvailability() !== 'iframe_restricted') {
    downloads.triggerExternalBrowserDownload(blob, fileName);
  }

  return {
    relativePath: fileName,
    hasOfflineBlob,
    destination: hasOfflineBlob ? 'web_offline_library' : 'browser_download',
    writtenBytes,
  };
}
