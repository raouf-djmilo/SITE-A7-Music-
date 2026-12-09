/**
 * Pre-compiled WebAssembly 1.0 binary kernel matching `mp4_atom_kernel.rs` (405 bytes).
 * Exports:
 *  - `memory`: linear WebAssembly.Memory (auto-grows in 64 KiB pages)
 *  - `relocate_stco_be(ptr: i32, count: i32, delta: i32)`
 *  - `relocate_co64_be(ptr: i32, count: i32, delta: i64)`
 */
const WASM_MP4_ATOM_KERNEL_B64 =
  'AGFzbQEAAAABDQJgA39/fwBgA39/fgADAwIAAQUDAQABBzADBm1lbW9yeQIAEHJlbG9jYXRlX3N0Y29fYmUAABByZWxvY2F0ZV9jbzY0X2JlAAEKvwICdQEDfwJAA0AgAyABTw0BIAAgA0ECdGohBCAELQAAQRh0IAQtAAFBEHRyIAQtAAJBCHRyIAQtAANyIgUEQCAFIAJqIQUgBCAFQRh2OgAAIAQgBUEQdjoAASAEIAVBCHY6AAIgBCAFOgADCyADQQFqIQMMAAsLC8YBAgJ/AX4CQANAIAMgAU8NASAAIANBA3RqIQQgBDEAAEI4hiAEMQABQjCGhCAEMQACQiiGhCAEMQADQiCGhCAEMQAEQhiGhCAEMQAFQhCGhCAEMQAGQgiGhCAEMQAHhCIFQgBSBEAgBSACfCEFIAQgBUI4iDwAACAEIAVCMIg8AAEgBCAFQiiIPAACIAQgBUIgiDwAAyAEIAVCGIg8AAQgBCAFQhCIPAAFIAQgBUIIiDwABiAEIAU8AAcLIANBAWohAwwACwsL';

interface Mp4AtomWasmExports {
  memory: WebAssembly.Memory;
  relocate_stco_be: (ptr: number, count: number, delta: number) => void;
  relocate_co64_be: (ptr: number, count: number, delta: bigint) => void;
}

let cachedExports: Mp4AtomWasmExports | null = null;
let wasmInitFailed = false;
let wasmInitPromise: Promise<Mp4AtomWasmExports | null> | null = null;

function decodeBase64(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export async function initMp4AtomWasmKernel(): Promise<Mp4AtomWasmExports | null> {
  if (cachedExports) return cachedExports;
  if (wasmInitFailed || typeof WebAssembly === 'undefined') return null;
  if (wasmInitPromise) return wasmInitPromise;

  wasmInitPromise = (async () => {
    try {
      const bytes = decodeBase64(WASM_MP4_ATOM_KERNEL_B64);
      const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      const {instance} = await WebAssembly.instantiate(buf, {});
      const exp = instance.exports as unknown as Mp4AtomWasmExports;
      if (
        exp?.memory instanceof WebAssembly.Memory &&
        typeof exp.relocate_stco_be === 'function' &&
        typeof exp.relocate_co64_be === 'function'
      ) {
        cachedExports = exp;
        return exp;
      }
      wasmInitFailed = true;
      return null;
    } catch {
      wasmInitFailed = true;
      return null;
    } finally {
      wasmInitPromise = null;
    }
  })();

  return wasmInitPromise;
}

function ensureWasmMemoryBytes(memory: WebAssembly.Memory, neededBytes: number): boolean {
  const currentBytes = memory.buffer.byteLength;
  if (neededBytes <= currentBytes) return true;
  const pagesNeeded = Math.ceil((neededBytes - currentBytes) / 65536);
  // Cap linear memory growth at 32 MiB to prevent abusive allocations
  if (currentBytes + pagesNeeded * 65536 > 32 * 1024 * 1024) return false;
  try {
    memory.grow(pagesNeeded);
    return true;
  } catch {
    return false;
  }
}

export function relocateStcoTableWithWasm(
  buf: Uint8Array,
  entriesStart: number,
  count: number,
  delta: number,
): boolean {
  if (!cachedExports || count <= 0 || delta === 0) return false;
  const byteLen = count * 4;
  if (entriesStart < 0 || entriesStart + byteLen > buf.byteLength) return false;
  if (!ensureWasmMemoryBytes(cachedExports.memory, byteLen)) return false;

  const memView = new Uint8Array(cachedExports.memory.buffer, 0, byteLen);
  memView.set(buf.subarray(entriesStart, entriesStart + byteLen));
  cachedExports.relocate_stco_be(0, count, delta | 0);
  buf.set(memView, entriesStart);
  return true;
}

export function relocateCo64TableWithWasm(
  buf: Uint8Array,
  entriesStart: number,
  count: number,
  delta: number,
): boolean {
  if (!cachedExports || count <= 0 || delta === 0) return false;
  const byteLen = count * 8;
  if (entriesStart < 0 || entriesStart + byteLen > buf.byteLength) return false;
  if (!ensureWasmMemoryBytes(cachedExports.memory, byteLen)) return false;

  const memView = new Uint8Array(cachedExports.memory.buffer, 0, byteLen);
  memView.set(buf.subarray(entriesStart, entriesStart + byteLen));
  cachedExports.relocate_co64_be(0, count, BigInt(Math.trunc(delta)));
  buf.set(memView, entriesStart);
  return true;
}
