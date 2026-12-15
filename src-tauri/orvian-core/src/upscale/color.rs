use crate::error::AppError;
use image::codecs::png::{CompressionType, FilterType as PngFilterType, PngEncoder};
use image::imageops::{resize, FilterType};
use image::{ColorType, DynamicImage, GrayImage, ImageDecoder, ImageEncoder, ImageReader};
use std::f32::consts::PI;
use std::io::Cursor;

pub const TILE_SIZE: u32 = 512;
pub const OVERLAP: u32 = 24;
pub const MAX_OUTPUT_DIM: u32 = 16_384;
pub const MAX_OUTPUT_PIXELS: u64 = 64_000_000;

pub struct DecodedImage {
    pub width: u32,
    pub height: u32,
    pub rgb: Vec<f32>,
    pub alpha: Option<Vec<u8>>,
    pub icc_profile: Option<Vec<u8>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TileSpec {
    pub x: u32,
    pub y: u32,
    pub w: u32,
    pub h: u32,
}

pub fn validate_output_dimensions(width: u32, height: u32, scale: u32) -> Result<(u32, u32), AppError> {
    if width == 0 || height == 0 || scale == 0 {
        return Err(AppError::InvalidInput("Dimensions d'image invalides.".into()));
    }
    let out_w = width
        .checked_mul(scale)
        .ok_or_else(|| AppError::InvalidInput("Dimensions de sortie trop grandes.".into()))?;
    let out_h = height
        .checked_mul(scale)
        .ok_or_else(|| AppError::InvalidInput("Dimensions de sortie trop grandes.".into()))?;
    if out_w > MAX_OUTPUT_DIM || out_h > MAX_OUTPUT_DIM {
        return Err(AppError::InvalidInput(format!(
            "Image trop grande pour un upscale ×{scale} ({out_w}×{out_h} px, limite {MAX_OUTPUT_DIM} px)."
        )));
    }
    let total_pixels = (out_w as u64).saturating_mul(out_h as u64);
    if total_pixels > MAX_OUTPUT_PIXELS {
        return Err(AppError::InvalidInput(format!(
            "Image trop grande pour un upscale ×{scale} ({out_w}×{out_h} px, limite 64 MP pour protéger la mémoire)."
        )));
    }
    Ok((out_w, out_h))
}

pub fn decode_preserving_color(bytes: &[u8]) -> Result<DecodedImage, AppError> {
    decode_preserving_color_for_scale(bytes, 1)
}

pub fn decode_preserving_color_for_scale(bytes: &[u8], scale: u32) -> Result<DecodedImage, AppError> {
    let reader = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|e| AppError::InvalidInput(format!("Format d'image non reconnu: {e}")))?;

    let mut decoder = reader
        .into_decoder()
        .map_err(|e| AppError::InvalidInput(format!("Impossible de décoder l'image: {e}")))?;

    let (raw_w, raw_h) = decoder.dimensions();
    let icc_profile = decoder.icc_profile().ok().flatten();
    let orientation = decoder.orientation().ok();
    let has_alpha = decoder.color_type().has_alpha();
    let swaps_axes = matches!(
        orientation,
        Some(
            image::metadata::Orientation::Rotate90
                | image::metadata::Orientation::Rotate270
                | image::metadata::Orientation::Rotate90FlipH
                | image::metadata::Orientation::Rotate270FlipH
        )
    );
    let (eff_w, eff_h) = if swaps_axes {
        (raw_h, raw_w)
    } else {
        (raw_w, raw_h)
    };
    validate_output_dimensions(eff_w, eff_h, scale)?;

    let mut img = DynamicImage::from_decoder(decoder)
        .map_err(|e| AppError::InvalidInput(format!("Décodage image échoué: {e}")))?;

    if let Some(orient) = orientation {
        img.apply_orientation(orient);
    }

    let width = img.width();
    let height = img.height();
    let pixel_count = (width as usize) * (height as usize);
    const INV_255: f32 = 1.0 / 255.0;
    let mut rgb = Vec::with_capacity(pixel_count * 3);
    let alpha = if has_alpha {
        let rgba = img.into_rgba8();
        let mut a = Vec::with_capacity(pixel_count);
        for px in rgba.pixels() {
            rgb.push(px[0] as f32 * INV_255);
            rgb.push(px[1] as f32 * INV_255);
            rgb.push(px[2] as f32 * INV_255);
            a.push(px[3]);
        }
        Some(a)
    } else {
        let rgb8 = img.into_rgb8();
        for px in rgb8.pixels() {
            rgb.push(px[0] as f32 * INV_255);
            rgb.push(px[1] as f32 * INV_255);
            rgb.push(px[2] as f32 * INV_255);
        }
        None
    };

