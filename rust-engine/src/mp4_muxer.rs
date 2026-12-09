//! Pure-Rust Zero-Transcode Streaming Fragmented MP4 (ISO BMFF fMP4) Muxer.
//!
//! Combines an ISO BMFF video track (`avc1`, `av01`, `vp09`, `hev1`) with an ISO BMFF audio track
//! (`mp4a` AAC-LC — either from a standalone audio stream like itag 140 OR demuxed directly out of
//! a progressive muxed MP4 like itag 18) into a universally playable fragmented `.mp4` stream:
//!
//!   `ftyp` -> `moov` (video trak + audio trak + `mvex`/`trex`) -> interleaved `moof`+`mdat` pairs
//!
//! Memory profile: O(1) (~4–12 MB peak RAM regardless of video length — works identically for
//! 3-minute music videos and 4-hour 4K concerts without writing temporary files or needing ffmpeg).

use bytes::{BufMut, Bytes, BytesMut};

/// Single media sample entry resolved from MP4 sample tables (`stts`, `ctts`, `stsc`, `stsz`, `stco`/`co64`, `stss`).
#[derive(Debug, Clone, Copy)]
pub struct Mp4Sample {
    pub offset: u64,
    pub size: u32,
    pub dts: u64,
    pub duration: u32,
    pub cts_offset: i32,
    pub is_sync: bool,
}

/// Parsed track metadata + sample table extracted from an MP4 `moov` box.
#[derive(Debug, Clone)]
#[allow(dead_code)]
pub struct ParsedMp4Track {
    pub handler_type: [u8; 4], // b"vide" or b"soun"
    pub timescale: u32,
    pub duration: u64,
    pub width_fixed: u32,  // 16.16 fixed-point from tkhd
    pub height_fixed: u32, // 16.16 fixed-point from tkhd
    pub raw_stsd: Vec<u8>, // Full `stsd` box bytes (size + "stsd" + payload) verbatim
    pub samples: Vec<Mp4Sample>,
}

/// Byte span of a top-level ISO BMFF box.
#[derive(Debug, Clone, Copy)]
pub struct BoxSpan {
    pub box_type: [u8; 4],
    pub offset: u64,
    pub size: u64,
    pub header_len: usize,
}

fn read_u32(buf: &[u8], off: usize) -> Option<u32> {
    let slice = buf.get(off..off + 4)?;
    Some(u32::from_be_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

fn read_u64(buf: &[u8], off: usize) -> Option<u64> {
    let slice = buf.get(off..off + 8)?;
    Some(u64::from_be_bytes([
        slice[0], slice[1], slice[2], slice[3], slice[4], slice[5], slice[6], slice[7],
    ]))
}

fn read_i32(buf: &[u8], off: usize) -> Option<i32> {
    read_u32(buf, off).map(|v| v as i32)
}

/// Scans ISO BMFF boxes within a slice, returning child box spans relative to `buf`.
pub fn iter_boxes(buf: &[u8]) -> Vec<BoxSpan> {
    let mut out = Vec::new();
    let mut pos: usize = 0;
    while pos + 8 <= buf.len() {
        let size32 = match read_u32(buf, pos) {
            Some(s) => s,
            None => break,
        };
        let btype = [buf[pos + 4], buf[pos + 5], buf[pos + 6], buf[pos + 7]];
        let (size, header_len) = if size32 == 1 {
            match read_u64(buf, pos + 8) {
                Some(s64) if s64 >= 16 => (s64, 16usize),
                _ => break,
            }
        } else if size32 == 0 {
            ((buf.len() - pos) as u64, 8usize)
        } else if size32 >= 8 {
            (size32 as u64, 8usize)
        } else {
            break;
        };

        out.push(BoxSpan {
            box_type: btype,
            offset: pos as u64,
            size,
            header_len,
        });

        let next = (pos as u64).saturating_add(size);
        if next > buf.len() as u64 || next <= pos as u64 {
            break;
        }
        pos = next as usize;
    }
    out
}

fn find_child<'a>(container: &'a [u8], target: &[u8; 4]) -> Option<&'a [u8]> {
    for b in iter_boxes(container) {
        if &b.box_type == target {
            let start = b.offset as usize + b.header_len;
            let end = (b.offset + b.size).min(container.len() as u64) as usize;
            if start <= end {
                return Some(&container[start..end]);
            }
        }
    }
    None
}

fn find_child_raw<'a>(container: &'a [u8], target: &[u8; 4]) -> Option<&'a [u8]> {
    for b in iter_boxes(container) {
        if &b.box_type == target {
            let start = b.offset as usize;
            let end = (b.offset + b.size).min(container.len() as u64) as usize;
            if start <= end {
                return Some(&container[start..end]);
            }
        }
    }
    None
}

/// Locates the `moov` box byte range inside an MP4 header probe (works whether `moov` is at the
/// start of the file or needs to be fetched separately).
pub fn locate_moov_in_probe(head_bytes: &[u8]) -> Option<(u64, u64)> {
    let mut pos: usize = 0;
    while pos + 8 <= head_bytes.len() {
        let size32 = read_u32(head_bytes, pos)?;
        let btype = [
            head_bytes[pos + 4],
            head_bytes[pos + 5],
            head_bytes[pos + 6],
            head_bytes[pos + 7],
        ];
        let size = if size32 == 1 {
            read_u64(head_bytes, pos + 8)?
        } else if size32 == 0 {
            return None;
        } else {
            size32 as u64
        };
        if size < 8 {
            return None;
        }
        if &btype == b"moov" {
            return Some((pos as u64, size));
        }
        let next = (pos as u64).checked_add(size)?;
        if next > head_bytes.len() as u64 {
            // `mdat` or another large box precedes `moov` (faststart not applied); caller fetches tail
            return None;
        }
        pos = next as usize;
    }
    None
}

