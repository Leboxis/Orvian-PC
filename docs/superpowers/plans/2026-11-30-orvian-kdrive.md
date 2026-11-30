# Orvian kDrive Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build Orvian, an installable Windows desktop Infomaniak kDrive client (locked to `drive_id = 871043`) with a Rust core, Tauri v2 shell, default 120 Hz virtualized grid, and deep personalization styled after `precision-product-ui` and `reference-ui.jpg`.

**Architecture:** Rust (`src-tauri/src/lib.rs`) owns authentication (`keyring` Windows Credential Manager), HTTP/2 Infomaniak API calls (`reqwest`), local SQLite WAL stale-while-revalidate caching (`rusqlite`), a custom binary thumbnail protocol (`kdrive-thumb://` with L1 RAM + L2 disk LRU), an ephemeral localhost range proxy for QuickLook media/PDF, and chunked/recursive transfers streamed over `tauri::ipc::Channel`. React 19 + Vite + Tailwind CSS v4 renders the Dark Charcoal `precision-product-ui` interface using `@tabler/icons-react`, Base UI (`@base-ui-components/react`), `motion/react` GPU springs, Zustand stores, and `@tanstack/react-virtual` for strict 120 Hz scrolling.

**Tech Stack:** Rust 1.98+, Tauri v2, `reqwest`, `rusqlite`, `keyring`, `tokio`, `thiserror`, `wiremock` (dev) | Node 24+, `pnpm`, React 19, TypeScript, Vite, Tailwind CSS v4, `motion/react`, `@base-ui-components/react`, `@tanstack/react-virtual`, `@tabler/icons-react`, Zustand, Vitest.

**Spec:** [docs/superpowers/specs/2026-11-30-orvian-kdrive-design.md](../specs/2026-11-30-orvian-kdrive-design.md)  
**Visual Reference:** [docs/superpowers/specs/assets/reference-ui.jpg](../specs/assets/reference-ui.jpg)

## Global Constraints

- Target platform: Windows 10/11 desktop installable via Tauri v2 (NSIS `.exe` / `.msi`).
- `src-tauri/src/lib.rs` owns all Rust application logic; `src-tauri/src/main.rs` is a thin passthrough.
- Target Drive ID is hard-pinned to `871043` across all `/2/drive/871043/...` and `/3/drive/871043/...` endpoints.
- Auth uses an Infomaniak Personal API Token stored in Windows Credential Manager (`keyring` service `orvian-kdrive`, user `api-token`); token is never returned to WebView2 or stored in plaintext.
- Design system uses `precision-product-ui` tokens (`tokens.css` Light + Dark Charcoal; Dark Charcoal `#18181A` default, never `#000000`, `1px` hairlines, concentric radii, `Inter`, `tabular-nums`, pastel badges).
- Icons use `@tabler/icons-react` exclusively (`stroke={1.75}` outline; `filled` variants for active nav, favorites, and colored pinned folders). Never install or mix Lucide.
- UI primitives come only from Free/Freemium `ui-vault` libraries (`@base-ui-components/react`, MIT).
- Scope locks: Trash is basic (view + move to trash only), Categories are basic (filter + assign/unassign existing categories only), Share links & permissions are NEVER included.
- 120 Hz budget (≤ 8.33 ms/frame): virtualized grid, binary `kdrive-thumb://` (no base64 IPC), memoized cards, CSS-variable density resizing, GPU-only animations (`transform`, `opacity`).

## Review Focus

1. **Expired/Revoked Token mid-session (`HTTP 401`)**: Any kDrive API call returning `401` must emit an `auth-required` event and surface the Token Onboarding modal without crashing or looping retries. *(Pinned in Task 2 & Task 6)*
2. **Asynchronous Infomaniak responses (`result: "asynchronous"`)**: Bulk archive builds or heavy moves returning `asynchronous` must poll `GET /1/async/tasks/{task_uuid}` until `executed` or `failed` with a bounded timeout instead of failing deserialization. *(Pinned in Task 2)*
3. **Loopback QuickLook proxy security & range headers**: Requests to `127.0.0.1:<port>` without the exact per-session nonce must return `403 Forbidden`, and `Range` headers must pass through cleanly for `206 Partial Content` scrubbing. *(Pinned in Task 4)*
4. **Oversized or unreadable QuickLook text/code files (> 2 MiB)**: Opening QuickLook on a text/code file larger than 2 MiB must short-circuit before reading the body into memory and display a clear size notice + "Télécharger" action. *(Pinned in Task 8)*
5. **Recursive folder upload with nested empty folders & filename collisions**: Dropping a folder tree containing empty subfolders and colliding filenames must create empty folders remotely, apply the configured static `conflict` policy (`rename`/`version`/`error`), and support mid-transfer cancellation cleanly. *(Pinned in Task 5)*

---

## File Structure

