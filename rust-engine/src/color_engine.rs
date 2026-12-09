use crate::models::AtmosphericPalette;

/// Deterministic port of A7 Music's `atmosphericColorEngine.ts` in Rust.
/// Generates rich cover-reactive Liquid Glass palettes per track ID/category.
pub fn derive_palette(seed: &str, category: &str) -> AtmosphericPalette {
    let base_hue: u32 = match category {
        "rai" => 348,
        "running" => 352,
        "cardio" => 18,
        "walking" => 206,
        "focus" => 164,
        _ => {
            let mut hash: u32 = 2166136261;
            for b in seed.bytes() {
                hash ^= b as u32;
                hash = hash.wrapping_mul(16777619);
            }
            hash % 360
        }
    };

    let secondary_hue = (base_hue + 38) % 360;
    let glow_hue = (base_hue + 320) % 360;

    AtmosphericPalette {
        primary: hsl_to_hex(base_hue, 84, 54),
        secondary: hsl_to_hex(secondary_hue, 82, 52),
        glow: hsl_to_hex(glow_hue, 78, 56),
        accent: hsl_to_hex(base_hue, 90, 58),
    }
}

fn hsl_to_hex(h: u32, s: u32, l: u32) -> String {
    let hf = (h % 360) as f64;
    let sf = (s as f64) / 100.0;
    let lf = (l as f64) / 100.0;

    let a = sf * lf.min(1.0 - lf);
    let channel = |n: f64| -> u8 {
        let k = (n + hf / 30.0) % 12.0;
        let color = lf - a * (k - 3.0).min(9.0 - k).clamp(-1.0, 1.0);
        (color * 255.0).round().clamp(0.0, 255.0) as u8
    };

    format!("#{:02x}{:02x}{:02x}", channel(0.0), channel(8.0), channel(4.0))
}
