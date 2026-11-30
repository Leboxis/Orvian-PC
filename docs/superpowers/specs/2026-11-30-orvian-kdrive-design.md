# Orvian — Design Specification (Windows kDrive Client)

Date: 2026-11-30  
Status: Ready for approval  
Target Drive ID: `871043` (Infomaniak kDrive)  
Visual Reference: [reference-ui.jpg](assets/reference-ui.jpg)

---

## 1. Intent & Why

Orvian is a personal, installable Windows desktop client for Infomaniak kDrive (`drive_id = 871043`). It exists to replace the sluggish, generic feel of the official kDrive web and desktop clients with an interface that is:

- **Personal & deeply customizable** (dark charcoal default with optional light mode, continuous grid density, surgical accent colors, pinned folder spaces with custom colors, visible metadata toggles, shortcuts).
- **Visually aligned with `precision-product-ui`** and the user's reference layout ([reference-ui.jpg](assets/reference-ui.jpg)) — deep charcoal neutral surfaces, `1px` low-opacity hairlines, concentric radii, `tabular-nums`, pastel semantic badges, zero AI slop.
- **Strictly 120 Hz fluid** (≤ 8.33 ms frame budget) with a **grid view by default** for browsing files and folders instantly.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals (v1)
- Installable Windows desktop application (MSI / NSIS via Tauri v2) powered by a native Rust core.
- Instant folder browsing backed by a cloud-first architecture + local Rust SQLite WAL index and 2-tier thumbnail cache.
- Default virtualized **grid view** (with quick toggle to list view) holding 120 fps on folders with thousands of items.
- Faithful dark charcoal visual design matching [reference-ui.jpg](assets/reference-ui.jpg) (`precision-product-ui` tokens + `@tabler/icons-react` exclusively + Free/Freemium `ui-vault` primitives).
- Daily personal kDrive operations: browse, search (`Ctrl+K` & bottom dock), QuickLook preview (`Space`), drag & drop file & recursive folder chunked upload, single/bulk download, create folder, rename, move, duplicate, favorite, basic category filtering & assignment, and basic trash (view trash + move to trash).
- Rich personalization panel persisted locally in SQLite.