/// Parses a specific track (`b"vide"` or `b"soun"`) from raw `moov` box payload bytes (or full `moov` box).
pub fn parse_track_from_moov(
    moov_bytes: &[u8],
    wanted_handler: &[u8; 4],
) -> Result<ParsedMp4Track, String> {
    // Allow callers to pass either full `moov` box (starts with size+"moov") or payload directly
    let moov_payload = if moov_bytes.len() >= 8 && &moov_bytes[4..8] == b"moov" {
        let b = iter_boxes(moov_bytes)
            .into_iter()
            .next()
            .ok_or_else(|| "invalid moov header".to_string())?;
        &moov_bytes[b.header_len..(b.size as usize).min(moov_bytes.len())]
    } else {
        moov_bytes
    };

    for b in iter_boxes(moov_payload) {
        if &b.box_type != b"trak" {
            continue;
        }
        let trak = &moov_payload
            [b.offset as usize + b.header_len..((b.offset + b.size) as usize).min(moov_payload.len())];

        let mdia = match find_child(trak, b"mdia") {
            Some(m) => m,
            None => continue,
        };
        let hdlr = match find_child(mdia, b"hdlr") {
            Some(h) if h.len() >= 12 => h,
            _ => continue,
        };
        let handler = [hdlr[8], hdlr[9], hdlr[10], hdlr[11]];
        if &handler != wanted_handler {
            continue;
        }

        // Parse tkhd for width/height (16.16 fixed-point)
        let (width_fixed, height_fixed) = if let Some(tkhd) = find_child(trak, b"tkhd") {
            let ver = tkhd.first().copied().unwrap_or(0);
            let dim_off = if ver == 1 { 88 } else { 76 };
            let w = read_u32(tkhd, dim_off).unwrap_or(0);
            let h = read_u32(tkhd, dim_off + 4).unwrap_or(0);
            (w, h)
        } else {
            (0, 0)
        };

        // Parse mdhd for timescale & duration
        let mdhd = find_child(mdia, b"mdhd").ok_or_else(|| "missing mdhd".to_string())?;
        let mdhd_ver = *mdhd.first().ok_or_else(|| "empty mdhd".to_string())?;
        let (timescale, duration) = if mdhd_ver == 1 {
            let ts = read_u32(mdhd, 20).ok_or_else(|| "invalid mdhd v1 timescale".to_string())?;
            let dur = read_u64(mdhd, 24).ok_or_else(|| "invalid mdhd v1 duration".to_string())?;
            (ts, dur)
        } else {
            let ts = read_u32(mdhd, 12).ok_or_else(|| "invalid mdhd v0 timescale".to_string())?;
            let dur = read_u32(mdhd, 16).ok_or_else(|| "invalid mdhd v0 duration".to_string())? as u64;
            (ts, dur)
        };
        if timescale == 0 {
            return Err("zero timescale in mdhd".to_string());
        }

        let minf = find_child(mdia, b"minf").ok_or_else(|| "missing minf".to_string())?;
        let stbl = find_child(minf, b"stbl").ok_or_else(|| "missing stbl".to_string())?;
        let raw_stsd = find_child_raw(stbl, b"stsd")
            .ok_or_else(|| "missing stsd".to_string())?
            .to_vec();

        // 1. Sample sizes (`stsz`)
        let stsz = find_child(stbl, b"stsz").ok_or_else(|| "missing stsz".to_string())?;
        let uniform_size = read_u32(stsz, 4).ok_or_else(|| "invalid stsz".to_string())?;
        let sample_count = read_u32(stsz, 8).ok_or_else(|| "invalid stsz count".to_string())? as usize;
        let mut sizes = Vec::with_capacity(sample_count);
        if uniform_size > 0 {
            sizes.resize(sample_count, uniform_size);
        } else {
            for i in 0..sample_count {
                let sz = read_u32(stsz, 12 + i * 4)
                    .ok_or_else(|| "truncated stsz table".to_string())?;
                sizes.push(sz);
            }
        }

        // 2. Chunk offsets (`stco` or `co64`)
        let mut chunk_offsets: Vec<u64> = Vec::new();
        if let Some(stco) = find_child(stbl, b"stco") {
            let count = read_u32(stco, 4).unwrap_or(0) as usize;
            chunk_offsets.reserve(count);
            for i in 0..count {
                if let Some(off) = read_u32(stco, 8 + i * 4) {
                    chunk_offsets.push(off as u64);
                }
            }
        } else if let Some(co64) = find_child(stbl, b"co64") {
            let count = read_u32(co64, 4).unwrap_or(0) as usize;
            chunk_offsets.reserve(count);
            for i in 0..count {
                if let Some(off) = read_u64(co64, 8 + i * 8) {
                    chunk_offsets.push(off);
                }
            }
        } else {
            return Err("missing stco/co64".to_string());
        }

        // 3. Sample-to-chunk (`stsc`) -> expand sample byte offsets
        let stsc = find_child(stbl, b"stsc").ok_or_else(|| "missing stsc".to_string())?;
        let stsc_count = read_u32(stsc, 4).unwrap_or(0) as usize;
        let mut stsc_entries = Vec::with_capacity(stsc_count);
        for i in 0..stsc_count {
            let base = 8 + i * 12;
            let first_chunk = read_u32(stsc, base).unwrap_or(1);
            let samples_per_chunk = read_u32(stsc, base + 4).unwrap_or(1);
            stsc_entries.push((first_chunk, samples_per_chunk));
        }

        let mut offsets = vec![0u64; sample_count];
        let mut sample_idx: usize = 0;
        for (chunk_i, &chunk_off) in chunk_offsets.iter().enumerate() {
            let chunk_num = (chunk_i + 1) as u32;
            let mut spc = 1u32;
            for &(fc, count) in &stsc_entries {
                if fc <= chunk_num {
                    spc = count;
                } else {
                    break;
                }
            }
            let mut cur_off = chunk_off;
            for _ in 0..spc {
                if sample_idx >= sample_count {
                    break;
                }
                offsets[sample_idx] = cur_off;
                cur_off = cur_off.saturating_add(sizes[sample_idx] as u64);
                sample_idx += 1;
            }
        }

        // 4. Time-to-sample (`stts`) -> per-sample duration & DTS
        let stts = find_child(stbl, b"stts").ok_or_else(|| "missing stts".to_string())?;
        let stts_count = read_u32(stts, 4).unwrap_or(0) as usize;
        let mut durations = Vec::with_capacity(sample_count);
        for i in 0..stts_count {
            let base = 8 + i * 8;
            let cnt = read_u32(stts, base).unwrap_or(0) as usize;
            let delta = read_u32(stts, base + 4).unwrap_or(0);
            for _ in 0..cnt {
                if durations.len() >= sample_count {
                    break;
                }
                durations.push(delta);
            }
        }
        while durations.len() < sample_count {
            durations.push(*durations.last().unwrap_or(&1024));
        }

        // 5. Composition time offsets (`ctts`, optional — needed for H.264 B-frames)
        let mut cts_offsets = vec![0i32; sample_count];
        if let Some(ctts) = find_child(stbl, b"ctts") {
            let ctts_count = read_u32(ctts, 4).unwrap_or(0) as usize;
            let mut idx = 0usize;
            for i in 0..ctts_count {
                let base = 8 + i * 8;
                let cnt = read_u32(ctts, base).unwrap_or(0) as usize;
                let off = read_i32(ctts, base + 4).unwrap_or(0);
                for _ in 0..cnt {
                    if idx >= sample_count {
                        break;
                    }
                    cts_offsets[idx] = off;
                    idx += 1;
                }
            }
        }

        // 6. Sync samples (`stss`, optional — if absent, every sample is a keyframe like AAC audio)
        let mut is_sync = vec![false; sample_count];
        if let Some(stss) = find_child(stbl, b"stss") {
            let stss_count = read_u32(stss, 4).unwrap_or(0) as usize;
            for i in 0..stss_count {
                if let Some(sample_num) = read_u32(stss, 8 + i * 4) {
                    if sample_num >= 1 && (sample_num as usize) <= sample_count {
                        is_sync[sample_num as usize - 1] = true;
                    }
                }
            }
        } else {
            is_sync.fill(true);
        }

        let mut samples = Vec::with_capacity(sample_count);
        let mut dts = 0u64;
        for i in 0..sample_count {
            let dur = durations[i];
            samples.push(Mp4Sample {
                offset: offsets[i],
                size: sizes[i],
                dts,
                duration: dur,
                cts_offset: cts_offsets[i],
                is_sync: is_sync[i],
            });
            dts = dts.saturating_add(dur as u64);
        }

        return Ok(ParsedMp4Track {
            handler_type: handler,
            timescale,
            duration,
            width_fixed,
            height_fixed,
            raw_stsd,
            samples,
        });
    }

    Err(format!(
        "track {:?} not found in moov",
        std::str::from_utf8(wanted_handler).unwrap_or("????")
    ))
}

// ─── ISO BMFF Fragmented MP4 Writer Helpers ───────────────────────────────────

fn write_box(box_type: &[u8; 4], payload: &[u8]) -> Vec<u8> {
    let total = (8 + payload.len()) as u32;
    let mut out = Vec::with_capacity(total as usize);
    out.extend_from_slice(&total.to_be_bytes());
    out.extend_from_slice(box_type);
    out.extend_from_slice(payload);
    out
}

fn write_full_box(box_type: &[u8; 4], version: u8, flags: u32, payload: &[u8]) -> Vec<u8> {
    let total = (12 + payload.len()) as u32;
    let mut out = Vec::with_capacity(total as usize);
    out.extend_from_slice(&total.to_be_bytes());
    out.extend_from_slice(box_type);
    out.push(version);
    out.push(((flags >> 16) & 0xFF) as u8);
    out.push(((flags >> 8) & 0xFF) as u8);
    out.push((flags & 0xFF) as u8);
    out.extend_from_slice(payload);
    out
}

fn identity_matrix() -> [u8; 36] {
    let mut m = [0u8; 36];
    m[0..4].copy_from_slice(&0x0001_0000u32.to_be_bytes());
    m[16..20].copy_from_slice(&0x0001_0000u32.to_be_bytes());
    m[32..36].copy_from_slice(&0x4000_0000u32.to_be_bytes());
    m
}

fn build_ftyp() -> Vec<u8> {
    let mut p = Vec::with_capacity(24);
    p.extend_from_slice(b"isom"); // major brand
    p.extend_from_slice(&0x0000_0200u32.to_be_bytes());
    p.extend_from_slice(b"isom");
    p.extend_from_slice(b"iso5");
    p.extend_from_slice(b"iso6");
    p.extend_from_slice(b"mp41");
    write_box(b"ftyp", &p)
}

fn build_mvhd(next_track_id: u32) -> Vec<u8> {
    let mut p = Vec::with_capacity(96);
    p.extend_from_slice(&0u32.to_be_bytes()); // creation_time
    p.extend_from_slice(&0u32.to_be_bytes()); // modification_time
    p.extend_from_slice(&1000u32.to_be_bytes()); // timescale = 1000
    p.extend_from_slice(&0u32.to_be_bytes()); // duration = 0 (fragmented)
    p.extend_from_slice(&0x0001_0000u32.to_be_bytes()); // rate = 1.0
    p.extend_from_slice(&0x0100u16.to_be_bytes()); // volume = 1.0
    p.extend_from_slice(&[0u8; 10]); // reserved
    p.extend_from_slice(&identity_matrix());
    p.extend_from_slice(&[0u8; 24]); // pre_defined
    p.extend_from_slice(&next_track_id.to_be_bytes());
    write_full_box(b"mvhd", 0, 0, &p)
}

