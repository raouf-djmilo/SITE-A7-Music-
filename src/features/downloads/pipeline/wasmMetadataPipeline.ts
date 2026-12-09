import {
  embedMp3Metadata,
  type AudioTagMetadata,
} from '../../../app/core/audio-metadata-tagger';
import {
  initMp4AtomWasmKernel,
  relocateCo64TableWithWasm,
  relocateStcoTableWithWasm,
} from './wasmAtomKernel';

const textEncoder = new TextEncoder();

function fourcc(name: string): Uint8Array {
  const b = new Uint8Array(4);
  for (let i = 0; i < 4; i++) b[i] = name.charCodeAt(i) & 0xff;
  return b;
}

function readFourcc(buf: Uint8Array, offset: number): string {
  return String.fromCharCode(buf[offset], buf[offset + 1], buf[offset + 2], buf[offset + 3]);
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.byteLength;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.byteLength;
  }
  return out;
}

function makeAtom(typeBytes: Uint8Array, payload: Uint8Array): Uint8Array {
  const size = 8 + payload.byteLength;
  const out = new Uint8Array(size);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, size, false);
  out.set(typeBytes, 4);
  out.set(payload, 8);
  return out;
}

function makeItunesDataAtom(typeIndicator: number, valueBytes: Uint8Array): Uint8Array {
  const payload = new Uint8Array(8 + valueBytes.byteLength);
  const dv = new DataView(payload.buffer);
  dv.setUint32(0, typeIndicator, false);
  dv.setUint32(4, 0, false);
  payload.set(valueBytes, 8);
  return makeAtom(fourcc('data'), payload);
}

function buildUdtaAtom(meta: AudioTagMetadata): Uint8Array {
  const items: Uint8Array[] = [];

  if (meta.title.trim()) {
    items.push(
      makeAtom(
        new Uint8Array([0xa9, 0x6e, 0x61, 0x6d]), // ©nam
        makeItunesDataAtom(1, textEncoder.encode(meta.title.trim())),
      ),
    );
  }
  if (meta.artist.trim()) {
    items.push(
      makeAtom(
        new Uint8Array([0xa9, 0x41, 0x52, 0x54]), // ©ART
        makeItunesDataAtom(1, textEncoder.encode(meta.artist.trim())),
      ),
    );
  }
  if (meta.album?.trim()) {
    items.push(
      makeAtom(
        new Uint8Array([0xa9, 0x61, 0x6c, 0x62]), // ©alb
        makeItunesDataAtom(1, textEncoder.encode(meta.album.trim())),
      ),
    );
  }
  if (meta.coverJpeg && meta.coverJpeg.byteLength > 256) {
    items.push(
      makeAtom(
        fourcc('covr'),
        makeItunesDataAtom(13, meta.coverJpeg),
      ),
    );
  }

  const hdlrPayload = new Uint8Array(25);
  hdlrPayload.set(fourcc('mdir'), 8);
  hdlrPayload.set(fourcc('appl'), 12);
  const hdlrAtom = makeAtom(fourcc('hdlr'), hdlrPayload);

  const ilstAtom = makeAtom(fourcc('ilst'), concatBytes(items));
  const metaFullPayload = concatBytes([new Uint8Array(4), hdlrAtom, ilstAtom]);
  const metaAtom = makeAtom(fourcc('meta'), metaFullPayload);
  return makeAtom(fourcc('udta'), metaAtom);
}

function readBoxHeader(
  buf: Uint8Array,
  offset: number,
  limit: number,
): {type: string; size: number; headerSize: number} | null {
  if (offset + 8 > limit) return null;
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let size = dv.getUint32(offset, false);
  const type = readFourcc(buf, offset + 4);
  let headerSize = 8;

  if (size === 1) {
    if (offset + 16 > limit) return null;
    const hi = dv.getUint32(offset + 8, false);
    const lo = dv.getUint32(offset + 12, false);
    size = hi * 4294967296 + lo;
    headerSize = 16;
  } else if (size === 0) {
    size = limit - offset;
  }

  if (size < headerSize || offset + size > limit) return null;
  return {type, size, headerSize};
}

const MOOV_CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl']);

function relocateChunkOffsetsWasmFirst(
  buf: Uint8Array,
  start: number,
  end: number,
  delta: number,
): void {
  if (delta === 0) return;
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let pos = start;

  while (pos + 8 <= end) {
    const hdr = readBoxHeader(buf, pos, end);
    if (!hdr) break;
    const boxEnd = pos + hdr.size;

    if (MOOV_CONTAINERS.has(hdr.type)) {
      relocateChunkOffsetsWasmFirst(buf, pos + hdr.headerSize, boxEnd, delta);
    } else if (hdr.type === 'stco') {
      const countOffset = pos + hdr.headerSize + 4;
      if (countOffset + 4 <= boxEnd) {
        const rawCount = dv.getUint32(countOffset, false);
        const maxFit = Math.floor((boxEnd - (countOffset + 4)) / 4);
        const count = Math.min(rawCount, maxFit);
        const entriesStart = countOffset + 4;

        // Primary path: Rust-compiled WebAssembly linear-memory BE relocation
        if (!relocateStcoTableWithWasm(buf, entriesStart, count, delta)) {
          for (let i = 0; i < count; i++) {
            const entryPos = entriesStart + i * 4;
            const oldVal = dv.getUint32(entryPos, false);
            if (oldVal > 0) {
              dv.setUint32(entryPos, oldVal + delta, false);
            }
          }
        }
      }
    } else if (hdr.type === 'co64') {
      const countOffset = pos + hdr.headerSize + 4;
      if (countOffset + 4 <= boxEnd) {
        const rawCount = dv.getUint32(countOffset, false);
        const maxFit = Math.floor((boxEnd - (countOffset + 4)) / 8);
        const count = Math.min(rawCount, maxFit);
        const entriesStart = countOffset + 4;

        if (!relocateCo64TableWithWasm(buf, entriesStart, count, delta)) {
          for (let i = 0; i < count; i++) {
            const entryPos = entriesStart + i * 8;
            const hi = dv.getUint32(entryPos, false);
            const lo = dv.getUint32(entryPos + 4, false);
            const oldVal = hi * 4294967296 + lo;
            if (oldVal > 0) {
              const nextVal = oldVal + delta;
              dv.setUint32(entryPos, Math.floor(nextVal / 4294967296), false);
              dv.setUint32(entryPos + 4, nextVal >>> 0, false);
            }
          }
        }
      }
    }

    pos = boxEnd;
  }
}

