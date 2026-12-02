# SPAN Local AI Upscaler (×2 & ×4) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add local SPAN ×2 and ×4 AI image upscaling to Orvian with an ICC-preserving, tile-blended Rust/ONNX Runtime pipeline (DirectML GPU + CPU fallback), instant Before/After preview in `ImageViewer`, and Save-to-PC / Upload-to-kDrive export.

**Architecture:** `orvian-core::upscale` owns model management (auto-download + SHA-256 verification), color-faithful decoding/tiling/PNG+ICC encoding, and `ort` session execution with DirectML→CPU fallback. Upscaled PNGs are cached temporarily on disk and served over the existing `MediaProxy` (`/upscaled/{token}`) to `ImageViewer`, avoiding base64 IPC overhead; kDrive upload reuses `TransferManager::upload_paths`.

**Tech Stack:** Rust (`ort` with `directml`, `image`, `png`, `sha2`, `hex`, `ndarray`), Tauri v2 (`Channel`, `tauri-plugin-dialog`), React 19 + TypeScript + Tailwind v4 + `@tabler/icons-react`, Vitest.

**Spec:** [2026-12-02-span-upscaler-design.md](file:///c:/Users/KEDI-ADMIN/Documents/Project/Orvian%20APP/docs/superpowers/specs/2026-12-02-span-upscaler-design.md)

## Global Constraints

- Models (exact URLs, sizes, SHA-256):
  - `X2`: `nomosuni_span_x2.onnx` — `https://huggingface.co/kortique/photoview-ai-models/resolve/main/permissive/nomosuni_span_x2.onnx` — `1_656_604` bytes — SHA-256 `c62d8a06c1c80101f51e5dcbe103b1bd5cbdcf312dac330ebabbaa6d45202fce`
  - `X4`: `4xPurePhoto-span.onnx` — `https://huggingface.co/kortique/photoview-ai-models/resolve/main/permissive/4xPurePhoto-span.onnx` — `1_718_958` bytes — SHA-256 `5e84a28fe6dbea15639f78e01ef9ccd8513f7326e835a023c3d3785fffa012c6`
- Model cache dir: `app_local_data_dir()/models/`; upscaled temp cache dir: `app_local_data_dir()/upscale_cache/` (cleaned on startup, max 8 files).
- Tiling parameters: `TILE_SIZE = 512`, `OVERLAP = 24`, cosine blend weights, RGB `f32` in `[0.0, 1.0]` (`[1, 3, H, W]`).
- Max output dimension guard: reject if `width * scale > 16384 || height * scale > 16384` with `AppError::InvalidInput`.
- Output filenames: `<stem>_2x.png` / `<stem>_4x.png` (lossless PNG with re-injected `iCCP` chunk when source had an ICC profile).
- Token path-traversal guard: upscaled cache tokens must match strict hex `[a-f0-9]{32}` before joining with `upscale_cache/`.
- Icons: `@tabler/icons-react` only (project icon family).

## Review Focus

1. **Wide-gamut ICC profile (Display P3 / AdobeRGB) stripped on save** → Output PNG must contain the exact raw `iCCP` bytes extracted from the input (pinned in Task 1 test `preserves_icc_profile_roundtrip`).
2. **Transparent PNG/WebP losing alpha or getting black halos** → Alpha channel must be preserved and upscaled cleanly alongside RGB (pinned in Task 1 test `preserves_alpha_channel_on_upscale`).
3. **Corrupted or partial `.onnx` download on disk** → Downloader must reject mismatched SHA-256, delete `.part`, and never expose an unverified model file (pinned in Task 2 test `rejects_corrupted_sha256_and_cleans_part`).
4. **Oversized image causing OOM on ×4** → Output exceeding `16384` px on either axis must fail fast before allocation/inference (pinned in Task 1 test `rejects_oversized_output_dimensions`).
5. **Path traversal via upscaled `token` parameter in `MediaProxy` / `save_upscaled_local`** → Non-hex tokens (`../foo`) must be rejected with `InvalidInput` / `400` (pinned in Task 3 test `rejects_invalid_cache_token`).

---

### Task 1: Color-Faithful Image Pipeline (`orvian-core::upscale::color`)

**Files:**
- Modify: `src-tauri/orvian-core/Cargo.toml` (add `image`, `png`, `sha2`, `hex`, `ndarray`, `ort`)
- Create: `src-tauri/orvian-core/src/upscale/mod.rs`
- Create: `src-tauri/orvian-core/src/upscale/color.rs`
- Modify: `src-tauri/orvian-core/src/lib.rs` (export `pub mod upscale;`)

**Interfaces:**
- Produces:
  - `pub const TILE_SIZE: u32 = 512;`
  - `pub const OVERLAP: u32 = 24;`
  - `pub const MAX_OUTPUT_DIM: u32 = 16_384;`
  - `pub struct DecodedImage { pub width: u32, pub height: u32, pub rgb: Vec<f32>, pub alpha: Option<Vec<u8>>, pub icc_profile: Option<Vec<u8>> }`
  - `pub struct TileSpec { pub x: u32, pub y: u32, pub w: u32, pub h: u32 }`
  - `pub fn decode_preserving_color(bytes: &[u8]) -> Result<DecodedImage, AppError>`
  - `pub fn validate_output_dimensions(width: u32, height: u32, scale: u32) -> Result<(u32, u32), AppError>`
  - `pub fn compute_tiles(width: u32, height: u32, tile_size: u32, overlap: u32) -> Vec<TileSpec>`
  - `pub fn extract_tile_nchw(img: &DecodedImage, tile: &TileSpec) -> Vec<f32>`
  - `pub struct TileAccumulator { ... }` with `new(out_w: u32, out_h: u32)`, `blend_tile(&mut self, tile: &TileSpec, scale: u32, tile_nchw: &[f32])`, `finalize_rgb8(self) -> Vec<u8>`
  - `pub fn encode_png_with_icc(width: u32, height: u32, rgb8: &[u8], alpha: Option<&[u8]>, icc_profile: Option<&[u8]>) -> Result<Vec<u8>, AppError>`

- [ ] **Step 1: Add dependencies to `src-tauri/orvian-core/Cargo.toml` and wire `pub mod upscale;` in `lib.rs`**
  - Add `image = { version = "0.25", default-features = false, features = ["png", "jpeg", "webp", "bmp", "gif", "tiff"] }`, `png = "0.17"`, `sha2 = "0.10"`, `hex = "0.4"`, `ndarray = "0.16"`, `ort = { version = "=2.0.0-rc.15", features = ["directml"] }` (verify exact latest compilable `ort` rc version via `cargo check`).
- [ ] **Step 2: Write unit tests in `src-tauri/orvian-core/src/upscale/color.rs`**
  - `preserves_icc_profile_roundtrip`: encode a 16×16 RGB PNG with a synthetic 64-byte `iCCP` payload → `decode_preserving_color` → `encode_png_with_icc` → re-decode with `image::ImageDecoder::icc_profile()` and assert exact byte equality.
  - `preserves_alpha_channel_on_upscale`: decode a 8×8 RGBA PNG with semi-transparent pixels (`alpha = 128`) → upscale alpha ×2 → `encode_png_with_icc` → re-decode as RGBA8 and assert dimensions `16×16` and alpha preserved (`~128`).
  - `cosine_tiled_blend_matches_constant_image`: run `compute_tiles` + `extract_tile_nchw` + `TileAccumulator` with identity ×2 scaling on a `600×600` gradient/constant image (`tile_size = 512, overlap = 24`) and assert max per-channel error ≤ 1/255 (zero seams).
  - `rejects_oversized_output_dimensions`: assert `validate_output_dimensions(5000, 5000, 4)` returns `Err(AppError::InvalidInput(_))` and `validate_output_dimensions(4096, 4096, 4)` returns `Ok((16384, 16384))`.
- [ ] **Step 3: Implement `color.rs`**
  - Use `image::ImageReader::new(Cursor::new(bytes)).with_guessed_format()` → `into_decoder()` to read `icc_profile()` and `orientation()`, then decode `DynamicImage`, apply `apply_orientation(orientation)`, extract `rgb` normalized to `f32` `[0.0, 1.0]` and optional `alpha` channel when `color().has_alpha()`.
  - `TileAccumulator` applies separable 1D cosine ramps (`0.5 * (1 - cos(pi * t))`) on interior overlap borders (keeping outer image borders at weight `1.0`) and normalizes by accumulated weight.
  - `encode_png_with_icc` writes RGB8 or RGBA8 with `png::Compression::Fast` and injects `iCCP` chunk (zlib-compressed profile) when `icc_profile` is `Some`.
- [ ] **Step 4: Run tests**
  - Run: `cargo test -p orvian-core upscale::color`
  - Expected: all 4 tests PASS.

---

### Task 2: SPAN Model Registry & SHA-256 Downloader (`orvian-core::upscale::models`)

**Files:**
- Create: `src-tauri/orvian-core/src/upscale/models.rs`
- Modify: `src-tauri/orvian-core/src/upscale/mod.rs`

**Interfaces:**
- Produces:
  - `#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)] pub enum UpscaleScale { X2 = 2, X4 = 4 }` with `from_u8(u8) -> Result<Self, AppError>` and `factor(&self) -> u32`.
  - `pub struct ModelSpec { pub scale: UpscaleScale, pub filename: &'static str, pub url: &'static str, pub expected_bytes: u64, pub sha256: &'static str }`
  - `pub fn model_spec(scale: UpscaleScale) -> &'static ModelSpec`
  - `pub fn verify_sha256(path: &Path, expected_hex: &str) -> Result<bool, AppError>`
  - `pub async fn ensure_model_downloaded<F>(models_dir: &Path, spec: &ModelSpec, http: &reqwest::Client, cancel: &AtomicBool, on_progress: F) -> Result<PathBuf, AppError> where F: Fn(u8) + Send + Sync`

- [ ] **Step 1: Write unit tests in `models.rs` using `wiremock` + `tempfile`**
  - `downloads_and_verifies_valid_model`: serve bytes from `wiremock`, pass matching SHA-256 in custom `ModelSpec`, assert file exists at final path, `.part` is removed, and second call skips network.
  - `rejects_corrupted_sha256_and_cleans_part`: serve bytes with wrong SHA-256, assert `Err(AppError::Io(_))` and neither final file nor `.part` exists.
- [ ] **Step 2: Implement `models.rs`**
  - If target path exists and `verify_sha256` passes, return immediately.
  - Stream response via `bytes_stream()` into `<filename>.part`, hashing incrementally with `Sha256`, reporting `0..=100` progress, checking `cancel.load(Ordering::Relaxed)`, then verify hex digest and atomically `std::fs::rename` (removing `.part` on any error).
- [ ] **Step 3: Run tests**
  - Run: `cargo test -p orvian-core upscale::models`
  - Expected: PASS.

---

### Task 3: ONNX Runtime Engine, Temp Cache & `MediaProxy` Route

**Files:**
- Create: `src-tauri/orvian-core/src/upscale/engine.rs`
- Modify: `src-tauri/orvian-core/src/upscale/mod.rs`
- Modify: `src-tauri/orvian-core/src/proxy/mod.rs` (add `upscale_cache_dir: PathBuf` and `GET /upscaled/{token}` route)

**Interfaces:**
- Consumes: `color::*`, `models::*`
- Produces:
  - `#[derive(Debug, Clone, Serialize)] #[serde(tag = "event", content = "data")] pub enum UpscaleEvent { DownloadingModel { percent: u8 }, Running { tile: usize, total_tiles: usize, percent: u8, backend: String }, Encoding }`
  - `#[derive(Debug, Clone, Serialize)] pub struct UpscaleOutput { pub token: String, pub path: PathBuf, pub width: u32, pub height: u32, pub orig_width: u32, pub orig_height: u32, pub scale: u8, pub backend: String, pub elapsed_ms: u64, pub bytes_len: u64 }`
  - `pub struct Upscaler { ... }` with:
    - `pub fn new(models_dir: PathBuf, cache_dir: PathBuf) -> Self` (cleans old cache dir on startup)
    - `pub fn validate_token(token: &str) -> Result<(), AppError>`
    - `pub fn resolve_cached_path(&self, token: &str) -> Result<PathBuf, AppError>`
    - `pub fn cancel_active(&self)`
    - `pub async fn upscale_bytes<F>(&self, bytes: Vec<u8>, scale: UpscaleScale, on_event: F) -> Result<UpscaleOutput, AppError> where F: Fn(UpscaleEvent) + Send + Sync + 'static`
  - `MediaProxy::start(client: Arc<KDriveClient>, upscale_cache_dir: PathBuf)` and `MediaProxy::url_for_upscaled(&self, token: &str) -> String`.

- [ ] **Step 1: Write unit tests in `engine.rs`**
  - `rejects_invalid_cache_token`: assert `Upscaler::validate_token("../etc/passwd")`, `""`, `"abc"` return `Err(AppError::InvalidInput(_))`, and a 32-char lowercase hex string returns `Ok(())`.
  - `enforces_cache_cap_of_eight_files`: write 10 dummy `.png` files into a temp `upscale_cache` via the pruning helper and assert at most 8 remain.
- [ ] **Step 2: Implement `engine.rs`**
  - `load_session(model_path)`: attempt `Session::builder()?.with_execution_providers([DirectMLExecutionProvider::default().build()])?.commit_from_file(path)` → backend `"GPU (DirectML)"`; on error, fall back to CPU (`intra_threads`) → backend `"CPU"`.
  - Cache loaded `(Session, String)` per `UpscaleScale` behind `Arc<Mutex<HashMap<UpscaleScale, Arc<Mutex<CachedSession>>>>>`.
  - Run `tokio::task::spawn_blocking` for decode → tile loop (checking `cancel` before each tile, running `session.run(ort::inputs![input_tensor])`, blending into `TileAccumulator`, emitting `UpscaleEvent::Running`) → upscale alpha if present (via `image::imageops::resize(..., FilterType::CatmullRom)`) → `UpscaleEvent::Encoding` → `encode_png_with_icc` → write to `cache_dir/<32-hex-token>.png` and prune oldest files beyond 8.
- [ ] **Step 3: Wire `GET /upscaled/{token}` in `src-tauri/orvian-core/src/proxy/mod.rs`**
  - Validate `nonce` and `Upscaler::validate_token(&token)`, stream `cache_dir/<token>.png` with `Content-Type: image/png` and `Cache-Control: private, max-age=3600`.
- [ ] **Step 4: Run tests**
  - Run: `cargo test -p orvian-core`
  - Expected: all `orvian-core` tests PASS.

---

### Task 4: Tauri Commands & Frontend IPC Bindings

**Files:**
- Modify: `src-tauri/src/state.rs` (add `pub upscaler: Arc<Upscaler>`)
- Modify: `src-tauri/src/lib.rs` (init `Upscaler`, pass `upscale_cache_dir` to `MediaProxy::start`, register 4 commands in `generate_handler![]`)
- Modify: `src-tauri/src/commands/mod.rs` (add `upscale_image`, `cancel_upscale`, `save_upscaled_local`, `upload_upscaled_kdrive`)
- Modify: `src/lib/tauri.ts` (add `UpscaleEvent`, `UpscaleResult`, `api.upscaleImage`, `api.cancelUpscale`, `api.saveUpscaledLocal`, `api.uploadUpscaledKdrive`)

**Interfaces:**
- Produces (Tauri commands):
  - `upscale_image(file_id: u64, scale: u8, on_event: Channel<UpscaleEvent>) -> Result<UpscaleResult, AppError>`
  - `cancel_upscale() -> Result<(), AppError>`
  - `save_upscaled_local(token: String, dest_path: String) -> Result<(), AppError>`
  - `upload_upscaled_kdrive(token: String, parent_id: u64, filename: String, transfer_id: String, on_event: Channel<TransferEvent>) -> Result<(), AppError>`

- [ ] **Step 1: Add `Upscaler` to `AppState` and initialize in `src-tauri/src/lib.rs`**
  - `models_dir = data_dir.join("models")`, `upscale_cache_dir = data_dir.join("upscale_cache")`.
- [ ] **Step 2: Implement the 4 commands in `src-tauri/src/commands/mod.rs` and register in `generate_handler![]`**
  - `upscale_image`: fetch raw file bytes from kDrive (`client.fetch_raw_file_bytes(file_id)` — add helper on `KDriveClient` using `/3/drive/{DRIVE_ID}/files/{file_id}/download`), call `state.upscaler.upscale_bytes(...)`, return `UpscaleResult` with `preview_url: state.proxy.url_for_upscaled(&out.token)`.
  - `save_upscaled_local`: validate token via `resolve_cached_path`, copy file to `dest_path`.
  - `upload_upscaled_kdrive`: validate token & sanitize `filename` (no path separators), copy to a temporary directory as `<filename>`, call `state.transfers.upload_paths(transfer_id, vec![staged_path], parent_id, conflict, ...)` and clean up the temporary staging directory afterwards.
- [ ] **Step 3: Add TypeScript types and wrappers in `src/lib/tauri.ts`**
- [ ] **Step 4: Verify Rust compiles cleanly**
  - Run: `cargo check --manifest-path src-tauri/Cargo.toml`
  - Expected: compiles with 0 errors.

---

### Task 5: `ImageViewer` & `QuickLookModal` UI (×2 / ×4, Before/After, Save / Upload)

**Files:**
- Modify: `src/components/ImageViewer.tsx`
- Modify: `src/components/QuickLookModal.tsx`
- Modify: `src/__tests__/overlays.test.tsx` (add upscale UI tests)

**Interfaces:**
- Consumes: `api.upscaleImage`, `api.cancelUpscale`, `api.saveUpscaledLocal`, `api.uploadUpscaledKdrive` from `src/lib/tauri.ts`, `save` from `@tauri-apps/plugin-dialog`.
- `ImageViewerProps` adds optional `fileId?: number`, `parentId?: number | null`, `onUploadedToDrive?: () => void`.

- [ ] **Step 1: Update `ImageViewer.tsx` with SPAN upscale UX**
  - Helper `buildUpscaledFilename(title: string, scale: 2 | 4): string` → strips existing extension and returns `${stem}_${scale}x.png`.
  - Bottom glass control bar:
    - Sparkles button (`IconSparkles` from `@tabler/icons-react`) opening a compact glass popover above the bar with **×2 Rapide** (`SPAN ×2`) and **×4 Ultra** (`SPAN ×4`).
    - During processing: replace button with compact progress indicator (`Modèle 45%` / `×2 · 64% · GPU`) + `IconX` cancel button calling `api.cancelUpscale()`.
    - When upscaled result exists:
      - Show segmented toggle **Original** / **×2 (ou ×4)** switching `activeSrc` between original `src` and `upscaled.preview_url` **without resetting zoom/pan**.
      - Show **Enregistrer** (`IconDeviceFloppy` → `save({ defaultPath: buildUpscaledFilename(...) })` → `api.saveUpscaledLocal`) and **kDrive** (`IconCloudUpload` → `api.uploadUpscaledKdrive` into `parentId`, with subtle feedback `Envoyé` and `onUploadedToDrive?.()`).
    - Reset upscale state cleanly when `src` / `fileId` changes (and cancel any in-flight job on unmount or image switch).
- [ ] **Step 2: Pass `fileId`, `parentId`, and `onUploadedToDrive` from `QuickLookModal.tsx`**
  - `onUploadedToDrive` triggers `void useDriveStore.getState().refreshCurrent()`.
- [ ] **Step 3: Add Vitest tests in `src/__tests__/overlays.test.tsx`**
  - Test opening the upscale popover in `ImageViewer`, triggering `×2`, seeing the Before/After toggle, switching between Original and Enhanced, and verifying Save/Upload buttons appear.
- [ ] **Step 4: Run full frontend + Rust test suites and build**
  - Run: `pnpm test`, `pnpm build`, `cargo test --manifest-path src-tauri/Cargo.toml`
  - Expected: all tests pass, TypeScript + Vite build clean, Rust tests pass.