    Ok(DecodedImage {
        width,
        height,
        rgb,
        alpha,
        icc_profile,
    })
}

pub fn compute_tiles(width: u32, height: u32, tile_size: u32, overlap: u32) -> Vec<TileSpec> {
    let ts = tile_size.max(64);
    let ov = overlap.min(ts / 4);
    let step = (ts - ov * 2).max(1);

    let xs = axis_starts(width, ts, step);
    let ys = axis_starts(height, ts, step);

    let mut tiles = Vec::with_capacity(xs.len() * ys.len());
    for &y in &ys {
        let h = ts.min(height - y);
        for &x in &xs {
            let w = ts.min(width - x);
            tiles.push(TileSpec { x, y, w, h });
        }
    }
    tiles
}

fn axis_starts(len: u32, tile: u32, step: u32) -> Vec<u32> {
    if len <= tile {
        return vec![0];
    }
    let mut starts = Vec::new();
    let mut pos = 0;
    loop {
        if pos + tile >= len {
            starts.push(len - tile);
            break;
        }
        starts.push(pos);
        pos += step;
    }
    starts
}

pub fn align_up(v: u32, multiple: u32) -> u32 {
    if multiple <= 1 {
        return v;
    }
    ((v + multiple - 1) / multiple) * multiple
}

pub fn extract_tile_nchw(img: &DecodedImage, tile: &TileSpec) -> Vec<f32> {
    extract_tile_nchw_padded(img, tile, tile.w, tile.h)
}

pub fn extract_tile_nchw_padded(
    img: &DecodedImage,
    tile: &TileSpec,
    pad_w: u32,
    pad_h: u32,
) -> Vec<f32> {
    let pw = pad_w.max(tile.w) as usize;
    let ph = pad_h.max(tile.h) as usize;
    let plane = pw * ph;
    let mut out = vec![0.0f32; 3 * plane];
    let img_w = img.width as usize;
    let max_dx = (tile.w as usize).saturating_sub(1);
    let max_dy = (tile.h as usize).saturating_sub(1);

    for dy in 0..ph {
        let src_row = (tile.y as usize + dy.min(max_dy)) * img_w;
        let dst_row = dy * pw;
        for dx in 0..pw {
            let src_idx = (src_row + tile.x as usize + dx.min(max_dx)) * 3;
            let dst_idx = dst_row + dx;
            out[dst_idx] = img.rgb[src_idx];
            out[plane + dst_idx] = img.rgb[src_idx + 1];
            out[2 * plane + dst_idx] = img.rgb[src_idx + 2];
        }
    }
    out
}

pub fn crop_nchw(data: &[f32], src_w: usize, src_h: usize, dst_w: usize, dst_h: usize) -> Vec<f32> {
    let src_plane = src_w * src_h;
    let dst_plane = dst_w * dst_h;
    let mut out = vec![0.0f32; 3 * dst_plane];
    for c in 0..3 {
        let s_base = c * src_plane;
        let d_base = c * dst_plane;
        for y in 0..dst_h {
            let s_off = s_base + y * src_w;
            let d_off = d_base + y * dst_w;
            out[d_off..d_off + dst_w].copy_from_slice(&data[s_off..s_off + dst_w]);
        }
    }
    out
}

pub struct TileAccumulator {
    out_w: u32,
    out_h: u32,
    rgb: Vec<f32>,
    weights: Vec<f32>,
}

impl TileAccumulator {
    pub fn new(out_w: u32, out_h: u32) -> Self {
        let n = (out_w as usize) * (out_h as usize);
        Self {
            out_w,
            out_h,
            rgb: vec![0.0; n * 3],
            weights: vec![0.0; n],
        }
    }