### Non-Goals (explicitly out of v1 / never)
- **Share links & access sharing (NEVER)**: No share link creation/editing/deletion, no public link management, and no user/team permission UI. Permanently excluded by user decision.
- **Local bidirectional folder sync** or Windows Explorer virtual drive (`K:\`) mounting. "Download & Open in Windows" is strictly **one-way** (download to configured folder + OS launch; local edits are never watched or synced back).
- **Advanced Trash management in v1**: No restore, permanent delete, or empty trash in v1 (basic view + move to trash only).
- **Category CRUD in v1**: No creating, renaming, recoloring, or deleting kDrive categories in v1 (viewing/filtering + assigning/unassigning existing categories only).
- **OAuth2 login flow** or multi-account / multi-drive switcher UI. Auth is a personal Infomaniak API Bearer token, and the target drive is locked to `871043`.
- **Mobile build** (Android / iOS) or React Native integration. (`using-reacticx` is React Native / Expo only; its spring/gesture interaction ideas are adapted into web `motion/react` + GPU CSS rather than imported as RN code.)
- **In-app office document editing**.

### Anti-Goals (failure conditions even if functionally working)
- Frame drops or jank below 120 Hz during scrolling, card resizing, sidebar collapse, or thumbnail loading.
- Mixing icon families (e.g. Lucide + Tabler) or inconsistent stroke weights.
- Visual slop: pure `#000000` dark canvases, heavy Tailwind drop shadows, decorative mesh gradients/glow blobs, saturated neon status pills, or proportional numerals on file sizes/dates/counts.
- Sending thumbnail images as base64 strings through Tauri JSON IPC, or exposing the Infomaniak Bearer token to WebView2.

---

## 3. Constraints

- **Platform**: Windows 10/11 desktop, bundled via Tauri v2 (NSIS `.exe` and/or `.msi`).
- **Backend**: Rust (`src-tauri/src/lib.rs` owns all app logic; `main.rs` is a thin passthrough).
- **API Source of Truth**: Infomaniak Public API OpenAPI 3.1 (`https://api.infomaniak.com`), verified against workspace spec `Kdrive Infomaniak AP documentation.json`.
- **Authentication**: Infomaniak Personal API Token (`Authorization: Bearer <token>`), stored encrypted in Windows Credential Manager via Rust `keyring` crate (never stored in plaintext config or frontend `localStorage`).
- **Drive ID**: Hard-pinned to `871043` for all `/2/drive/871043/...` and `/3/drive/871043/...` requests.
- **Design System**: `precision-product-ui` CSS tokens (`tokens.css` Light + Dark Charcoal) injected into Tailwind CSS v4.
- **Icons**: `@tabler/icons-react` exclusively (`stroke={1.75}` for outline icons; `filled` variants for active nav items, favorites, and colored pinned folder spaces).
- **UI Libraries**: Free / Freemium resources only from `ui-vault` (e.g. **Base UI** `@base-ui-components/react` MIT for accessible headless popovers/menus/dialogs/sliders).
- **Performance**: 120 Hz target (≤ 8.33 ms/frame) in WebView2.

---

## 4. Approaches Considered & Selection

| Approach | Summary | Trade-offs |
| :--- | :--- | :--- |
| **A. Tauri v2 + React 19 / Vite + Tailwind v4 + `motion/react` + Base UI (`ui-vault`) + TanStack Virtual *(Selected)*** | Rust core (`reqwest`, `rusqlite`, `keyring`, `kdrive-thumb://`, localhost media proxy, `Channel`) + React 19 frontend using `precision-product-ui` tokens, Base UI primitives, `motion/react` GPU springs, `@tanstack/react-virtual`, and `@tabler/icons-react`. | Best alignment with `precision-product-ui` and `ui-vault`; fast iteration. Requires strict React memoization and CSS-variable-driven card sizing to stay under 8.33 ms/frame. |
| **B. Tauri v2 + SolidJS / Svelte 5 + Web Animations** | Same Rust core; fine-grained DOM reactivity without Virtual DOM. | Slightly lower RAM/DOM overhead, but loses direct compatibility with `precision-product-ui` React/`motion/react` blueprints and Base UI (`ui-vault`). |
| **C. Tauri v2 + React Chrome + `<canvas>` 2D/WebGL File Grid** | Same Rust core; sidebar/topbar in React, central file grid rendered on a raw `<canvas>`. | Handles 50k+ items effortlessly, but severely complicates keyboard accessibility, native drag & drop, text crispness, and `1px` hairline fidelity. |

**Decision**: **Approach A** was selected by the user. Combining Rust binary thumbnail streaming (`kdrive-thumb://`), SQLite WAL caching, and virtualized DOM rows sustains 120 Hz while delivering exact `precision-product-ui` fidelity.

---

## 5. System Architecture

### 5.1 Rust Core (`src-tauri/`)

#### Authentication & Secrets
- On startup, Rust checks Windows Credential Manager (`keyring::Entry::new("orvian-kdrive", "api-token")`).
- If missing or rejected (`HTTP 401`), the frontend displays a minimal Token Onboarding modal (Dark Charcoal `precision-product-ui` card) to paste and validate the Infomaniak API token via `GET /2/profile` and `GET /2/drive/871043`.
- Token never crosses back to the frontend once saved.

#### Infomaniak kDrive API Client (`reqwest` HTTP/2)
Shared `reqwest::Client` with HTTP/2 keep-alive pooling, gzip/brotli decompression, and automatic `Authorization: Bearer <token>` injection. Verified endpoints used in v1:

- **Identity & Drive**:
  - `GET /2/profile` — user avatar & display name for sidebar footer.
  - `GET /2/drive/871043` — drive metadata, root directory info, storage quota used & total.
- **Navigation & Listing** (cursor-paginated):
  - `GET /3/drive/871043/files/{file_id}/files` (`with`, `cursor`, `limit`, `order_by`, `order_for`) — folder contents.
  - `GET /3/drive/871043/files/{file_id}` — single item metadata.
  - `GET /3/drive/871043/files/recents` — recent items.
  - `GET /3/drive/871043/files/favorites` — favorites.
  - `GET /3/drive/871043/files/shared_with_me` — read-only view of files shared with the user.
  - `GET /2/drive/871043/categories` & `GET /3/drive/871043/categories/{category_id}/files` — list existing categories & filter files by category.
  - `GET /3/drive/871043/trash` — read-only trash listing.
  - `GET /3/drive/871043/files/search` — full-drive search (plus scoped searches `/search/favorites`, `/search/trash`, `/search/shared_with_me`).
  - `GET /3/drive/871043/files/activities` — incremental change feed for background cache invalidation.
- **Media, Uploads & Downloads**:
  - `GET /2/drive/871043/files/{file_id}/thumbnail` (`width`, `height`) — binary thumbnail fetch (proxied & cached by Rust).
  - `GET /2/drive/871043/files/{file_id}/preview` — high-res preview image for QuickLook.
  - `GET /2/drive/871043/files/{file_id}/download` — streaming single-file download (also proxied with `Range` support for QuickLook video/audio/PDF).
  - `POST /3/drive/871043/files/archives` — server-side `.zip` archive build for folder or multi-file downloads *(architect call — see below)*.
  - `POST /3/drive/871043/upload` — single-shot upload for small files (≤ 10 MiB).
  - `POST /3/drive/871043/upload/session/start`, `.../chunk`, `.../finish`, `DELETE .../session/{session_token}` — resumable chunked uploads for files > 10 MiB.
- **Mutations (v1 Scope)**:
  - `POST /3/drive/871043/files/{file_id}/directory` — create folder.
  - `POST /2/drive/871043/files/{file_id}/rename` — rename.
  - `POST /3/drive/871043/files/{file_id}/move/{destination_directory_id}` — move.
  - `POST /3/drive/871043/files/{file_id}/copy/{destination_directory_id}` & `/duplicate` — copy/duplicate.
  - `DELETE /2/drive/871043/files/{file_id}` — move to trash (basic trash only).
  - `POST` / `DELETE /2/drive/871043/files/{file_id}/favorite` — toggle favorite.
  - `POST` / `DELETE /2/drive/871043/files/{file_id}/categories/{category_id}` — assign/unassign existing categories on a file (basic categories only).
- **Envelope & Async Handling**:
  - Every response is parsed through the standard Infomaniak envelope (`result: "success" | "error" | "asynchronous"`).
  - If `result == "asynchronous"`, Rust polls `GET /1/async/tasks/{task_uuid}` until `executed` or `failed`.

#### Transfer, Bulk & Conflict Semantics *(Architect Calls)*
- **Recursive Folder Uploads**: Drag-and-drop from Windows Explorer and `+ Importer` support both flat files and nested folders. Rust walks the local directory tree, creates remote parent directories in breadth-first order, then uploads files with bounded concurrency and aggregate folder-level progress/cancellation.
- **Conflict Resolution**: Non-blocking static conflict policy passed to kDrive (`conflict=rename` by default, configurable in `Personnaliser` between `rename`, `version`, and `error`) — no mid-transfer blocking modal.
- **Multi-Select & Folder Downloads**: Single files stream directly via `GET /download`. Downloading a folder or multiple selected items uses kDrive's `POST /3/drive/871043/files/archives` to build and stream a `.zip` archive into the configured download directory.
- **Multi-Select Mutations**: Bounded concurrent single-item API calls (max 4 in-flight) with per-item result aggregation and SQLite cache reconciliation, reporting any partial failure cleanly in a toast.
- **Download & Open in Windows**: Strictly one-way download to the user's configured download folder followed by OS shell open (`tauri-plugin-opener`). No filesystem watcher or upload-back.

#### Local SQLite WAL Cache (`rusqlite`)
Stored in `%LOCALAPPDATA%\Orvian\orvian.db` (WAL mode, `synchronous = NORMAL`):
- **Stale-While-Revalidate**: Opening a folder returns cached SQLite rows immediately (< 2 ms) while Rust fetches fresh data from kDrive in the background and emits a diff event only if anything changed.
- **Tables**: `files` (metadata, parent_id, type, size, timestamps, has_thumbnail, color, categories_json, is_favorite), `directory_cursors` (last sync timestamp & cursor), `pinned_spaces` (folder_id, label, custom_color, sort_order), `preferences` (key-value JSON for all customization settings).

#### Custom Binary Thumbnail Protocol `kdrive-thumb://` (120 Hz Critical Path)
- Registered via Tauri v2 `register_asynchronous_uri_scheme_protocol("kdrive-thumb", ...)`.
- Frontend: `<img src="kdrive-thumb://localhost/{file_id}?w=360&h=240" loading="lazy" decoding="async" />`.
- Rust lookup pipeline:
  1. **L1 RAM LRU cache** (64 MiB cap) → sub-millisecond response.
  2. **L2 Disk cache** (`%LOCALAPPDATA%\Orvian\thumbs\{file_id}_{w}x{h}.webp/jpg`, bounded by user-configurable disk cap, default 512 MiB, LRU eviction).
  3. **Network fetch** from `GET /2/drive/871043/files/{file_id}/thumbnail` gated by a Tokio semaphore (max 6 concurrent fetches) with in-flight request deduplication.
- Zero base64 encoding and zero JSON serialization on the IPC bridge.

#### QuickLook Authenticated Localhost Media Proxy *(Architect Call)*
- For WebView2 native `<video>`, `<audio>`, and `<iframe>` PDF playback with `206 Partial Content` range seeking (without ever exposing the Bearer token to the frontend):
  - Rust binds a lightweight `127.0.0.1:0` (ephemeral port) loopback HTTP server requiring a per-session random nonce query param.
  - Forwards `Range` headers to `GET /2/drive/871043/files/{file_id}/download` with the Bearer token attached in Rust and streams bytes straight to WebView2.
  - Images use `GET /preview` (or `kdrive-thumb://` fallback); text/code files ≤ 2 MiB are fetched via a Rust command and rendered with lightweight syntax highlighting (files > 2 MiB show a size notice + "Télécharger" CTA).

#### Transfers & IPC Streaming
- Active uploads/downloads run in Tokio background tasks with cancellation tokens.
- Progress updates stream over `tauri::ipc::Channel<TransferEvent>` throttled to ≤ 60–120 Hz to drive a compact floating transfer pill without flooding React state.

---

### 5.2 Visual Design & UI Layout (`precision-product-ui` + [reference-ui.jpg](assets/reference-ui.jpg))

The default theme is **Dark Charcoal** matching [reference-ui.jpg](assets/reference-ui.jpg), with **Light Mode** available via a synchronized `220ms` cross-fade.

#### Surface & Color Tokens
- **Dark Mode (Default)**:
  - Outer backdrop: `#111113`
  - Main canvas: `#18181A` (never `#000000`)
  - Sidebar: `#161618`
  - Elevated cards / active nav pill: `#222327` (hover `#2A2B30`, active `#2E2F36`)
  - Borders: `1px solid rgba(255, 255, 255, 0.07)` subtle, `rgba(255, 255, 255, 0.11)` controls
  - Ink: `#F4F4F6` primary, `#9A9BA3` secondary, `#6C6D75` muted
- **Light Mode (Optional)**: exact `precision-product-ui` light tokens (`#EBEBEB` / `#FAFAFA` / `#FFFFFF`, `rgba(0,0,0,0.06)` hairlines).
- **Surgical Accents** (user-selectable in Personalize): Pink `#FF007A` (default, matching reference), Blue `#389BFF`, Emerald `#10B981`, Purple `#8B5CF6`, Orange `#E85D22`.
- **Typography**: `'Inter'` exclusively, negative heading tracking (`-0.025em`), `11px` uppercase `0.06em` section overlines, mandatory `font-variant-numeric: tabular-nums` on all sizes, counts, percentages, and dates.

#### Layout Structure (Transposed from [reference-ui.jpg](assets/reference-ui.jpg))
1. **Collapsible Left Sidebar (`224px` expanded ↔ `64px` icon rail, spring `stiffness: 360, damping: 34`)**:
   - **Header**: `24px` rounded-square brand mark in active accent color + **Orvian** (`871043`) + collapse icon button (`layout-sidebar-left-collapse`).
   - **Primary Nav**: Active view in an elevated `#26272B` `rounded-[10px]` pill with **filled white Tabler icon** (`home` filled for *Mon Drive*); inactive views in muted outline (`clock` *Récents*, `star` *Favoris*, `users` *Partagés*, `tag` *Catégories*, `trash` *Corbeille*) with optional compact `tabular-nums` count pill on the right.
   - **Quick Actions**: `+ Nouveau dossier` / `+ Importer` row (`plus` / `upload`).
   - **Section `Espaces` (Pinned Folders)**: Custom pinned folders from Drive `871043`, each rendered with a **colored filled Tabler folder icon** (`folder` filled) in pink, blue, emerald, purple, or neutral gray (customizable per pin).
   - **Bottom Recessed Storage/Cache Card**: `rounded-[12px]`, `1px` hairline, `#1E1F22` tray showing kDrive storage bar (`.stripe-vivid-blue` / accent fill) + local cache size + chevron `>`.
   - **Bottom Profile Bar**: User avatar + name (from `/2/profile`) + subtle pill button `Personnaliser` (`settings`).
2. **Top Header Bar (`56px`, `1px` bottom hairline)**:
   - Left: Interactive breadcrumb (`home` `Mon Drive` `/` `Dossier` `/` `Sous-dossier`).
   - Right: Grid density slider, Grid / List segmented toggle (`layout` / `list` with `layoutId` spring), Refresh button (`refresh`).
3. **Sub-Header Filter & Sort Line**:
   - Compact pill (`Modifié ⌄` / `Nom` / `Taille` / `Type`, `arrows-sort`) sitting beside a continuous `1px` horizontal hairline extending across the canvas (matching the `Today ⌄ ────────` divider in [reference-ui.jpg](assets/reference-ui.jpg)).
4. **Main Canvas — Default Virtualized Grid View**:
   - Responsive CSS grid inside `@tanstack/react-virtual` virtualized rows.
   - **File Cards**: `#222327` (`rounded-[14px]`, `1px solid var(--border-subtle)`), `16:10` thumbnail area (`kdrive-thumb://` with opacity fade-in, or centered Tabler filetype glyph), truncated filename, optional `tabular-nums` metadata line (size · modified date), and optional kDrive category pastel pills.
   - **Folder Cards**: Same card geometry with colored `folder` filled icon, folder name, and item count.
   - **Interactions**: Hover tint (`120ms`), tactile press (`90ms`, `scale(0.98)`), multi-select (Ctrl/Shift-click + marquee lasso), right-click Base UI context menu (Open/QuickLook, Download, Rename, Move, Duplicate, Favorite, Assign Category, Pin to Spaces, Move to Trash — no share actions), drag & drop files/folders onto folders or from Windows Explorer.
5. **Bottom Floating Command / Search Bar**:
   - Inspired by the recessed bottom bar in [reference-ui.jpg](assets/reference-ui.jpg): compact `Rechercher dans Orvian... (Ctrl+K)` dock that filters the current folder instantaneously or queries kDrive global search (`/3/drive/871043/files/search`), plus quick action chips (`+ Importer`, `+ Dossier`, active transfer pill).
6. **QuickLook Overlay (`Space`)**:
   - Spring-mounted modal (`stiffness: 420, damping: 32`) previewing images, interactive PDFs, streaming video/audio, and syntax-highlighted text/code (≤ 2 MiB), with Left/Right arrow navigation at 120 Hz.

---

### 5.3 Personalization Surface (`Personnaliser`)

Accessible from the sidebar footer pill (`Personnaliser`):
- **Theme**: Dark Charcoal (default) / Light / Follow Windows.
- **Accent Color**: 5 curated `precision-product-ui` surgical accents + custom hex picker.
- **Grid Density**: Continuous card width slider (`140px` – `300px`) + aspect ratio (`16:10` / `1:1`).
- **Card Metadata Toggles**: Show/hide file size, modified date, kDrive category pills, file extension badge.
- **Pinned Spaces**: Pin/unpin any folder to sidebar `Espaces`, assign folder color, reorder.
- **Behavior & Cache**: Default double-click action (QuickLook vs one-way Download & Open in Windows), upload conflict policy (`rename` / `version` / `error`), default download folder, thumbnail disk cache limit (256 MiB – 4 GiB) + "Vider le cache" button.
- **Keyboard Shortcuts**: View and rebind core shortcuts (`Ctrl+K`, `Space`, `F2`, `Delete`, `Ctrl+Shift+N`).

---

### 5.4 120 Hz Performance Guardrails

To guarantee ≤ 8.33 ms per frame in Windows WebView2:
1. **Row Virtualization**: `@tanstack/react-virtual` renders only visible grid rows + small overscan (`2` rows).
2. **Zero-Re-Render Density Resizing**: The card size slider updates a CSS variable (`--grid-card-min`) on the container; column count recalculation is debounced on `ResizeObserver` / pointer-up.
3. **Strict Memoization**: Each `FileCard` is `React.memo`'d with primitive props — selecting one card never re-renders siblings.
4. **GPU-Only Animations**: Only `transform` and `opacity` are animated; `backdrop-filter` is restricted to small floating surfaces (dock, QuickLook backdrop), never per-card.
5. **Binary Thumbnail Pipeline**: `kdrive-thumb://` streams raw cached bytes with `decoding="async"`.
6. **Reduced Motion**: Honors `prefers-reduced-motion: reduce`.

---

## 6. What's Left to the Builder

- Exact Rust module split inside `src-tauri/src/` (`api/`, `cache/`, `thumbs/`, `proxy/`, `transfers/`, `commands/`, `state.rs`) and error enum (`thiserror`).
- Exact SQLite migration scripts and index definitions.
- Exact Tauri v2 `tauri.conf.json` (custom titlebar integration with Windows 11 snap layouts, CSP allowing `kdrive-thumb:` and loopback proxy, NSIS/MSI bundler config) and `capabilities/default.json`.
- Exact frontend folder structure (`src/components/`, `src/stores/`, `src/hooks/`, `src/styles/tokens.css`).
- Selection of lightweight state manager (e.g. Zustand) for UI/selection state.
- Unit & integration test suite (Rust cache/API mocking + Vitest frontend logic).