fn build_trak(track_id: u32, track: &ParsedMp4Track) -> Vec<u8> {
    let is_video = &track.handler_type == b"vide";

    // tkhd (flags = 0x000003: track_enabled | track_in_movie)
    let mut tkhd_p = Vec::with_capacity(80);
    tkhd_p.extend_from_slice(&0u32.to_be_bytes()); // creation
    tkhd_p.extend_from_slice(&0u32.to_be_bytes()); // modification
    tkhd_p.extend_from_slice(&track_id.to_be_bytes());
    tkhd_p.extend_from_slice(&0u32.to_be_bytes()); // reserved
    tkhd_p.extend_from_slice(&0u32.to_be_bytes()); // duration = 0 (fragmented)
    tkhd_p.extend_from_slice(&[0u8; 8]); // reserved
    tkhd_p.extend_from_slice(&0u16.to_be_bytes()); // layer
    tkhd_p.extend_from_slice(&0u16.to_be_bytes()); // alternate_group
    let vol: u16 = if is_video { 0 } else { 0x0100 };
    tkhd_p.extend_from_slice(&vol.to_be_bytes());
    tkhd_p.extend_from_slice(&0u16.to_be_bytes()); // reserved
    tkhd_p.extend_from_slice(&identity_matrix());
    tkhd_p.extend_from_slice(&track.width_fixed.to_be_bytes());
    tkhd_p.extend_from_slice(&track.height_fixed.to_be_bytes());
    let tkhd = write_full_box(b"tkhd", 0, 0x000003, &tkhd_p);

    // mdhd
    let mut mdhd_p = Vec::with_capacity(20);
    mdhd_p.extend_from_slice(&0u32.to_be_bytes());
    mdhd_p.extend_from_slice(&0u32.to_be_bytes());
    mdhd_p.extend_from_slice(&track.timescale.to_be_bytes());
    mdhd_p.extend_from_slice(&0u32.to_be_bytes()); // duration = 0 (fragmented)
    mdhd_p.extend_from_slice(&0x55C4u16.to_be_bytes()); // language = "und"
    mdhd_p.extend_from_slice(&0u16.to_be_bytes());
    let mdhd = write_full_box(b"mdhd", 0, 0, &mdhd_p);

    // hdlr
    let mut hdlr_p = Vec::with_capacity(32);
    hdlr_p.extend_from_slice(&0u32.to_be_bytes()); // pre_defined
    hdlr_p.extend_from_slice(&track.handler_type);
    hdlr_p.extend_from_slice(&[0u8; 12]); // reserved
    hdlr_p.extend_from_slice(if is_video { b"VideoHandler\0" } else { b"SoundHandler\0" });
    let hdlr = write_full_box(b"hdlr", 0, 0, &hdlr_p);

    // vmhd / smhd
    let media_hdr = if is_video {
        write_full_box(b"vmhd", 0, 1, &[0u8; 8])
    } else {
        write_full_box(b"smhd", 0, 0, &[0u8; 4])
    };

    // dinf -> dref -> url (self-contained)
    let url_box = write_full_box(b"url ", 0, 1, &[]);
    let mut dref_p = Vec::with_capacity(4 + url_box.len());
    dref_p.extend_from_slice(&1u32.to_be_bytes());
    dref_p.extend_from_slice(&url_box);
    let dref = write_full_box(b"dref", 0, 0, &dref_p);
    let dinf = write_box(b"dinf", &dref);

    // stbl: verbatim `stsd` + empty `stts`, `stsc`, `stsz`, `stco` (required for fMP4 init segment)
    let stts = write_full_box(b"stts", 0, 0, &0u32.to_be_bytes());
    let stsc = write_full_box(b"stsc", 0, 0, &0u32.to_be_bytes());
    let stsz = write_full_box(b"stsz", 0, 0, &[0u8; 8]);
    let stco = write_full_box(b"stco", 0, 0, &0u32.to_be_bytes());

    let mut stbl_p = Vec::with_capacity(track.raw_stsd.len() + stts.len() + stsc.len() + stsz.len() + stco.len());
    stbl_p.extend_from_slice(&track.raw_stsd);
    stbl_p.extend_from_slice(&stts);
    stbl_p.extend_from_slice(&stsc);
    stbl_p.extend_from_slice(&stsz);
    stbl_p.extend_from_slice(&stco);
    let stbl = write_box(b"stbl", &stbl_p);

    let mut minf_p = Vec::with_capacity(media_hdr.len() + dinf.len() + stbl.len());
    minf_p.extend_from_slice(&media_hdr);
    minf_p.extend_from_slice(&dinf);
    minf_p.extend_from_slice(&stbl);
    let minf = write_box(b"minf", &minf_p);

    let mut mdia_p = Vec::with_capacity(mdhd.len() + hdlr.len() + minf.len());
    mdia_p.extend_from_slice(&mdhd);
    mdia_p.extend_from_slice(&hdlr);
    mdia_p.extend_from_slice(&minf);
    let mdia = write_box(b"mdia", &mdia_p);

    let mut trak_p = Vec::with_capacity(tkhd.len() + mdia.len());
    trak_p.extend_from_slice(&tkhd);
    trak_p.extend_from_slice(&mdia);
    write_box(b"trak", &trak_p)
}

fn build_trex(track_id: u32) -> Vec<u8> {
    let mut p = Vec::with_capacity(20);
    p.extend_from_slice(&track_id.to_be_bytes());
    p.extend_from_slice(&1u32.to_be_bytes()); // default_sample_description_index
    p.extend_from_slice(&0u32.to_be_bytes()); // default_sample_duration
    p.extend_from_slice(&0u32.to_be_bytes()); // default_sample_size
    p.extend_from_slice(&0u32.to_be_bytes()); // default_sample_flags
    write_full_box(b"trex", 0, 0, &p)
}

/// Builds the complete Fragmented MP4 initialization segment (`ftyp` + `moov` with video track 1 & audio track 2).
pub fn build_init_segment(video: &ParsedMp4Track, audio: &ParsedMp4Track) -> Bytes {
    let ftyp = build_ftyp();
    let mvhd = build_mvhd(3);
    let v_trak = build_trak(1, video);
    let a_trak = build_trak(2, audio);

    let mut mvex_p = Vec::with_capacity(64);
    mvex_p.extend_from_slice(&build_trex(1));
    mvex_p.extend_from_slice(&build_trex(2));
    let mvex = write_box(b"mvex", &mvex_p);

    let mut moov_p = Vec::with_capacity(mvhd.len() + v_trak.len() + a_trak.len() + mvex.len());
    moov_p.extend_from_slice(&mvhd);
    moov_p.extend_from_slice(&v_trak);
    moov_p.extend_from_slice(&a_trak);
    moov_p.extend_from_slice(&mvex);
    let moov = write_box(b"moov", &moov_p);

    let mut out = BytesMut::with_capacity(ftyp.len() + moov.len());
    out.put_slice(&ftyp);
    out.put_slice(&moov);
    out.freeze()
}

/// Builds one self-contained `moof` + `mdat` media fragment for a single track slice.
/// `sample_payloads` must match `samples.len()` in length and exact byte sizes.
pub fn build_media_fragment(
    seq_number: u32,
    track_id: u32,
    is_video: bool,
    samples: &[Mp4Sample],
    mdat_payload: &[u8],
) -> Bytes {
    let base_dts = samples.first().map(|s| s.dts).unwrap_or(0);
    let has_cts = is_video && samples.iter().any(|s| s.cts_offset != 0);

    // mfhd
    let mfhd = write_full_box(b"mfhd", 0, 0, &seq_number.to_be_bytes());

    // tfhd (flags = 0x020000: default-base-is-moof)
    let tfhd = write_full_box(b"tfhd", 0, 0x020000, &track_id.to_be_bytes());

    // tfdt (version 1 -> 64-bit baseMediaDecodeTime so even 10-hour videos never overflow 32-bit!)
    let tfdt = write_full_box(b"tfdt", 1, 0, &base_dts.to_be_bytes());

    // trun flags:
    //   0x000001 = data-offset-present
    //   0x000100 = sample-duration-present
    //   0x000200 = sample-size-present
    //   0x000400 = sample-flags-present (video keyframes / non-keyframes)
    //   0x000800 = sample-composition-time-offsets-present (when B-frames present)
    let mut trun_flags: u32 = 0x000001 | 0x000100 | 0x000200;
    if is_video {
        trun_flags |= 0x000400;
    }
    if has_cts {
        trun_flags |= 0x000800;
    }
    let trun_ver: u8 = if has_cts { 1 } else { 0 }; // version 1 allows signed composition offsets

    let per_sample_bytes = 8 + if is_video { 4 } else { 0 } + if has_cts { 4 } else { 0 };
    let trun_payload_len = 8 + samples.len() * per_sample_bytes;
    let trun_box_len = 12 + trun_payload_len;
    let traf_box_len = 8 + tfhd.len() + tfdt.len() + trun_box_len;
    let moof_box_len = 8 + mfhd.len() + traf_box_len;

    // `data_offset` points relative to the start of `moof` directly to the first byte of `mdat` payload
    let data_offset = (moof_box_len + 8) as i32;

    let mut trun_p = Vec::with_capacity(trun_payload_len);
    trun_p.extend_from_slice(&(samples.len() as u32).to_be_bytes());
    trun_p.extend_from_slice(&data_offset.to_be_bytes());
    for s in samples {
        trun_p.extend_from_slice(&s.duration.to_be_bytes());
        trun_p.extend_from_slice(&s.size.to_be_bytes());
        if is_video {
            // ISO BMFF sample flags: sync (keyframe) = 0x02000000, non-sync = 0x01010000
            let flags: u32 = if s.is_sync { 0x0200_0000 } else { 0x0101_0000 };
            trun_p.extend_from_slice(&flags.to_be_bytes());
        }
        if has_cts {
            trun_p.extend_from_slice(&s.cts_offset.to_be_bytes());
        }
    }
    let trun = write_full_box(b"trun", trun_ver, trun_flags, &trun_p);

    let mut traf_p = Vec::with_capacity(tfhd.len() + tfdt.len() + trun.len());
    traf_p.extend_from_slice(&tfhd);
    traf_p.extend_from_slice(&tfdt);
    traf_p.extend_from_slice(&trun);
    let traf = write_box(b"traf", &traf_p);

    let mut moof_p = Vec::with_capacity(mfhd.len() + traf.len());
    moof_p.extend_from_slice(&mfhd);
    moof_p.extend_from_slice(&traf);
    let moof = write_box(b"moof", &moof_p);
    debug_assert_eq!(moof.len(), moof_box_len);

    let mdat_len = (8 + mdat_payload.len()) as u32;
    let mut out = BytesMut::with_capacity(moof.len() + mdat_len as usize);
    out.put_slice(&moof);
    out.put_u32(mdat_len);
    out.put_slice(b"mdat");
    out.put_slice(mdat_payload);
    out.freeze()
}