export interface TaggedAudioParts {
  parts: Uint8Array[];
  totalBytes: number;
}

/**
 * Zero-copy-friendly WASM Metadata & Cover Art injector for `.m4a` / `.mp4` / `.mp3`.
 * Returns segmented byte slices (`[prefix, newMoov, suffix]`) so the PC-folder stream writer
 * can flush directly to `FileSystemWritableFileStream` without allocating a second 4–10 MB copy!
 */
export async function tagAudioWithWasmPipeline(
  audioBytes: Uint8Array,
  ext: 'm4a' | 'mp4' | 'mp3' | 'webm',
  meta: AudioTagMetadata,
): Promise<TaggedAudioParts> {
  if (ext === 'mp3') {
    const tagged = embedMp3Metadata(audioBytes, meta);
    return {parts: [tagged], totalBytes: tagged.byteLength};
  }
  if (ext !== 'm4a' && ext !== 'mp4') {
    return {parts: [audioBytes], totalBytes: audioBytes.byteLength};
  }

  try {
    await initMp4AtomWasmKernel();
    if (audioBytes.byteLength < 16) {
      return {parts: [audioBytes], totalBytes: audioBytes.byteLength};
    }

    const firstHdr = readBoxHeader(audioBytes, 0, audioBytes.byteLength);
    if (!firstHdr || firstHdr.type !== 'ftyp') {
      return {parts: [audioBytes], totalBytes: audioBytes.byteLength};
    }

    let moovStart = -1;
    let moovEnd = -1;
    let moovHeaderSize = 8;
    let mdatAfterMoov = false;

    let pos = 0;
    while (pos + 8 <= audioBytes.byteLength) {
      const hdr = readBoxHeader(audioBytes, pos, audioBytes.byteLength);
      if (!hdr) break;
      if (hdr.type === 'moov' && moovStart === -1) {
        moovStart = pos;
        moovEnd = pos + hdr.size;
        moovHeaderSize = hdr.headerSize;
      } else if (hdr.type === 'mdat' && moovStart !== -1) {
        mdatAfterMoov = true;
      }
      pos += hdr.size;
    }

    if (moovStart === -1 || moovEnd <= moovStart) {
      return {parts: [audioBytes], totalBytes: audioBytes.byteLength};
    }

    const moovChildren: Uint8Array[] = [];
    let childPos = moovStart + moovHeaderSize;
    while (childPos + 8 <= moovEnd) {
      const childHdr = readBoxHeader(audioBytes, childPos, moovEnd);
      if (!childHdr) break;
      if (childHdr.type !== 'udta') {
        moovChildren.push(audioBytes.subarray(childPos, childPos + childHdr.size));
      }
      childPos += childHdr.size;
    }

    moovChildren.push(buildUdtaAtom(meta));
    const newMoov = makeAtom(fourcc('moov'), concatBytes(moovChildren));
    const delta = newMoov.byteLength - (moovEnd - moovStart);

    if (mdatAfterMoov && delta !== 0) {
      relocateChunkOffsetsWasmFirst(newMoov, 8, newMoov.byteLength, delta);
    }

    const prefix = audioBytes.subarray(0, moovStart);
    const suffix = audioBytes.subarray(moovEnd);
    const parts: Uint8Array[] = [];
    if (prefix.byteLength > 0) parts.push(prefix);
    parts.push(newMoov);
    if (suffix.byteLength > 0) parts.push(suffix);

    return {
      parts,
      totalBytes: prefix.byteLength + newMoov.byteLength + suffix.byteLength,
    };
  } catch {
    return {parts: [audioBytes], totalBytes: audioBytes.byteLength};
  }
}

export function flattenTaggedParts(tagged: TaggedAudioParts): Uint8Array {
  if (tagged.parts.length === 1) return tagged.parts[0];
  return concatBytes(tagged.parts);
}

/**
 * Streams tagged slices directly to `FileSystemWritableFileStream` in 512 KiB chunks
 * without duplicating the entire file in RAM and yielding cleanly between chunks so
 * 4 parallel downloads maintain smooth 60fps UI updates.
 */
export async function flushTaggedPartsToWritable(
  writable: {write(data: Blob | ArrayBuffer | ArrayBufferView | string): Promise<void>; close(): Promise<void>},
  tagged: TaggedAudioParts,
): Promise<void> {
  const CHUNK_SIZE = 512 * 1024;
  for (const part of tagged.parts) {
    if (part.byteLength <= CHUNK_SIZE) {
      await writable.write(part);
    } else {
      for (let off = 0; off < part.byteLength; off += CHUNK_SIZE) {
        const end = Math.min(off + CHUNK_SIZE, part.byteLength);
        await writable.write(part.subarray(off, end));
      }
    }
  }
  await writable.close();
}
