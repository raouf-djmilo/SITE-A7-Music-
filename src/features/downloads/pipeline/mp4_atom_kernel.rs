//! A7 Music Web — `#![no_std]` Rust WebAssembly ISO-BMFF MP4/M4A Chunk Offset Relocator.
//! Compiled to `wasm32-unknown-unknown` and embedded in `wasmAtomKernel.ts` for
//! near-native in-browser `stco` (32-bit BE) and `co64` (64-bit BE) patching
//! when embedding HD cover art + track/album metadata into `.m4a` / `.mp4` containers.

#![no_std]

#[no_mangle]
pub unsafe extern "C" fn relocate_stco_be(ptr: *mut u8, count: u32, delta: i32) {
    let mut i: u32 = 0;
    while i < count {
        let off = ptr.add((i as usize) << 2);
        let val = u32::from_be_bytes([*off, *off.add(1), *off.add(2), *off.add(3)]);
        if val != 0 {
            let next = val.wrapping_add(delta as u32).to_be_bytes();
            *off = next[0];
            *off.add(1) = next[1];
            *off.add(2) = next[2];
            *off.add(3) = next[3];
        }
        i += 1;
    }
}

#[no_mangle]
pub unsafe extern "C" fn relocate_co64_be(ptr: *mut u8, count: u32, delta: i64) {
    let mut i: u32 = 0;
    while i < count {
        let off = ptr.add((i as usize) << 3);
        let val = u64::from_be_bytes([
            *off,
            *off.add(1),
            *off.add(2),
            *off.add(3),
            *off.add(4),
            *off.add(5),
            *off.add(6),
            *off.add(7),
        ]);
        if val != 0 {
            let next = val.wrapping_add(delta as u64).to_be_bytes();
            *off = next[0];
            *off.add(1) = next[1];
            *off.add(2) = next[2];
            *off.add(3) = next[3];
            *off.add(4) = next[4];
            *off.add(5) = next[5];
            *off.add(6) = next[6];
            *off.add(7) = next[7];
        }
        i += 1;
    }
}