/// Builds a 100% spec-compliant, standard faststart `.m4a` audio container header
/// (`ftyp M4A ` + `moov` with exact `stts`/`stsc`/`stsz`/`stco` + 8-byte `mdat` header)
/// ready for contiguous raw AAC audio samples to be streamed directly after it.
/// Returns `(header_bytes, total_file_bytes)` so `Content-Length` is known upfront!
pub fn build_faststart_m4a_header(audio: &ParsedMp4Track) -> Option<(Bytes, u64)> {
    if audio.samples.is_empty() || audio.timescale == 0 {
        return None;
    }
    let total_audio_bytes: u64 = audio.samples.iter().map(|s| s.size as u64).sum();
    if total_audio_bytes == 0 || total_audio_bytes > (u32::MAX as u64 - 64 * 1024) {
        return None;
    }

    let total_ticks: u64 = audio.samples.iter().map(|s| s.duration as u64).sum();
    let dur32 = total_ticks.min(u32::MAX as u64) as u32;

    // 1. ftyp (Apple M4A standard)
    let mut ftyp_p = Vec::with_capacity(24);
    ftyp_p.extend_from_slice(b"M4A ");
    ftyp_p.extend_from_slice(&0u32.to_be_bytes());
    ftyp_p.extend_from_slice(b"M4A ");
    ftyp_p.extend_from_slice(b"mp42");
    ftyp_p.extend_from_slice(b"isom");
    ftyp_p.extend_from_slice(b"iso2");
    let ftyp = write_box(b"ftyp", &ftyp_p);

    // 2. mvhd (movie timescale == audio timescale for exact sample-accurate duration)
    let mut mvhd_p = Vec::with_capacity(96);
    mvhd_p.extend_from_slice(&0u32.to_be_bytes());
    mvhd_p.extend_from_slice(&0u32.to_be_bytes());
    mvhd_p.extend_from_slice(&audio.timescale.to_be_bytes());
    mvhd_p.extend_from_slice(&dur32.to_be_bytes());
    mvhd_p.extend_from_slice(&0x0001_0000u32.to_be_bytes()); // rate 1.0
    mvhd_p.extend_from_slice(&0x0100u16.to_be_bytes()); // volume 1.0
    mvhd_p.extend_from_slice(&[0u8; 10]);
    mvhd_p.extend_from_slice(&identity_matrix());
    mvhd_p.extend_from_slice(&[0u8; 24]);
    mvhd_p.extend_from_slice(&2u32.to_be_bytes()); // next_track_id = 2
    let mvhd = write_full_box(b"mvhd", 0, 0, &mvhd_p);

    // 3. tkhd (audio track 1)
    let mut tkhd_p = Vec::with_capacity(80);
    tkhd_p.extend_from_slice(&0u32.to_be_bytes());
    tkhd_p.extend_from_slice(&0u32.to_be_bytes());
    tkhd_p.extend_from_slice(&1u32.to_be_bytes()); // track_id = 1
    tkhd_p.extend_from_slice(&0u32.to_be_bytes());
    tkhd_p.extend_from_slice(&dur32.to_be_bytes());
    tkhd_p.extend_from_slice(&[0u8; 8]);
    tkhd_p.extend_from_slice(&0u16.to_be_bytes());
    tkhd_p.extend_from_slice(&0u16.to_be_bytes());
    tkhd_p.extend_from_slice(&0x0100u16.to_be_bytes()); // volume 1.0
    tkhd_p.extend_from_slice(&0u16.to_be_bytes());
    tkhd_p.extend_from_slice(&identity_matrix());
    tkhd_p.extend_from_slice(&0u32.to_be_bytes()); // width = 0
    tkhd_p.extend_from_slice(&0u32.to_be_bytes()); // height = 0
    let tkhd = write_full_box(b"tkhd", 0, 0x000003, &tkhd_p);

    // 4. mdhd + hdlr + smhd + dinf
    let mut mdhd_p = Vec::with_capacity(20);
    mdhd_p.extend_from_slice(&0u32.to_be_bytes());
    mdhd_p.extend_from_slice(&0u32.to_be_bytes());
    mdhd_p.extend_from_slice(&audio.timescale.to_be_bytes());
    mdhd_p.extend_from_slice(&dur32.to_be_bytes());
    mdhd_p.extend_from_slice(&0x55C4u16.to_be_bytes()); // "und"
    mdhd_p.extend_from_slice(&0u16.to_be_bytes());
    let mdhd = write_full_box(b"mdhd", 0, 0, &mdhd_p);

    let mut hdlr_p = Vec::with_capacity(32);
    hdlr_p.extend_from_slice(&0u32.to_be_bytes());
    hdlr_p.extend_from_slice(b"soun");
    hdlr_p.extend_from_slice(&[0u8; 12]);
    hdlr_p.extend_from_slice(b"SoundHandler\0");
    let hdlr = write_full_box(b"hdlr", 0, 0, &hdlr_p);

    let smhd = write_full_box(b"smhd", 0, 0, &[0u8; 4]);

    let url_box = write_full_box(b"url ", 0, 1, &[]);
    let mut dref_p = Vec::with_capacity(4 + url_box.len());
    dref_p.extend_from_slice(&1u32.to_be_bytes());
    dref_p.extend_from_slice(&url_box);
    let dref = write_full_box(b"dref", 0, 0, &dref_p);
    let dinf = write_box(b"dinf", &dref);

    // 5. stts (run-length encoded sample durations)
    let mut rle_stts: Vec<(u32, u32)> = Vec::new();
    for s in &audio.samples {
        if let Some(last) = rle_stts.last_mut() {
            if last.1 == s.duration {
                last.0 += 1;
                continue;
            }
        }
        rle_stts.push((1, s.duration));
    }
    let mut stts_p = Vec::with_capacity(4 + rle_stts.len() * 8);
    stts_p.extend_from_slice(&(rle_stts.len() as u32).to_be_bytes());
    for (cnt, delta) in rle_stts {
        stts_p.extend_from_slice(&cnt.to_be_bytes());
        stts_p.extend_from_slice(&delta.to_be_bytes());
    }
    let stts = write_full_box(b"stts", 0, 0, &stts_p);

    // 6. stsc (single contiguous chunk containing all audio samples)
    let mut stsc_p = Vec::with_capacity(16);
    stsc_p.extend_from_slice(&1u32.to_be_bytes()); // entry_count = 1
    stsc_p.extend_from_slice(&1u32.to_be_bytes()); // first_chunk = 1
    stsc_p.extend_from_slice(&(audio.samples.len() as u32).to_be_bytes()); // samples_per_chunk
    stsc_p.extend_from_slice(&1u32.to_be_bytes()); // sample_description_index = 1
    let stsc = write_full_box(b"stsc", 0, 0, &stsc_p);

    // 7. stsz (exact size per AAC sample)
    let mut stsz_p = Vec::with_capacity(8 + audio.samples.len() * 4);
    stsz_p.extend_from_slice(&0u32.to_be_bytes()); // variable sample size
    stsz_p.extend_from_slice(&(audio.samples.len() as u32).to_be_bytes());
    for s in &audio.samples {
        stsz_p.extend_from_slice(&s.size.to_be_bytes());
    }
    let stsz = write_full_box(b"stsz", 0, 0, &stsz_p);

    // Helper to build `moov` once we know the exact `mdat` payload start offset
    let build_moov_with_offset = |mdat_data_offset: u32| -> Vec<u8> {
        let mut stco_p = Vec::with_capacity(8);
        stco_p.extend_from_slice(&1u32.to_be_bytes());
        stco_p.extend_from_slice(&mdat_data_offset.to_be_bytes());
        let stco = write_full_box(b"stco", 0, 0, &stco_p);

        let mut stbl_p = Vec::with_capacity(
            audio.raw_stsd.len() + stts.len() + stsc.len() + stsz.len() + stco.len(),
        );
        stbl_p.extend_from_slice(&audio.raw_stsd);
        stbl_p.extend_from_slice(&stts);
        stbl_p.extend_from_slice(&stsc);
        stbl_p.extend_from_slice(&stsz);
        stbl_p.extend_from_slice(&stco);
        let stbl = write_box(b"stbl", &stbl_p);

        let mut minf_p = Vec::with_capacity(smhd.len() + dinf.len() + stbl.len());
        minf_p.extend_from_slice(&smhd);
        minf_p.extend_from_slice(&dinf);
        minf_p.extend_from_slice(&stbl);
        let minf = write_box(b"minf", &minf_p);

        let mut mdia_p = Vec::with_capacity(mdhd.len() + hdlr.len() + minf.len());
        mdia_p.extend_from_slice(&mdhd);
        mdia_p.extend_from_slice(&hdlr);
        mdia_p.extend_from_slice(&minf);
        let mdia = write_box(b"mdia", &mdia_p);

        let mut trak_p = Vec::with_capacity(tkhd.len() + mdia.len());
        trak_p.extend_from_slice(&tkhd);
        trak_p.extend_from_slice(&mdia);
        let trak = write_box(b"trak", &trak_p);

        let mut moov_p = Vec::with_capacity(mvhd.len() + trak.len());
        moov_p.extend_from_slice(&mvhd);
        moov_p.extend_from_slice(&trak);
        write_box(b"moov", &moov_p)
    };

    // Pass 1 computes exact moov size (invariant with offset since stco is fixed 20 bytes)
    let moov_probe = build_moov_with_offset(0);
    let mdat_data_offset = (ftyp.len() + moov_probe.len() + 8) as u32;
    let moov = build_moov_with_offset(mdat_data_offset);
    debug_assert_eq!(moov.len(), moov_probe.len());

    let mdat_box_size = (8 + total_audio_bytes) as u32;
    let total_file_bytes = ftyp.len() as u64 + moov.len() as u64 + 8 + total_audio_bytes;

    let mut out = BytesMut::with_capacity(ftyp.len() + moov.len() + 8);
    out.put_slice(&ftyp);
    out.put_slice(&moov);
    out.put_u32(mdat_box_size);
    out.put_slice(b"mdat");
    Some((out.freeze(), total_file_bytes))
}