    pub fn blend_tile(&mut self, tile: &TileSpec, scale: u32, overlap: u32, tile_nchw: &[f32]) {
        let tw = (tile.w * scale) as usize;
        let th = (tile.h * scale) as usize;
        let ox = (tile.x * scale) as usize;
        let oy = (tile.y * scale) as usize;
        let out_w = self.out_w as usize;
        let out_h = self.out_h as usize;
        let feather = (overlap * scale) as usize;

        let wx = build_1d_weights(tw, ox > 0, ox + tw < out_w, feather);
        let wy = build_1d_weights(th, oy > 0, oy + th < out_h, feather);
        let plane = tw * th;

        for dy in 0..th {
            let y_w = wy[dy];
            let dst_row = (oy + dy) * out_w + ox;
            let src_row = dy * tw;
            for dx in 0..tw {
                let w = y_w * wx[dx];
                let src_idx = src_row + dx;
                let dst_px = dst_row + dx;
                let dst_rgb = dst_px * 3;
                self.rgb[dst_rgb] += tile_nchw[src_idx].clamp(0.0, 1.0) * w;
                self.rgb[dst_rgb + 1] += tile_nchw[plane + src_idx].clamp(0.0, 1.0) * w;
                self.rgb[dst_rgb + 2] += tile_nchw[2 * plane + src_idx].clamp(0.0, 1.0) * w;
                self.weights[dst_px] += w;
            }
        }
    }

    pub fn finalize_rgb8(self) -> Vec<u8> {
        let n = (self.out_w as usize) * (self.out_h as usize);
        let mut out = Vec::with_capacity(n * 3);
        for i in 0..n {
            let w = self.weights[i].max(1e-6);
            let base = i * 3;
            out.push(((self.rgb[base] / w).clamp(0.0, 1.0) * 255.0).round() as u8);
            out.push(((self.rgb[base + 1] / w).clamp(0.0, 1.0) * 255.0).round() as u8);
            out.push(((self.rgb[base + 2] / w).clamp(0.0, 1.0) * 255.0).round() as u8);
        }
        out
    }
}

fn build_1d_weights(len: usize, fade_start: bool, fade_end: bool, feather: usize) -> Vec<f32> {
    let mut w = vec![1.0f32; len];
    let f = feather.min(len / 2);
    if f == 0 {
        return w;
    }
    if fade_start {
        for i in 0..f {
            let t = (i as f32 + 0.5) / f as f32;
            w[i] *= 0.5 * (1.0 - (PI * t).cos());
        }
    }
    if fade_end {
        for i in 0..f {
            let t = (i as f32 + 0.5) / f as f32;
            w[len - 1 - i] *= 0.5 * (1.0 - (PI * t).cos());
        }
    }
    w
}

pub fn upscale_alpha(alpha: &[u8], width: u32, height: u32, out_w: u32, out_h: u32) -> Vec<u8> {
    let Some(img) = GrayImage::from_raw(width, height, alpha.to_vec()) else {
        return vec![255u8; (out_w as usize).saturating_mul(out_h as usize)];
    };
    resize(&img, out_w, out_h, FilterType::CatmullRom).into_raw()
}