```text
src-tauri/
  Cargo.toml                    # Rust deps (tauri 2, reqwest, rusqlite, keyring, tokio, etc.)
  tauri.conf.json               # Window config, CSP (kdrive-thumb:, 127.0.0.1), NSIS/MSI bundle
  capabilities/default.json     # Tauri v2 explicit permissions
  build.rs                      # tauri_build::build()
  src/
    main.rs                     # Thin passthrough -> orvian_lib::run()
    lib.rs                      # Builder setup, state, kdrive-thumb:// protocol, generate_handler!
    error.rs                    # AppError enum (thiserror + Serialize)
    auth.rs                     # Windows Credential Manager token get/set/delete
    state.rs                    # AppState holding API client, DB, thumb cache, proxy, transfers
    api/
      mod.rs
      models.rs                 # Verified Infomaniak OpenAPI v2/v3 serde structs & Envelope
      client.rs                 # reqwest HTTP/2 client, DRIVE_ID=871043, async task poller
    cache/
      mod.rs
      db.rs                     # rusqlite WAL init, migrations, SWR file/pref/space queries
    thumbs/
      mod.rs                    # L1 RAM LRU + L2 disk LRU + semaphore + in-flight dedup
    proxy/
      mod.rs                    # 127.0.0.1:0 loopback range proxy with per-session nonce
    transfers/
      mod.rs                    # Small/chunked upload, recursive folder walk, zip/file download, bulk ops
    commands/
      mod.rs                    # All #[tauri::command] IPC handlers
src/
  main.tsx                      # React 19 root mount
  App.tsx                       # Shell layout, global shortcuts, theme sync, overlays
  styles/
    tokens.css                  # Copied precision-product-ui Light/Dark tokens + Tailwind v4 @theme
    app.css                     # Base layout, 120 Hz helpers, scrollbars, prefers-reduced-motion
  lib/
    tauri.ts                    # Typed invoke(), Channel, listen() wrappers + TS domain types
    format.ts                   # Tabular size/date formatters & file extension helpers
  stores/
    driveStore.ts               # Current view, folder stack, items, selection, sort, search
    prefsStore.ts               # Theme, accent, grid density, metadata toggles, spaces, shortcuts
  components/
    TokenOnboardingModal.tsx    # First-run / 401 token setup modal
    Sidebar.tsx                 # Collapsible 224px/64px sidebar matching reference-ui.jpg
    Topbar.tsx                  # 56px breadcrumb + density slider + Grid/List toggle + refresh
    SubHeaderBar.tsx            # Sort pill + continuous 1px hairline divider
    FileCard.tsx                # React.memo card (16:10 thumb or colored IconFolderFilled)
    FileGrid.tsx                # @tanstack/react-virtual 120 Hz grid + lasso + DnD
    FileList.tsx                # Virtualized compact 44px list view toggle
    ContextMenu.tsx             # Base UI context menu (no share actions)
    CommandDock.tsx             # Bottom recessed search/command dock + Ctrl+K palette
    QuickLookModal.tsx          # Spacebar modal (image, PDF, video/audio proxy, <=2MiB text)
    TransferPill.tsx            # Floating Channel-driven upload/download progress pill
    PersonalizeDrawer.tsx       # Theme, accent, grid, metadata, spaces, cache, shortcuts
```

---

### Task 1: Project Scaffold, Tauri v2 Config & Precision Product UI Tokens

**Files:**
- Create: `package.json`, `vite.config.ts`, `tsconfig.json`, `index.html`, `vitest.config.ts`
- Create: `src/styles/tokens.css`, `src/styles/app.css`, `src/main.tsx`, `src/App.tsx`
- Create: `src-tauri/Cargo.toml`, `src-tauri/build.rs`, `src-tauri/tauri.conf.json`, `src-tauri/capabilities/default.json`, `src-tauri/src/main.rs`, `src-tauri/src/lib.rs`
- Test: `src/__tests__/smoke.test.tsx`

**Interfaces:**
- Produces: runnable Vite + Tailwind v4 + React 19 + Vitest workspace; compilable `orvian_lib::run()` Tauri v2 crate with CSP allowing `kdrive-thumb:` and `http://127.0.0.1:*`.

- [ ] **Step 1: Initialize git repo and frontend package manifest**

Run `git init` (if not already a git repo) and create `package.json` with scripts (`dev`, `build`, `test`, `tauri`) and dependencies: `react`, `react-dom`, `@tauri-apps/api`, `@tauri-apps/plugin-dialog`, `@tauri-apps/plugin-opener`, `@tabler/icons-react`, `@base-ui-components/react`, `@tanstack/react-virtual`, `motion`, `zustand`; devDependencies: `typescript`, `vite`, `@vitejs/plugin-react`, `tailwindcss`, `@tailwindcss/vite`, `@tauri-apps/cli`, `vitest`, `@testing-library/react`, `@testing-library/jest-dom`, `jsdom`.