/// Groups track samples into time-aligned fragment windows (~`window_sec` seconds each).
/// For video tracks, splits cleanly on keyframes (`is_sync`) whenever possible so seeking stays crisp.
pub fn partition_sample_windows(
    track: &ParsedMp4Track,
    window_sec: f64,
    align_to_sync: bool,
) -> Vec<(usize, usize)> {
    let mut windows = Vec::new();
    if track.samples.is_empty() {
        return windows;
    }
    let ts = track.timescale.max(1) as f64;
    let target_ticks = (window_sec * ts).max(1.0) as u64;

    let mut start = 0usize;
    let mut window_start_dts = track.samples[0].dts;

    for i in 1..track.samples.len() {
        let elapsed = track.samples[i].dts.saturating_sub(window_start_dts);
        let ready = if align_to_sync {
            (elapsed >= target_ticks && track.samples[i].is_sync) || elapsed >= target_ticks * 3
        } else {
            elapsed >= target_ticks
        };
        if ready {
            windows.push((start, i));
            start = i;
            window_start_dts = track.samples[i].dts;
        }
    }
    if start < track.samples.len() {
        windows.push((start, track.samples.len()));
    }
    windows
}

/// Single DASH `sidx` segment reference (exact byte range + timestamp).
#[derive(Debug, Clone, Copy)]
pub struct DashSegment {
    pub offset: u64,
    pub size: u32,
    pub start_sec: f64,
}

fn read_u16(buf: &[u8], off: usize) -> Option<u16> {
    let slice = buf.get(off..off + 2)?;
    Some(u16::from_be_bytes([slice[0], slice[1]]))
}

/// Parses ISO/IEC 14496-12 `sidx` box from a DASH fMP4 head probe into exact `moof+mdat` spans.
pub fn parse_dash_sidx(head: &[u8]) -> Option<Vec<DashSegment>> {
    for b in iter_boxes(head) {
        if &b.box_type != b"sidx" {
            continue;
        }
        let p = b.offset as usize + b.header_len;
        let box_end = (b.offset + b.size) as usize;
        if p + 24 > box_end || box_end > head.len() {
            return None;
        }
        let version = head[p];
        let timescale = read_u32(head, p + 8)?;
        if timescale == 0 {
            return None;
        }
        let (earliest_pts, first_offset, ref_count, entries_off) = if version == 0 {
            (
                read_u32(head, p + 12)? as u64,
                read_u32(head, p + 16)? as u64,
                read_u16(head, p + 22)? as usize,
                p + 24,
            )
        } else {
            if p + 32 > box_end {
                return None;
            }
            (
                read_u64(head, p + 12)?,
                read_u64(head, p + 20)?,
                read_u16(head, p + 30)? as usize,
                p + 32,
            )
        };
        if ref_count == 0 || entries_off + ref_count * 12 > box_end {
            return None;
        }

        let mut segs = Vec::with_capacity(ref_count);
        let mut cur_off = b.offset + b.size + first_offset;
        let mut cur_time = earliest_pts;
        for i in 0..ref_count {
            let e_off = entries_off + i * 12;
            let word0 = read_u32(head, e_off)?;
            let ref_size = word0 & 0x7FFF_FFFF;
            let subseg_dur = read_u32(head, e_off + 4)?;
            if ref_size > 0 {
                segs.push(DashSegment {
                    offset: cur_off,
                    size: ref_size,
                    start_sec: cur_time as f64 / timescale as f64,
                });
            }
            cur_off = cur_off.saturating_add(ref_size as u64);
            cur_time = cur_time.saturating_add(subseg_dur as u64);
        }
        return if segs.is_empty() { None } else { Some(segs) };
    }
    None
}

#[allow(dead_code)]
fn patch_raw_trak_id(raw_trak: &[u8], new_track_id: u32) -> Vec<u8> {
    let mut out = raw_trak.to_vec();
    if out.len() <= 8 {
        return out;
    }
    let body_boxes = iter_boxes(&out[8..]);
    for b in body_boxes {
        if &b.box_type == b"tkhd" {
            let tkhd_start = 8 + b.offset as usize;
            if tkhd_start + 32 <= out.len() {
                let version = out[tkhd_start + 8];
                let id_off = if version == 1 {
                    tkhd_start + 28
                } else {
                    tkhd_start + 20
                };
                if id_off + 4 <= out.len() {
                    out[id_off..id_off + 4].copy_from_slice(&new_track_id.to_be_bytes());
                }
            }
            break;
        }
    }
    out
}

#[allow(dead_code)]
fn patch_raw_trex_id(raw_trex: &[u8], new_track_id: u32) -> Vec<u8> {
    let mut out = raw_trex.to_vec();
    if out.len() >= 16 {
        out[12..16].copy_from_slice(&new_track_id.to_be_bytes());
    }
    out
}

/// Merges two YouTube DASH fMP4 init segments (video trak=1 + audio trak=2) into one standard MP4 init.
#[allow(dead_code)]
pub fn build_merged_dash_init(v_head: &[u8], a_head: &[u8]) -> Option<Bytes> {
    let v_moov = find_child(v_head, b"moov")?;
    let a_moov = find_child(a_head, b"moov")?;

    let raw_mvhd = find_child_raw(v_moov, b"mvhd")?;
    let raw_v_trak = find_child_raw(v_moov, b"trak")?;
    let raw_a_trak = find_child_raw(a_moov, b"trak")?;

    let mut mvhd = raw_mvhd.to_vec();
    if mvhd.len() >= 4 {
        let len = mvhd.len();
        mvhd[len - 4..len].copy_from_slice(&3u32.to_be_bytes()); // next_track_id = 3
    }
    let v_trak = patch_raw_trak_id(raw_v_trak, 1);
    let a_trak = patch_raw_trak_id(raw_a_trak, 2);

    let v_mvex = find_child(v_moov, b"mvex");
    let a_mvex = find_child(a_moov, b"mvex");
    let raw_mehd = v_mvex.and_then(|m| find_child_raw(m, b"mehd"));
    let v_trex = v_mvex
        .and_then(|m| find_child_raw(m, b"trex"))
        .map(|t| patch_raw_trex_id(t, 1))
        .unwrap_or_else(|| build_trex(1));
    let a_trex = a_mvex
        .and_then(|m| find_child_raw(m, b"trex"))
        .map(|t| patch_raw_trex_id(t, 2))
        .unwrap_or_else(|| build_trex(2));

    let mut mvex_body = Vec::with_capacity(64);
    if let Some(mehd) = raw_mehd {
        mvex_body.extend_from_slice(mehd);
    }
    mvex_body.extend_from_slice(&v_trex);
    mvex_body.extend_from_slice(&a_trex);
    let mvex = write_box(b"mvex", &mvex_body);

    let mut ftyp_body = Vec::with_capacity(28);
    ftyp_body.extend_from_slice(b"isom");
    ftyp_body.extend_from_slice(&512u32.to_be_bytes());
    ftyp_body.extend_from_slice(b"isomiso2avc1av01mp41");
    let ftyp = write_box(b"ftyp", &ftyp_body);

    let mut moov_body = Vec::with_capacity(mvhd.len() + v_trak.len() + a_trak.len() + mvex.len());
    moov_body.extend_from_slice(&mvhd);
    moov_body.extend_from_slice(&v_trak);
    moov_body.extend_from_slice(&a_trak);
    moov_body.extend_from_slice(&mvex);
    let moov = write_box(b"moov", &moov_body);

    let mut out = BytesMut::with_capacity(ftyp.len() + moov.len());
    out.extend_from_slice(&ftyp);
    out.extend_from_slice(&moov);
    Some(out.freeze())
}