pub fn encode_png_with_icc(
    width: u32,
    height: u32,
    rgb8: &[u8],
    alpha: Option<&[u8]>,
    icc_profile: Option<&[u8]>,
) -> Result<Vec<u8>, AppError> {
    let mut out = Vec::new();
    let mut encoder =
        PngEncoder::new_with_quality(&mut out, CompressionType::Fast, PngFilterType::Adaptive);
    if let Some(icc) = icc_profile {
        if !icc.is_empty() {
            let _ = encoder.set_icc_profile(icc.to_vec());
        }
    }
    if let Some(a) = alpha {
        let n = (width as usize) * (height as usize);
        let mut rgba = Vec::with_capacity(n * 4);
        for i in 0..n {
            let b = i * 3;
            rgba.push(rgb8[b]);
            rgba.push(rgb8[b + 1]);
            rgba.push(rgb8[b + 2]);
            rgba.push(a[i]);
        }
        encoder
            .write_image(&rgba, width, height, ColorType::Rgba8.into())
            .map_err(|e| AppError::Io(format!("Encodage PNG RGBA échoué: {e}")))?;
    } else {
        encoder
            .write_image(rgb8, width, height, ColorType::Rgb8.into())
            .map_err(|e| AppError::Io(format!("Encodage PNG RGB échoué: {e}")))?;
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_icc_profile_roundtrip() {
        let synthetic_icc: Vec<u8> = (0u8..64).collect();
        let rgb = vec![180u8; 16 * 16 * 3];
        let encoded =
            encode_png_with_icc(16, 16, &rgb, None, Some(&synthetic_icc)).expect("encode");

        let decoded = decode_preserving_color(&encoded).expect("decode");
        assert_eq!(decoded.width, 16);
        assert_eq!(decoded.height, 16);
        assert_eq!(decoded.icc_profile.as_deref(), Some(synthetic_icc.as_slice()));

        let rgb_back: Vec<u8> = decoded
            .rgb
            .iter()
            .map(|&v| (v * 255.0).round() as u8)
            .collect();
        let reencoded =
            encode_png_with_icc(16, 16, &rgb_back, None, decoded.icc_profile.as_deref())
                .expect("reencode");
        let redecoded = decode_preserving_color(&reencoded).expect("redecode");
        assert_eq!(
            redecoded.icc_profile.as_deref(),
            Some(synthetic_icc.as_slice())
        );
    }

    #[test]
    fn preserves_alpha_channel_on_upscale() {
        let rgb = vec![200u8; 8 * 8 * 3];
        let alpha = vec![128u8; 8 * 8];
        let encoded = encode_png_with_icc(8, 8, &rgb, Some(&alpha), None).expect("encode");

        let decoded = decode_preserving_color(&encoded).expect("decode");
        let a_in = decoded.alpha.expect("alpha present");
        let a_up = upscale_alpha(&a_in, 8, 8, 16, 16);
        let rgb_up = vec![200u8; 16 * 16 * 3];
        let out = encode_png_with_icc(16, 16, &rgb_up, Some(&a_up), None).expect("encode up");

        let final_dec = decode_preserving_color(&out).expect("decode up");
        assert_eq!((final_dec.width, final_dec.height), (16, 16));
        let final_a = final_dec.alpha.expect("alpha preserved");
        assert_eq!(final_a.len(), 256);
        assert!(final_a.iter().all(|&v| (v as i16 - 128).abs() <= 1));
    }

    #[test]
    fn cosine_tiled_blend_matches_constant_image() {
        let w = 600u32;
        let h = 600u32;
        let mut rgb = Vec::with_capacity((w * h * 3) as usize);
        for y in 0..h {
            for x in 0..w {
                rgb.push(x as f32 / w as f32);
                rgb.push(y as f32 / h as f32);
                rgb.push(0.5);
            }
        }
        let img = DecodedImage {
            width: w,
            height: h,
            rgb,
            alpha: None,
            icc_profile: None,
        };
        let tiles = compute_tiles(w, h, TILE_SIZE, OVERLAP);
        assert!(tiles.len() >= 4);

        let mut acc = TileAccumulator::new(w, h);
        for tile in &tiles {
            let nchw = extract_tile_nchw(&img, tile);
            acc.blend_tile(tile, 1, OVERLAP, &nchw);
        }
        let out = acc.finalize_rgb8();
        for i in 0..(w * h) as usize {
            let expected_r = (img.rgb[i * 3] * 255.0).round() as i16;
            let expected_g = (img.rgb[i * 3 + 1] * 255.0).round() as i16;
            let expected_b = (img.rgb[i * 3 + 2] * 255.0).round() as i16;
            assert!((out[i * 3] as i16 - expected_r).abs() <= 1);
            assert!((out[i * 3 + 1] as i16 - expected_g).abs() <= 1);
            assert!((out[i * 3 + 2] as i16 - expected_b).abs() <= 1);
        }
    }

    #[test]
    fn rejects_oversized_output_dimensions() {
        assert!(validate_output_dimensions(5000, 5000, 4).is_err());
        assert!(validate_output_dimensions(4096, 4096, 4).is_err());
        assert_eq!(
            validate_output_dimensions(2000, 2000, 4).unwrap(),
            (8_000, 8_000)
        );
    }

    #[test]
    fn padded_extract_and_crop_preserves_non_multiple_tile() {
        assert_eq!(align_up(65, 8), 72);
        assert_eq!(align_up(64, 8), 64);
        assert_eq!(align_up(65, 1), 65);
        let tile = TileSpec { x: 0, y: 0, w: 65, h: 67 };
        let rgb: Vec<f32> = (0..(65 * 67 * 3)).map(|i| (i % 251) as f32 / 250.0).collect();
        let img = DecodedImage { width: 65, height: 67, rgb, alpha: None, icc_profile: None };
        let padded = extract_tile_nchw_padded(&img, &tile, align_up(tile.w, 8), align_up(tile.h, 8));
        assert_eq!(padded.len(), 3 * 72 * 72);
        let cropped = crop_nchw(&padded, 72, 72, 65, 67);
        assert_eq!(cropped, extract_tile_nchw(&img, &tile));
    }
}