- [ ] **Step 2: Configure Vite, TypeScript, Vitest, and `index.html`**

Create `vite.config.ts` (port `5173`, `strictPort: true`, Tailwind v4 plugin + React plugin), `tsconfig.json` (`strict: true`, `@/*` alias to `src/*`), `vitest.config.ts` (`jsdom` environment), and `index.html` loading `Inter` and defaulting `<html class="dark" data-theme="dark">`.

- [ ] **Step 3: Inject `precision-product-ui` tokens and minimal shell**

Copy `C:\Users\KEDI-ADMIN\.gemini\config\skills\precision-product-ui\tokens.css` verbatim into `src/styles/tokens.css`. Create `src/styles/app.css` importing `tailwindcss` and `./tokens.css`, defining `--grid-card-min: 200px`, custom thin scrollbars, and `tabular-nums` utility. Create minimal `src/main.tsx` and `src/App.tsx` rendering the Dark Charcoal shell (`bg-canvas text-ink`).

- [ ] **Step 4: Create Tauri v2 Rust scaffold**

Create `src-tauri/Cargo.toml` (`lib` name `orvian_lib`, `crate-type = ["staticlib", "cdylib", "rlib"]`, deps: `tauri = "2"`, `tauri-plugin-dialog = "2"`, `tauri-plugin-opener = "2"`, `serde`, `serde_json`, `thiserror`, `tokio` with `full`, `reqwest` with `json,stream,gzip,brotli,http2`, `rusqlite` with `bundled`, `keyring`, `lru`, `rand`, `walkdir`, `http`, `axum`; dev-deps: `wiremock`, `tempfile`), `build.rs`, `tauri.conf.json` (`productName: "Orvian"`, `identifier: "com.orvian.kdrive"`, `devUrl: "http://localhost:5173"`, `frontendDist: "../dist"`, `beforeDevCommand: "pnpm dev"`, `beforeBuildCommand: "pnpm build"`, CSP `"default-src 'self'; img-src 'self' data: blob: kdrive-thumb: https://*.infomaniak.com; media-src 'self' http://127.0.0.1:*; frame-src 'self' http://127.0.0.1:*; style-src 'self' 'unsafe-inline'"`, bundle targets `["nsis", "msi"]`), `capabilities/default.json` (`core:default`, `dialog:default`, `opener:default`), thin `src-tauri/src/main.rs`, and `src-tauri/src/lib.rs`.

- [ ] **Step 5: Write smoke test and verify both toolchains**

Create `src/__tests__/smoke.test.tsx` asserting `<App />` renders without throwing and applies dark theme canvas.
Run: `pnpm install && pnpm test && cargo check --manifest-path src-tauri/Cargo.toml`
Expected: Vitest PASS (1 test) and `cargo check` exits 0 with 0 errors.

- [ ] **Step 6: Commit**

```bash
git add .
git commit -m "chore: scaffold Orvian Tauri v2 + React 19 + precision-product-ui tokens"
```

---

### Task 2: Rust Auth (Windows Credential Manager) & Infomaniak kDrive API Client

**Files:**
- Create: `src-tauri/src/error.rs`
- Create: `src-tauri/src/auth.rs`
- Create: `src-tauri/src/api/mod.rs`, `src-tauri/src/api/models.rs`, `src-tauri/src/api/client.rs`

**Interfaces:**
- Produces:
  - `AppError` (`AuthRequired`, `Api { code, description, status }`, `Network(String)`, `Io(String)`, `Db(String)`, `Cancelled`, `InvalidInput(String)`) implementing `Serialize`.
  - `auth::get_token() -> Result<Option<String>, AppError>`, `auth::set_token(token: &str) -> Result<(), AppError>`, `auth::delete_token() -> Result<(), AppError>`.
  - `pub const DRIVE_ID: u64 = 871043;`
  - `KDriveClient::new(base_url: String, token: Option<String>) -> Result<Self, AppError>` + `set_token(&self, token: Option<String>)`.
  - Verified API methods: `get_profile()`, `get_drive_info()`, `list_directory(dir_id, cursor, limit, order_by, order_dir)`, `get_file(file_id)`, `list_recents(cursor, limit)`, `list_favorites(cursor, limit)`, `list_shared_with_me(cursor, limit)`, `list_categories()`, `list_category_files(cat_id, cursor, limit)`, `list_trash(cursor, limit)`, `search_files(query, scope, cursor, limit)`, `list_activities(cursor, limit)`, `create_directory(parent_id, name)`, `rename_file(file_id, name)`, `move_file(file_id, dest_dir_id, conflict)`, `copy_file(file_id, dest_dir_id)`, `duplicate_file(file_id)`, `trash_file(file_id)`, `set_favorite(file_id, favorite)`, `set_file_category(file_id, cat_id, assign)`, `build_archive(file_ids)`, `fetch_thumbnail(file_id, w, h)`, `fetch_preview(file_id)`, `poll_async_task(task_uuid)`.