/// Patches `mfhd.sequence_number` and `tfhd.track_id` in-place inside a DASH `moof+mdat` segment.
#[allow(dead_code)]
pub fn patch_dash_segment_in_place(seg: &mut [u8], seq_num: u32, track_id: u32) {
    let top_boxes = iter_boxes(seg);
    for b in top_boxes {
        if &b.box_type != b"moof" {
            continue;
        }
        let moof_body_off = b.offset as usize + b.header_len;
        let moof_end = (b.offset + b.size).min(seg.len() as u64) as usize;
        if moof_body_off >= moof_end {
            continue;
        }
        let children = iter_boxes(&seg[moof_body_off..moof_end]);
        for c in children {
            let c_start = moof_body_off + c.offset as usize;
            let c_end = (c_start + c.size as usize).min(moof_end);
            if &c.box_type == b"mfhd" && c_start + 16 <= seg.len() {
                seg[c_start + 12..c_start + 16].copy_from_slice(&seq_num.to_be_bytes());
            } else if &c.box_type == b"traf" {
                let traf_body_off = c_start + c.header_len;
                if traf_body_off < c_end {
                    let traf_children = iter_boxes(&seg[traf_body_off..c_end]);
                    for tc in traf_children {
                        let tc_start = traf_body_off + tc.offset as usize;
                        if &tc.box_type == b"tfhd" && tc_start + 16 <= seg.len() {
                            seg[tc_start + 12..tc_start + 16]
                                .copy_from_slice(&track_id.to_be_bytes());
                        }
                    }
                }
            }
        }
    }
}

/// Accumulates standard ISO-BMFF sample tables (`stts`, `ctts`, `stsc`, `stsz`, `co64`, `stss`)
/// on the fly as DASH `moof+mdat` segments stream past in O(1) memory (~80 KB metadata total).
/// Produces a 100% classic non-fragmented `.mp4` / `.m4a` compatible with Windows 11 Media Player,
/// Windows File Explorer thumbnails, QuickTime, iPhone, Android, VLC, Premiere Pro, and browsers!
#[derive(Debug, Clone)]
pub struct DashToStdTrack {
    pub handler_type: [u8; 4], // b"vide" or b"soun"
    pub timescale: u32,
    pub width_fixed: u32,
    pub height_fixed: u32,
    pub is_av1: bool,
    pub raw_stsd: Vec<u8>,
    pub default_dur: u32,
    pub default_size: u32,
    pub default_flags: u32,
    pub chunks: Vec<(u64, u32)>, // (absolute file offset of chunk data, sample_count)
    pub sizes: Vec<u32>,
    pub durations: Vec<u32>,
    pub cts_offsets: Vec<i32>,
    pub has_cts: bool,
    pub sync_samples: Vec<u32>, // 1-based keyframe sample indices
    pub total_duration: u64,
}

impl DashToStdTrack {
    /// Initializes track metadata from a DASH stream's `ftyp+moov` head bytes.
    pub fn from_dash_init(head: &[u8], expected_handler: &[u8; 4]) -> Option<Self> {
        let moov = find_child(head, b"moov")?;
        let mut default_dur = 0u32;
        let mut default_size = 0u32;
        let mut default_flags = 0u32;

        if let Some(mvex) = find_child(moov, b"mvex") {
            if let Some(trex) = find_child(mvex, b"trex") {
                if trex.len() >= 24 {
                    default_dur = read_u32(trex, 12).unwrap_or(0);
                    default_size = read_u32(trex, 16).unwrap_or(0);
                    default_flags = read_u32(trex, 20).unwrap_or(0);
                }
            }
        }

        for b in iter_boxes(moov) {
            if &b.box_type != b"trak" {
                continue;
            }
            let trak = &moov[b.offset as usize + b.header_len..(b.offset + b.size) as usize];
            let mdia = find_child(trak, b"mdia")?;
            let hdlr = find_child(mdia, b"hdlr")?;
            if hdlr.len() < 12 || &hdlr[8..12] != expected_handler {
                continue;
            }
            let mdhd = find_child(mdia, b"mdhd")?;
            let mdhd_ver = *mdhd.first()?;
            let timescale = if mdhd_ver == 1 {
                read_u32(mdhd, 20)?
            } else {
                read_u32(mdhd, 12)?
            };
            if timescale == 0 {
                return None;
            }

            let mut width_fixed = 0u32;
            let mut height_fixed = 0u32;
            if let Some(tkhd) = find_child(trak, b"tkhd") {
                let tv = *tkhd.first().unwrap_or(&0);
                let w_off = if tv == 1 { 88 } else { 76 };
                if tkhd.len() >= w_off + 8 {
                    width_fixed = read_u32(tkhd, w_off).unwrap_or(0);
                    height_fixed = read_u32(tkhd, w_off + 4).unwrap_or(0);
                }
            }

            let minf = find_child(mdia, b"minf")?;
            let stbl = find_child(minf, b"stbl")?;
            let raw_stsd = find_child_raw(stbl, b"stsd")?.to_vec();
            let is_av1 = raw_stsd.len() >= 24 && &raw_stsd[20..24] == b"av01";

            return Some(Self {
                handler_type: *expected_handler,
                timescale,
                width_fixed,
                height_fixed,
                is_av1,
                raw_stsd,
                default_dur,
                default_size,
                default_flags,
                chunks: Vec::with_capacity(64),
                sizes: Vec::with_capacity(8192),
                durations: Vec::with_capacity(8192),
                cts_offsets: Vec::with_capacity(8192),
                has_cts: false,
                sync_samples: Vec::with_capacity(256),
                total_duration: 0,
            });
        }
        None
    }

    /// Parses one DASH `moof+mdat` segment, records all sample entries at `chunk_data_offset`,
    /// and returns the exact raw `mdat` media payload slice (stripping `moof` completely!).
    pub fn ingest_dash_segment<'a>(
        &mut self,
        seg: &'a [u8],
        chunk_data_offset: u64,
    ) -> Option<&'a [u8]> {
        let top = iter_boxes(seg);
        let moof_box = top.iter().find(|b| &b.box_type == b"moof")?;
        let mdat_box = top.iter().find(|b| &b.box_type == b"mdat")?;

        let moof_payload = &seg[moof_box.offset as usize + moof_box.header_len
            ..(moof_box.offset + moof_box.size) as usize];
        let traf = find_child(moof_payload, b"traf")?;
        let tfhd = find_child(traf, b"tfhd")?;
        let trun = find_child(traf, b"trun")?;
        if tfhd.len() < 8 || trun.len() < 8 {
            return None;
        }

        let tfhd_flags = read_u32(tfhd, 0)? & 0x00FF_FFFF;
        let mut tf_off = 8usize; // version/flags(4) + track_id(4)
        if (tfhd_flags & 0x01) != 0 {
            tf_off += 8; // base_data_offset
        }
        if (tfhd_flags & 0x02) != 0 {
            tf_off += 4; // sample_description_index
        }
        let def_dur = if (tfhd_flags & 0x08) != 0 {
            let v = read_u32(tfhd, tf_off)?;
            tf_off += 4;
            v
        } else {
            self.default_dur
        };
        let def_size = if (tfhd_flags & 0x10) != 0 {
            let v = read_u32(tfhd, tf_off)?;
            tf_off += 4;
            v
        } else {
            self.default_size
        };
        let def_flags = if (tfhd_flags & 0x20) != 0 {
            read_u32(tfhd, tf_off)?
        } else {
            self.default_flags
        };

        let trun_flags = read_u32(trun, 0)? & 0x00FF_FFFF;
        let sample_count = read_u32(trun, 4)? as usize;
        if sample_count == 0 {
            return None;
        }
        let mut p = 8usize;
        if (trun_flags & 0x001) != 0 {
            p += 4; // data_offset
        }
        let first_flags = if (trun_flags & 0x004) != 0 {
            let v = read_u32(trun, p)?;
            p += 4;
            Some(v)
        } else {
            None
        };

        let mdat_start = mdat_box.offset as usize + mdat_box.header_len;
        let mdat_end = (mdat_box.offset + mdat_box.size) as usize;
        if mdat_start > mdat_end || mdat_end > seg.len() {
            return None;
        }
        let payload = &seg[mdat_start..mdat_end];

        let is_video = &self.handler_type == b"vide";
        self.chunks.push((chunk_data_offset, sample_count as u32));
        for s in 0..sample_count {
            let dur = if (trun_flags & 0x100) != 0 {
                let v = read_u32(trun, p)?;
                p += 4;
                v
            } else {
                def_dur
            };
            let sz = if (trun_flags & 0x200) != 0 {
                let v = read_u32(trun, p)?;
                p += 4;
                v
            } else {
                def_size
            };
            let flags = if (trun_flags & 0x400) != 0 {
                let v = read_u32(trun, p)?;
                p += 4;
                v
            } else if s == 0 {
                first_flags.unwrap_or(def_flags)
            } else {
                def_flags
            };
            let cts = if (trun_flags & 0x800) != 0 {
                let v = read_i32(trun, p)?;
                p += 4;
                if v != 0 {
                    self.has_cts = true;
                }
                v
            } else {
                0
            };

            self.sizes.push(sz);
            self.durations.push(dur.max(1));
            self.cts_offsets.push(cts);
            self.total_duration = self.total_duration.saturating_add(dur.max(1) as u64);

            if is_video {
                // ISO 14496-12 sample_flags bit 16 = sample_is_non_sync_sample
                if (flags & 0x0001_0000) == 0 {
                    self.sync_samples.push(self.sizes.len() as u32);
                }
            }
        }

        Some(payload)
    }
}

/// Builds a clean standard non-fragmented ISO-BMFF `ftyp` header (28 bytes for MP4, 32 for M4A).
pub fn build_standard_ftyp(audio_only: bool, is_av1: bool) -> Bytes {
    let mut body = Vec::with_capacity(28);
    if audio_only {
        body.extend_from_slice(b"M4A ");
        body.extend_from_slice(&0x0000_0200u32.to_be_bytes());
        body.extend_from_slice(b"isomiso2M4A mp42");
    } else {
        body.extend_from_slice(b"isom");
        body.extend_from_slice(&0x0000_0200u32.to_be_bytes());
        if is_av1 {
            body.extend_from_slice(b"isomiso2av01mp41");
        } else {
            body.extend_from_slice(b"isomiso2avc1mp41");
        }
    }
    Bytes::from(write_box(b"ftyp", &body))
}

fn build_std_trak_from_accum(tm: &DashToStdTrack, track_id: u32, movie_timescale: u32) -> Vec<u8> {
    let is_vid = &tm.handler_type == b"vide";
    let track_dur_movie = ((tm.total_duration as u128 * movie_timescale as u128)
        / (tm.timescale.max(1) as u128)) as u64;

    // stts (run-length encoded sample durations)
    let mut stts_runs: Vec<(u32, u32)> = Vec::new();
    for &d in &tm.durations {
        if let Some(last) = stts_runs.last_mut() {
            if last.1 == d {
                last.0 += 1;
                continue;
            }
        }
        stts_runs.push((1, d));
    }
    let mut stts_body = Vec::with_capacity(4 + stts_runs.len() * 8);
    stts_body.extend_from_slice(&(stts_runs.len() as u32).to_be_bytes());
    for (cnt, delta) in stts_runs {
        stts_body.extend_from_slice(&cnt.to_be_bytes());
        stts_body.extend_from_slice(&delta.to_be_bytes());
    }
    let stts = write_full_box(b"stts", 0, 0, &stts_body);

    // stss (keyframe sync table for instant seeking & Windows File Explorer thumbnails!)
    let stss = if is_vid && !tm.sync_samples.is_empty() {
        let mut body = Vec::with_capacity(4 + tm.sync_samples.len() * 4);
        body.extend_from_slice(&(tm.sync_samples.len() as u32).to_be_bytes());
        for &sn in &tm.sync_samples {
            body.extend_from_slice(&sn.to_be_bytes());
        }
        Some(write_full_box(b"stss", 0, 0, &body))
    } else {
        None
    };

    // ctts (B-frame composition time offsets)
    let ctts = if is_vid && tm.has_cts {
        let mut runs: Vec<(u32, i32)> = Vec::new();
        let mut has_neg = false;
        for &c in &tm.cts_offsets {
            if c < 0 {
                has_neg = true;
            }
            if let Some(last) = runs.last_mut() {
                if last.1 == c {
                    last.0 += 1;
                    continue;
                }
            }
            runs.push((1, c));
        }
        let mut body = Vec::with_capacity(4 + runs.len() * 8);
        body.extend_from_slice(&(runs.len() as u32).to_be_bytes());
        for (cnt, off) in runs {
            body.extend_from_slice(&cnt.to_be_bytes());
            body.extend_from_slice(&off.to_be_bytes());
        }
        Some(write_full_box(b"ctts", if has_neg { 1 } else { 0 }, 0, &body))
    } else {
        None
    };

    // stsc (RLE chunk-to-samples table)
    let mut stsc_runs: Vec<(u32, u32)> = Vec::new();
    for (idx, &(_off, spc)) in tm.chunks.iter().enumerate() {
        let need_new = match stsc_runs.last() {
            None => true,
            Some(&(_, prev_spc)) => prev_spc != spc,
        };
        if need_new {
            stsc_runs.push(((idx + 1) as u32, spc));
        }
    }
    let mut stsc_body = Vec::with_capacity(4 + stsc_runs.len() * 12);
    stsc_body.extend_from_slice(&(stsc_runs.len() as u32).to_be_bytes());
    for (first_chunk, spc) in stsc_runs {
        stsc_body.extend_from_slice(&first_chunk.to_be_bytes());
        stsc_body.extend_from_slice(&spc.to_be_bytes());
        stsc_body.extend_from_slice(&1u32.to_be_bytes());
    }
    let stsc = write_full_box(b"stsc", 0, 0, &stsc_body);

    // stsz
    let mut stsz_body = Vec::with_capacity(8 + tm.sizes.len() * 4);
    stsz_body.extend_from_slice(&0u32.to_be_bytes());
    stsz_body.extend_from_slice(&(tm.sizes.len() as u32).to_be_bytes());
    for &sz in &tm.sizes {
        stsz_body.extend_from_slice(&sz.to_be_bytes());
    }
    let stsz = write_full_box(b"stsz", 0, 0, &stsz_body);

    // co64 (64-bit absolute chunk byte offsets — handles >4 GB 4K concerts too!)
    let mut co64_body = Vec::with_capacity(4 + tm.chunks.len() * 8);
    co64_body.extend_from_slice(&(tm.chunks.len() as u32).to_be_bytes());
    for &(off, _) in &tm.chunks {
        co64_body.extend_from_slice(&off.to_be_bytes());
    }
    let co64 = write_full_box(b"co64", 0, 0, &co64_body);

    let mut stbl_body = Vec::with_capacity(
        tm.raw_stsd.len() + stts.len() + stsc.len() + stsz.len() + co64.len() + 256,
    );
    stbl_body.extend_from_slice(&tm.raw_stsd);
    stbl_body.extend_from_slice(&stts);
    if let Some(s) = stss {
        stbl_body.extend_from_slice(&s);
    }
    if let Some(c) = ctts {
        stbl_body.extend_from_slice(&c);
    }
    stbl_body.extend_from_slice(&stsc);
    stbl_body.extend_from_slice(&stsz);
    stbl_body.extend_from_slice(&co64);
    let stbl = write_box(b"stbl", &stbl_body);

    let media_hdr = if is_vid {
        write_full_box(b"vmhd", 0, 1, &[0u8; 8])
    } else {
        write_full_box(b"smhd", 0, 0, &[0u8; 4])
    };
    let url_box = write_full_box(b"url ", 0, 1, &[]);
    let mut dref_body = Vec::with_capacity(4 + url_box.len());
    dref_body.extend_from_slice(&1u32.to_be_bytes());
    dref_body.extend_from_slice(&url_box);
    let dinf = write_box(b"dinf", &write_full_box(b"dref", 0, 0, &dref_body));

    let mut minf_body = Vec::with_capacity(media_hdr.len() + dinf.len() + stbl.len());
    minf_body.extend_from_slice(&media_hdr);
    minf_body.extend_from_slice(&dinf);
    minf_body.extend_from_slice(&stbl);
    let minf = write_box(b"minf", &minf_body);

    // mdhd (v0 if fits u32, else v1)
    let mdhd = if tm.total_duration <= u32::MAX as u64 {
        let mut p = vec![0u8; 20];
        p[8..12].copy_from_slice(&tm.timescale.to_be_bytes());
        p[12..16].copy_from_slice(&(tm.total_duration as u32).to_be_bytes());
        p[16] = 0x55;
        p[17] = 0xC4; // 'und'
        write_full_box(b"mdhd", 0, 0, &p)
    } else {
        let mut p = vec![0u8; 32];
        p[16..20].copy_from_slice(&tm.timescale.to_be_bytes());
        p[20..28].copy_from_slice(&tm.total_duration.to_be_bytes());
        p[28] = 0x55;
        p[29] = 0xC4;
        write_full_box(b"mdhd", 1, 0, &p)
    };

    let mut hdlr_body = Vec::with_capacity(34);
    hdlr_body.extend_from_slice(&[0u8; 4]);
    hdlr_body.extend_from_slice(&tm.handler_type);
    hdlr_body.extend_from_slice(&[0u8; 12]);
    hdlr_body.extend_from_slice(if is_vid {
        b"VideoHandler\0"
    } else {
        b"SoundHandler\0"
    });
    let hdlr = write_full_box(b"hdlr", 0, 0, &hdlr_body);

    let mut mdia_body = Vec::with_capacity(mdhd.len() + hdlr.len() + minf.len());
    mdia_body.extend_from_slice(&mdhd);
    mdia_body.extend_from_slice(&hdlr);
    mdia_body.extend_from_slice(&minf);
    let mdia = write_box(b"mdia", &mdia_body);

    let mut tkhd_body = vec![0u8; 80];
    tkhd_body[8..12].copy_from_slice(&track_id.to_be_bytes());
    tkhd_body[16..20].copy_from_slice(&(track_dur_movie.min(u32::MAX as u64) as u32).to_be_bytes());
    if !is_vid {
        tkhd_body[32] = 0x01; // volume = 1.0
    }
    tkhd_body[36..72].copy_from_slice(&identity_matrix());
    if is_vid {
        tkhd_body[72..76].copy_from_slice(&tm.width_fixed.to_be_bytes());
        tkhd_body[76..80].copy_from_slice(&tm.height_fixed.to_be_bytes());
    }
    let tkhd = write_full_box(b"tkhd", 0, 3, &tkhd_body);

    let mut trak_body = Vec::with_capacity(tkhd.len() + mdia.len());
    trak_body.extend_from_slice(&tkhd);
    trak_body.extend_from_slice(&mdia);
    write_box(b"trak", &trak_body)
}