- [ ] **Step 1: Write failing unit tests in `src-tauri/src/api/client.rs` (`#[cfg(test)]`)**

Using `wiremock::MockServer`, write tests for:
1. `test_envelope_success_and_cursor_pagination`: mocks `GET /3/drive/871043/files/1/files` returning `{ "result": "success", "data": [...], "cursor": "abc", "has_more": true }` and asserts parsed `FileItem` fields (`id`, `name`, `type`, `size`, `has_thumbnail`, `is_favorite`, `categories`) and cursor.
2. `test_http_401_maps_to_auth_required`: mocks `401` on `GET /2/drive/871043` and asserts `Err(AppError::AuthRequired)` *(Review Focus #1)*.
3. `test_async_envelope_polls_until_executed`: mocks `POST /3/drive/871043/files/archives` returning `{ "result": "asynchronous", "data": { "uuid": "t-1" } }` and `GET /1/async/tasks/t-1` returning `running` then `executed`, asserting resolved payload *(Review Focus #2)*.
4. `test_api_error_envelope_preserves_code_and_description`: mocks `422` `{ "result": "error", "error": { "code": "object_not_found", "description": "Missing" } }` and asserts `AppError::Api`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test --manifest-path src-tauri/Cargo.toml api::client`
Expected: FAIL (modules not defined).

- [ ] **Step 3: Implement `error.rs`, `auth.rs`, `api/models.rs`, and `api/client.rs`**

- `auth.rs` wraps `keyring::Entry::new("orvian-kdrive", "api-token")` (handling `keyring::Error::NoEntry` as `Ok(None)`).
- `api/models.rs` defines exact OpenAPI structs (`UserProfile`, `DriveInfo`, `Category`, `FileItem`, `PagedFiles`, `AsyncTask`, `ApiEnvelope<T>`).
- `api/client.rs` uses a shared `reqwest::Client` (HTTP/2, gzip/brotli, `RwLock<Option<String>>` for live token updates), injects `Authorization: Bearer <token>`, pins `DRIVE_ID = 871043`, polls `/1/async/tasks/{uuid}` with exponential backoff up to 60s on `result == "asynchronous"`, and intentionally omits all share-link endpoints.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cargo test --manifest-path src-tauri/Cargo.toml api::client`
Expected: PASS (4/4 tests).

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/error.rs src-tauri/src/auth.rs src-tauri/src/api/
git commit -m "feat(rust): add Windows Credential Manager auth and Infomaniak kDrive API client"
```

---

### Task 3: Rust SQLite WAL Cache & Stale-While-Revalidate Sync

**Files:**
- Create: `src-tauri/src/cache/mod.rs`, `src-tauri/src/cache/db.rs`

**Interfaces:**
- Consumes: `api::models::{FileItem, Category}`, `AppError`.
- Produces:
  - `PinnedSpace { folder_id: u64, label: String, color: String, sort_order: i32 }`
  - `UserPreferences` (theme, accent, card_width, card_aspect, show_size, show_date, show_categories, show_extension, default_view, double_click_action, conflict_policy, download_dir, thumb_cache_mb, shortcuts_json)
  - `CacheDb::open(path: &Path) -> Result<Self, AppError>` and `CacheDb::open_in_memory() -> Result<Self, AppError>`
  - Methods: `upsert_directory_files(parent_id, items, replace_parent: bool)`, `get_directory_files(parent_id, order_by, desc)`, `remove_files(ids: &[u64])`, `update_file_favorite(file_id, fav)`, `update_file_categories(file_id, cat_ids)`, `upsert_categories(cats)`, `get_categories()`, `get_pinned_spaces()`, `save_pinned_spaces(spaces)`, `get_preferences()`, `save_preferences(prefs)`, `get_activity_cursor()`, `set_activity_cursor(cursor)`.

- [ ] **Step 1: Write failing unit tests in `src-tauri/src/cache/db.rs`**

Using `CacheDb::open_in_memory()`, test:
1. `test_swr_directory_upsert_and_stale_pruning`: inserts 3 items for `parent_id = 1`, then replaces with 2 items (`replace_parent = true`) and asserts the deleted item is pruned while remaining items preserve metadata.
2. `test_pinned_spaces_and_preferences_roundtrip`: saves custom `UserPreferences` (accent `#389BFF`, `card_width: 240`, `conflict_policy: "rename"`) and `PinnedSpace` list, reads back and asserts equality.
3. `test_partial_failure_reconciliation`: removes a subset of IDs after partial multi-select deletion and verifies untouched rows remain intact.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test --manifest-path src-tauri/Cargo.toml cache::db`
Expected: FAIL.

- [ ] **Step 3: Implement `cache/db.rs`**

Initialize SQLite with `PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;`. Create tables `files`, `categories`, `directory_cursors`, `pinned_spaces`, `preferences`, `meta` with index `idx_files_parent ON files(parent_id)`. Wrap all multi-row writes in explicit transactions.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cargo test --manifest-path src-tauri/Cargo.toml cache::db`
Expected: PASS (3/3 tests).

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/cache/
git commit -m "feat(rust): add SQLite WAL cache for files, categories, spaces, and preferences"
```

---

### Task 4: Binary Thumbnail Protocol (`kdrive-thumb://`) & Localhost QuickLook Media Proxy

**Files:**
- Create: `src-tauri/src/thumbs/mod.rs`
- Create: `src-tauri/src/proxy/mod.rs`

**Interfaces:**
- Consumes: `api::client::KDriveClient`, `AppError`.
- Produces:
  - `ThumbCache::new(disk_dir: PathBuf, max_disk_bytes: u64, client: Arc<KDriveClient>) -> Self`
  - `ThumbCache::get_or_fetch(&self, file_id: u64, width: u32, height: u32) -> Result<(Vec<u8>, String), AppError>` (returns bytes + content-type)
  - `ThumbCache::clear(&self) -> Result<u64, AppError>` & `ThumbCache::disk_usage_bytes(&self) -> u64` & `ThumbCache::set_max_disk_bytes(&self, bytes: u64)`
  - `MediaProxy::start(client: Arc<KDriveClient>) -> Result<Self, AppError>`
  - `MediaProxy::url_for_file(&self, file_id: u64, mode: &str) -> String` (returns `http://127.0.0.1:<port>/media/{file_id}?mode={mode}&nonce={nonce}`)

- [ ] **Step 1: Write failing unit tests for both modules**

- In `thumbs/mod.rs`:
  1. `test_thumb_l1_l2_cache_and_dedup`: with `wiremock` returning PNG bytes once (`expect(1)`), fire 4 concurrent `get_or_fetch(42, 360, 240)` calls and assert all 4 succeed while upstream is hit exactly once, and a second cold `ThumbCache` pointing to the same `tempdir` hits L2 disk with 0 network calls.
  2. `test_thumb_disk_eviction_respects_cap`: set cap to 100 bytes, insert two 70-byte entries, assert disk usage stays ≤ 100 bytes.
- In `proxy/mod.rs`:
  1. `test_proxy_rejects_missing_or_wrong_nonce_with_403` *(Review Focus #3)*.
  2. `test_proxy_forwards_range_header_and_streams_206` *(Review Focus #3)*: mock upstream `/2/drive/871043/files/99/download` verifying `Authorization: Bearer ...` and `Range: bytes=0-9` are forwarded and returning `206 Partial Content`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test --manifest-path src-tauri/Cargo.toml thumbs proxy`
Expected: FAIL.

- [ ] **Step 3: Implement `thumbs/mod.rs` and `proxy/mod.rs`**

- `thumbs/mod.rs`: `Mutex<LruCache<ThumbKey, (Vec<u8>, String)>>` (64 MiB byte budget), disk store in `disk_dir` with mtime-based LRU eviction, `Arc<Semaphore>` (6 permits), and `Mutex<HashMap<ThumbKey, Arc<tokio::sync::Notify>>>` (or `OnceCell` broadcast) for in-flight deduplication.
- `proxy/mod.rs`: `axum` router bound to `127.0.0.1:0`, validates 32-byte random hex `nonce` query param (`403` on mismatch), streams upstream `reqwest` response (`200`/`206`, preserving `Content-Type`, `Content-Length`, `Content-Range`, `Accept-Ranges`) without buffering whole videos in RAM.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cargo test --manifest-path src-tauri/Cargo.toml thumbs proxy`
Expected: PASS (4/4 tests).

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/thumbs/ src-tauri/src/proxy/
git commit -m "feat(rust): add 2-tier binary thumbnail cache and authenticated localhost media proxy"
```

---

### Task 5: Rust Transfer Manager & Tauri Commands Wiring

**Files:**
- Create: `src-tauri/src/transfers/mod.rs`
- Create: `src-tauri/src/state.rs`
- Create: `src-tauri/src/commands/mod.rs`
- Modify: `src-tauri/src/lib.rs`

**Interfaces:**
- Consumes: `auth`, `api::client::KDriveClient`, `cache::db::CacheDb`, `thumbs::ThumbCache`, `proxy::MediaProxy`.
- Produces:
  - `TransferEvent` (`Started`, `Progress { id, name, loaded, total, kind }`, `Completed { id, saved_path }`, `Failed { id, error }`, `Cancelled { id }`).
  - `TransferManager` supporting `upload_paths(paths: Vec<PathBuf>, dest_dir_id: u64, conflict: String, on_event: Channel<TransferEvent>)`, `download_items(file_ids: Vec<u64>, dest_dir: PathBuf, on_event: Channel<TransferEvent>)`, `cancel(transfer_id: String)`.
  - All Tauri IPC commands registered in `tauri::generate_handler![]`:
    - Auth: `auth_status`, `auth_save_token`, `auth_clear_token`
    - Navigation & Read: `get_profile`, `get_drive_info`, `list_folder`, `list_special_view`, `search_files`, `list_categories`, `get_quicklook_info`, `read_text_preview` (enforces 2 MiB hard limit)
    - Mutations: `create_folder`, `rename_item`, `move_items`, `copy_items`, `duplicate_item`, `trash_items`, `toggle_favorite`, `set_item_category`
    - Transfers & Open: `upload_local_paths`, `download_items`, `download_and_open`, `cancel_transfer`
    - Personalization & Cache: `get_preferences`, `save_preferences`, `get_pinned_spaces`, `save_pinned_spaces`, `get_cache_stats`, `clear_thumb_cache`

- [ ] **Step 1: Write failing unit tests in `src-tauri/src/transfers/mod.rs`**

1. `test_walk_folder_tree_includes_empty_dirs_bfs_order`: creates temp dir `root/empty_sub` + `root/sub/a.txt`, asserts planner produces directories in parent-before-child order including `empty_sub` *(Review Focus #5)*.
2. `test_upload_selects_direct_under_10mib_and_session_over_10mib`: verifies threshold selection (`10 * 1024 * 1024`) and that static `conflict` policy (`rename`) is forwarded *(Review Focus #5)*.
3. `test_cancel_token_aborts_active_transfer`: cancels an in-flight transfer handle and asserts `AppError::Cancelled` *(Review Focus #5)*.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test --manifest-path src-tauri/Cargo.toml transfers`
Expected: FAIL.

- [ ] **Step 3: Implement `transfers/mod.rs`, `state.rs`, `commands/mod.rs`, and wire `lib.rs`**

- `transfers/mod.rs`: `walkdir` tree planner, direct `/3/drive/871043/upload` (≤ 10 MiB) vs `/3/drive/871043/upload/session/{start,chunk,finish}` (> 10 MiB, 4 MiB chunks), single-file streaming download vs `POST /3/drive/871043/files/archives` `.zip` for folders/multi-select, `CancellationToken` map, throttled `Channel` updates (≤ 16 ms / ~60–120 Hz).
- `commands/mod.rs`: every command returns `Result<T, AppError>`; on `AppError::AuthRequired`, emit `"auth-required"` via `app.emit(...)`; `list_folder` implements SWR (returns SQLite rows immediately when cached, spawns background refresh emitting `"folder-updated"` only on diff); `read_text_preview` checks `file.size <= 2 * 1024 * 1024` before downloading.
- `lib.rs`: initializes `CacheDb` in `app.path().app_local_data_dir()`, `KDriveClient`, `ThumbCache`, `MediaProxy`, `TransferManager`, registers `kdrive-thumb` asynchronous URI scheme protocol, plugins (`dialog`, `opener`), and `generate_handler![]`.

- [ ] **Step 4: Run full Rust test suite**

Run: `cargo test --manifest-path src-tauri/Cargo.toml`
Expected: PASS (all unit tests across `api`, `cache`, `thumbs`, `proxy`, `transfers`).

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/
git commit -m "feat(rust): implement transfer manager, IPC commands, and kdrive-thumb protocol"
```

---

### Task 6: Frontend Shell, Sidebar (`reference-ui.jpg`), Token Onboarding & Stores

**Files:**
- Create: `src/lib/tauri.ts`, `src/lib/format.ts`
- Create: `src/stores/driveStore.ts`, `src/stores/prefsStore.ts`
- Create: `src/components/TokenOnboardingModal.tsx`
- Create: `src/components/Sidebar.tsx`, `src/components/Topbar.tsx`, `src/components/SubHeaderBar.tsx`
- Modify: `src/App.tsx`
- Test: `src/__tests__/shell.test.tsx`

**Interfaces:**
- Consumes: all Rust IPC commands from Task 5 via `src/lib/tauri.ts`.
- Produces: `useDriveStore`, `usePrefsStore`, full app shell matching `reference-ui.jpg` (collapsible 224px/64px sidebar, 56px topbar, `Modifié ⌄ ────────` sub-header, Token Onboarding modal triggered on missing token or `auth-required` event).

- [ ] **Step 1: Write failing tests in `src/__tests__/shell.test.tsx`**

Mock `@tauri-apps/api/core` and `@tauri-apps/api/event`:
1. `renders token onboarding when unauthenticated and unlocks shell after valid save` *(Review Focus #1)*.
2. `opens token onboarding when auth-required event is emitted mid-session` *(Review Focus #1)*.
3. `sidebar collapses between 224px and 64px and renders colored pinned spaces with Tabler icons`.
4. `formatBytes and formatRelativeDate output clean strings for tabular-nums display`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm test src/__tests__/shell.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement `tauri.ts`, `format.ts`, stores, and shell components**

- `Sidebar.tsx`: faithful to `reference-ui.jpg` — `#161618` surface, `1px` right hairline, rounded-square accent brand mark + **Orvian** (`871043`) + `IconLayoutSidebarLeftCollapse`, active pill (`#26272B`, `rounded-[10px]`) with white `IconHomeFilled`, inactive outline Tabler items (`IconClock` Récents, `IconStar` Favoris, `IconUsers` Partagés, `IconTag` Catégories, `IconTrash` Corbeille) with `tabular-nums` count pill, `+ Nouveau dossier` / `+ Importer`, `ESPACES` section with colored `IconFolderFilled` items, bottom `#1E1F22` `1px` storage/cache card (`.stripe-vivid-blue` progress bar), bottom profile bar (`avatar` + `display_name` + `Personnaliser` pill).
- `Topbar.tsx` (`56px`, `1px` bottom hairline): interactive breadcrumb (`IconHome` `Mon Drive / ...`), continuous density slider (updates `--grid-card-min` CSS var directly), Grid/List segmented control (`motion/react` `layoutId` spring `stiffness: 500, damping: 35`), refresh button.
- `SubHeaderBar.tsx`: sort pill (`Modifié ⌄` using Base UI Menu) + continuous `1px` horizontal hairline.

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm test src/__tests__/shell.test.tsx`
Expected: PASS (4/4 tests).

- [ ] **Step 5: Commit**

```bash
git add src/
git commit -m "feat(ui): build precision-product-ui shell, sidebar, topbar, stores, and token onboarding"
```

---

### Task 7: 120 Hz Virtualized Grid & List Views, Selection, Drag & Drop & Context Menu

**Files:**
- Create: `src/components/FileCard.tsx`, `src/components/FileGrid.tsx`, `src/components/FileList.tsx`, `src/components/ContextMenu.tsx`
- Modify: `src/App.tsx`
- Test: `src/__tests__/grid.test.tsx`

**Interfaces:**
- Consumes: `useDriveStore`, `usePrefsStore`, `src/lib/tauri.ts`.
- Produces: Default 120 Hz virtualized `FileGrid`, `FileList`, `ContextMenu` (Base UI, basic Trash & basic Category assignment, strictly zero share actions), keyboard navigation, marquee lasso, and drag & drop upload/move.

- [ ] **Step 1: Write failing tests in `src/__tests__/grid.test.tsx`**

1. `FileCard is memoized and uses kdrive-thumb:// URL without base64`.
2. `Arrow keys move focus, Space opens QuickLook, Enter opens folder, Backspace goes up`.
3. `ContextMenu exposes basic actions (QuickLook, Download, Rename, Move, Duplicate, Favorite, Assign Category, Pin to Spaces, Move to Trash) and NEVER renders share link actions`.
4. `Density slider updates --grid-card-min CSS variable on grid container`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm test src/__tests__/grid.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement `FileCard.tsx`, `FileGrid.tsx`, `FileList.tsx`, `ContextMenu.tsx`**

- `FileCard.tsx`: `React.memo` with primitive props only; `#222327` `rounded-[14px]` `1px solid var(--border-subtle)`; `16:10` (or `1:1`) preview box with `<img src="kdrive-thumb://localhost/${id}?w=360&h=240" loading="lazy" decoding="async" />` or colored `IconFolderFilled` / file-type Tabler icon; `active:scale-[0.98]` tactile press (`90ms`), hover tint (`120ms`); optional `tabular-nums` size/date & pastel category pills.
- `FileGrid.tsx`: `@tanstack/react-virtual` row virtualizer (`overscan: 2`), `ResizeObserver` computing columns from `--grid-card-min`, Ctrl/Shift multi-select + pointer marquee lasso, Tauri v2 `onDragDropEvent` for Windows Explorer file/folder uploads and HTML5 drag onto folder cards to move.
- `FileList.tsx`: virtualized `44px` rows (`precision-product-ui` table density).
- `ContextMenu.tsx`: `@base-ui-components/react` Menu (`stiffness: 420, damping: 32` mount), with category assignment submenu (existing categories only) and basic trash action; no share actions anywhere.

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm test src/__tests__/grid.test.tsx`
Expected: PASS (4/4 tests).

- [ ] **Step 5: Commit**

```bash
git add src/
git commit -m "feat(ui): add 120Hz virtualized file grid, list view, selection, DnD, and Base UI context menu"
```

---

### Task 8: QuickLook Overlay (`Space`), Bottom Command Dock (`Ctrl+K`) & Transfer Pill

**Files:**
- Create: `src/components/QuickLookModal.tsx`, `src/components/CommandDock.tsx`, `src/components/TransferPill.tsx`
- Modify: `src/App.tsx`
- Test: `src/__tests__/overlays.test.tsx`

**Interfaces:**
- Consumes: `useDriveStore`, `src/lib/tauri.ts` (`getQuicklookInfo`, `readTextPreview`, `searchFiles`, `uploadLocalPaths`, `downloadItems`, `cancelTransfer`).
- Produces: QuickLook modal (`Space`), bottom recessed search/command dock (`Ctrl+K`) matching `reference-ui.jpg`, and live `Channel`-driven `TransferPill`.

- [ ] **Step 1: Write failing tests in `src/__tests__/overlays.test.tsx`**

1. `QuickLookModal renders image/video/pdf proxy URLs and steps siblings with ArrowLeft/ArrowRight`.
2. `QuickLookModal blocks text/code preview > 2 MiB and displays size notice with Télécharger button` *(Review Focus #4)*.
3. `CommandDock filters current folder live and triggers remote kDrive search on Enter or Ctrl+K`.
4. `TransferPill renders live tabular-nums progress from Channel events and calls cancel_transfer on X click`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm test src/__tests__/overlays.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement `QuickLookModal.tsx`, `CommandDock.tsx`, and `TransferPill.tsx`**

- `QuickLookModal.tsx`: `motion/react` spring (`stiffness: 420, damping: 32`), renders image (`preview` URL), native WebView2 `<iframe src={proxyUrl}>` for PDF, `<video controls>`/`<audio controls>` via `proxyUrl` (`206` seeking), and syntax-highlighted text/code for files ≤ 2 MiB (showing size notice + "Télécharger" button when > 2 MiB).
- `CommandDock.tsx`: recessed bottom bar (`#1E1F23`, `1px solid var(--border-default)`, `rounded-[14px]`) matching the bottom composer aesthetic in `reference-ui.jpg`, with `Rechercher dans Orvian... (Ctrl+K)` input, instant local filter + remote `/search` popover, and `+ Importer` / `+ Dossier` quick chips.
- `TransferPill.tsx`: compact floating pill showing active transfer count, `tabular-nums` % & MB/s, and cancel button.

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm test src/__tests__/overlays.test.tsx`
Expected: PASS (4/4 tests).

- [ ] **Step 5: Commit**

```bash
git add src/
git commit -m "feat(ui): add QuickLook modal, bottom command dock, and live transfer pill"
```

---

### Task 9: Personalization Drawer (`Personnaliser`) & Windows NSIS/MSI Verification

**Files:**
- Create: `src/components/PersonalizeDrawer.tsx`
- Modify: `src/App.tsx`
- Test: `src/__tests__/personalize.test.tsx`

**Interfaces:**
- Consumes: `usePrefsStore`, `src/lib/tauri.ts` (`savePreferences`, `savePinnedSpaces`, `getCacheStats`, `clearThumbCache`).
- Produces: Complete `Personnaliser` slide-over drawer + verified Windows installer build.

- [ ] **Step 1: Write failing tests in `src/__tests__/personalize.test.tsx`**

1. `toggling Light/Dark theme applies .theme-transition and updates data-theme attribute`.
2. `changing accent color, card aspect ratio, metadata toggles, and conflict policy persists via save_preferences`.
3. `clicking Vider le cache calls clear_thumb_cache and updates displayed disk usage`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm test src/__tests__/personalize.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement `PersonalizeDrawer.tsx` and wire into `App.tsx`**

Slide-over drawer (`#1E1F22`, `1px` left hairline, Base UI controls) covering all spec controls: Theme (Dark Charcoal / Light / System with `220ms` cross-fade), 5 surgical accents + custom hex, Grid card width (`140px`–`300px`) & aspect ratio (`16:10` / `1:1`), metadata toggles (size, date, category pills, extension badge), Pinned Spaces manager (reorder + color), Double-click behavior (QuickLook vs one-way Download & Open), Upload conflict policy (`rename` / `version` / `error`), Download directory picker (`tauri-plugin-dialog`), Thumbnail cache cap (`256 MiB` – `4 GiB`) + "Vider le cache", and keyboard shortcut rebinding.

- [ ] **Step 4: Run full verification suite & Windows build**

Run:
```bash
pnpm test
cargo test --manifest-path src-tauri/Cargo.toml
pnpm build
pnpm tauri build --bundles nsis
```
Expected: All Vitest + Cargo tests PASS, TypeScript/Vite build succeeds with 0 errors, and NSIS Windows installer `.exe` is produced in `src-tauri/target/release/bundle/nsis/`.

- [ ] **Step 5: Commit**

```bash
git add src/ src-tauri/
git commit -m "feat: add Personalize drawer and verify Windows NSIS bundle build"
```