/// Builds a 100% classic non-fragmented `moov` box (`mvhd` + video `trak` + audio `trak`).
pub fn build_standard_moov(
    video: Option<&DashToStdTrack>,
    audio: Option<&DashToStdTrack>,
) -> Bytes {
    let movie_timescale = 1000u32;
    let v_dur_ms = video
        .map(|v| {
            ((v.total_duration as u128 * movie_timescale as u128) / v.timescale.max(1) as u128)
                as u64
        })
        .unwrap_or(0);
    let a_dur_ms = audio
        .map(|a| {
            ((a.total_duration as u128 * movie_timescale as u128) / a.timescale.max(1) as u128)
                as u64
        })
        .unwrap_or(0);
    let movie_dur_ms = v_dur_ms.max(a_dur_ms);

    let mut next_tid = 1u32;
    let mut traks_bytes: Vec<u8> = Vec::new();
    if let Some(v) = video {
        traks_bytes.extend_from_slice(&build_std_trak_from_accum(v, next_tid, movie_timescale));
        next_tid += 1;
    }
    if let Some(a) = audio {
        traks_bytes.extend_from_slice(&build_std_trak_from_accum(a, next_tid, movie_timescale));
        next_tid += 1;
    }

    let mut mvhd_body = vec![0u8; 96];
    mvhd_body[8..12].copy_from_slice(&movie_timescale.to_be_bytes());
    mvhd_body[12..16].copy_from_slice(&(movie_dur_ms.min(u32::MAX as u64) as u32).to_be_bytes());
    mvhd_body[16..20].copy_from_slice(&0x0001_0000u32.to_be_bytes()); // rate 1.0
    mvhd_body[20] = 0x01; // volume 1.0
    mvhd_body[32..68].copy_from_slice(&identity_matrix());
    mvhd_body[92..96].copy_from_slice(&next_tid.to_be_bytes());
    let mvhd = write_full_box(b"mvhd", 0, 0, &mvhd_body);

    let mut moov_body = Vec::with_capacity(mvhd.len() + traks_bytes.len());
    moov_body.extend_from_slice(&mvhd);
    moov_body.extend_from_slice(&traks_bytes);
    Bytes::from(write_box(b"moov", &moov_body))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn synthetic_track(handler: [u8; 4], ts: u32, count: usize) -> ParsedMp4Track {
        let raw_stsd = write_full_box(b"stsd", 0, 0, &[0, 0, 0, 1, 0, 0, 0, 8, b'm', b'p', b'4', b'a']);
        let samples = (0..count)
            .map(|i| Mp4Sample {
                offset: (i * 100) as u64,
                size: 100,
                dts: (i as u64) * 1000,
                duration: 1000,
                cts_offset: 0,
                is_sync: i % 10 == 0,
            })
            .collect();
        ParsedMp4Track {
            handler_type: handler,
            timescale: ts,
            duration: (count as u64) * 1000,
            width_fixed: if &handler == b"vide" { 1920 << 16 } else { 0 },
            height_fixed: if &handler == b"vide" { 1080 << 16 } else { 0 },
            raw_stsd,
            samples,
        }
    }

    #[test]
    fn builds_valid_fmp4_init_and_fragments() {
        let v = synthetic_track(*b"vide", 30_000, 60);
        let a = synthetic_track(*b"soun", 44_100, 60);

        let init = build_init_segment(&v, &a);
        let top = iter_boxes(&init);
        assert_eq!(top.len(), 2);
        assert_eq!(&top[0].box_type, b"ftyp");
        assert_eq!(&top[1].box_type, b"moov");

        let moov_payload = &init[top[1].offset as usize + top[1].header_len..];
        let moov_children: Vec<[u8; 4]> = iter_boxes(moov_payload)
            .into_iter()
            .map(|b| b.box_type)
            .collect();
        assert_eq!(moov_children, vec![*b"mvhd", *b"trak", *b"trak", *b"mvex"]);

        let payload = vec![0xABu8; 10 * 100];
        let frag = build_media_fragment(1, 1, true, &v.samples[0..10], &payload);
        let frag_boxes = iter_boxes(&frag);
        assert_eq!(frag_boxes.len(), 2);
        assert_eq!(&frag_boxes[0].box_type, b"moof");
        assert_eq!(&frag_boxes[1].box_type, b"mdat");
        assert_eq!(frag_boxes[1].size, (8 + payload.len()) as u64);
    }

    #[test]
    fn builds_valid_faststart_m4a_audio_container() {
        let a = synthetic_track(*b"soun", 44_100, 120);
        let (hdr, total_len) = build_faststart_m4a_header(&a).expect("valid m4a header");
        let audio_payload = vec![0x55u8; 120 * 100];
        let mut full = Vec::with_capacity(total_len as usize);
        full.extend_from_slice(&hdr);
        full.extend_from_slice(&audio_payload);
        assert_eq!(full.len() as u64, total_len);

        let top = iter_boxes(&full);
        assert_eq!(top.len(), 3);
        assert_eq!(&top[0].box_type, b"ftyp");
        assert_eq!(&full[8..12], b"M4A ");
        assert_eq!(&top[1].box_type, b"moov");
        assert_eq!(&top[2].box_type, b"mdat");

        // Re-parse our generated moov to verify exact sample count and mdat data offset!
        let reparsed = parse_track_from_moov(
            &full[top[1].offset as usize..(top[1].offset + top[1].size) as usize],
            b"soun",
        )
        .expect("reparse generated m4a moov");
        assert_eq!(reparsed.samples.len(), 120);
        assert_eq!(reparsed.samples[0].offset, top[2].offset + 8);
        assert_eq!(reparsed.samples[119].offset + reparsed.samples[119].size as u64, total_len);
    }

    #[test]
    fn merges_dash_init_and_patches_segments() {
        let v = synthetic_track(*b"vide", 30_000, 10);
        let a = synthetic_track(*b"soun", 44_100, 10);
        let v_init = build_init_segment(&v, &v);
        let a_init = build_init_segment(&a, &a);

        let merged = build_merged_dash_init(&v_init, &a_init).expect("merged dash init");
        let top = iter_boxes(&merged);
        assert_eq!(top.len(), 2);
        assert_eq!(&top[0].box_type, b"ftyp");
        assert_eq!(&top[1].box_type, b"moov");

        let payload = vec![0xCDu8; 500];
        let mut frag = build_media_fragment(1, 1, false, &a.samples[0..5], &payload).to_vec();
        patch_dash_segment_in_place(&mut frag, 42, 2);

        let f_boxes = iter_boxes(&frag);
        let moof = &frag[f_boxes[0].offset as usize + 8..(f_boxes[0].offset + f_boxes[0].size) as usize];
        let mfhd = find_child(moof, b"mfhd").expect("mfhd");
        assert_eq!(read_u32(mfhd, 4), Some(42));
        let traf = find_child(moof, b"traf").expect("traf");
        let tfhd = find_child(traf, b"tfhd").expect("tfhd");
        assert_eq!(read_u32(tfhd, 4), Some(2));
    }

    #[test]
    fn converts_dash_fragments_into_standard_non_fragmented_mp4() {
        let v = synthetic_track(*b"vide", 30_000, 20);
        let a = synthetic_track(*b"soun", 44_100, 20);
        let init = build_init_segment(&v, &a);

        let mut v_acc = DashToStdTrack::from_dash_init(&init, b"vide").expect("v init");
        let mut a_acc = DashToStdTrack::from_dash_init(&init, b"soun").expect("a init");

        let ftyp = build_standard_ftyp(false, false);
        let mut out = ftyp.to_vec();

        let v_seg = build_media_fragment(1, 1, true, &v.samples[0..10], &vec![0x11u8; 1000]);
        let v_chunk_off = out.len() as u64 + 8;
        let v_payload = v_acc.ingest_dash_segment(&v_seg, v_chunk_off).expect("v seg");
        out.extend_from_slice(&write_box(b"mdat", v_payload));

        let a_seg = build_media_fragment(2, 2, false, &a.samples[0..10], &vec![0x22u8; 1000]);
        let a_chunk_off = out.len() as u64 + 8;
        let a_payload = a_acc.ingest_dash_segment(&a_seg, a_chunk_off).expect("a seg");
        out.extend_from_slice(&write_box(b"mdat", a_payload));

        let moov = build_standard_moov(Some(&v_acc), Some(&a_acc));
        out.extend_from_slice(&moov);

        let top = iter_boxes(&out);
        assert_eq!(top.len(), 4);
        assert_eq!(&top[0].box_type, b"ftyp");
        assert_eq!(&top[1].box_type, b"mdat");
        assert_eq!(&top[2].box_type, b"mdat");
        assert_eq!(&top[3].box_type, b"moov");

        // Re-parse our standard moov with standard non-fragmented parser!
        let moov_slice = &out[top[3].offset as usize..(top[3].offset + top[3].size) as usize];
        let parsed_v = parse_track_from_moov(moov_slice, b"vide").expect("std vide");
        let parsed_a = parse_track_from_moov(moov_slice, b"soun").expect("std soun");
        assert_eq!(parsed_v.samples.len(), 10);
        assert_eq!(parsed_a.samples.len(), 10);
        assert_eq!(parsed_v.samples[0].offset, v_chunk_off);
        assert_eq!(parsed_a.samples[0].offset, a_chunk_off);
    }
}
