# Design — Upscaler IA local SPAN (×2 & ×4) dans Orvian

**Date :** 2026-12-02
**Statut :** En attente de validation

---

## 1. Intention & Pourquoi

Permettre aux utilisateurs d'Orvian d'améliorer localement la résolution et la netteté de n'importe quelle image de leur kDrive (×2 ou ×4), directement depuis le visualiseur plein écran (`ImageViewer`), sans envoyer les images vers un service tiers, avec une vitesse maximale sur matériel grand public et **sans jamais ternir les couleurs d'origine**.

---

## 2. Objectifs, Non-objectifs & Anti-objectifs

### Objectifs
- Exécuter localement deux modèles **SPAN** ultra-légers (~1,6 Mo chacun) en **×2** et **×4** :
  - **×2 :** `nomosuni_span_x2.onnx` (1 656 604 octets, SHA-256 `c62d8a06c1c80101f51e5dcbe103b1bd5cbdcf312dac330ebabbaa6d45202fce`)
  - **×4 :** `4xPurePhoto-span.onnx` (1 718 958 octets, SHA-256 `5e84a28fe6dbea15639f78e01ef9ccd8513f7326e835a023c3d3785fffa012c6`)
- Télécharger chaque modèle automatiquement une seule fois au premier usage dans `app_local_data_dir()/models/` avec vérification SHA-256 et progression remontée au frontend.
- Accélérer l'inférence via **DirectML** (GPU NVIDIA / AMD / Intel sous Windows) avec fallback automatique **CPU** si DirectML échoue.
- Préserver intégralement la fidélité colorimétrique (aucun ternissement) :
  - Extraction et réinjection du profil **ICC** brut d'origine (Display P3, AdobeRGB, sRGB) dans le PNG de sortie.
  - Normalisation stricte RGB `f32` `[0.0, 1.0]` sans conversion destructrice.
  - Découpe en tuiles (`512×512`, chevauchement `24 px` avec fondu cosinus) pour éviter les pics VRAM et toute couture visible.
  - Préservation propre du canal **Alpha** pour les PNG/WebP transparents (upscale bicubique séparé de l'alpha, RGB traité par SPAN).
  - Export sans perte en **PNG** (compression rapide) pour éviter toute dégradation JPEG.
- Intégrer l'expérience dans `ImageViewer` :
  - Sélecteur **×2 / ×4** dans la barre de contrôle en verre.
  - Progression temps réel (téléchargement du modèle si premier usage, puis pourcentage par tuile) + possibilité d'annuler.
  - Bascule **Avant / Après** instantanée dans le viewer (même zoom/pan).
  - Double choix d'export : **Enregistrer sur le PC** (dialogue natif) ou **Envoyer sur kDrive** dans le même dossier que l'originale (`<nom>_2x.png` / `<nom>_4x.png`).

### Non-objectifs
- Upscaling vidéo ou traitement par lot (batch multi-fichiers).
- Remplacement destructif de l'image originale sur kDrive.
- Support de modèles personnalisés chargés par l'utilisateur.

### Anti-objectifs (échecs à éviter)
- Image terne, délavée ou décalée en teinte (perte de profil ICC ou mauvaise normalisation).
- Gel de l'interface ou blocage du thread principal Tauri pendant l'inférence.
- Fuite de fichiers temporaires ou crash VRAM sur grandes photos (> 4K).

---

## 3. Approches étudiées

| Approche | Description | Compromis | Décision |
| :--- | :--- | :--- | :--- |
| **1. Rust `ort` (DirectML + CPU) + modèles à la demande** | Inférence native dans `orvian-core`, modèles `.onnx` téléchargés une fois dans `app_local_data_dir()/models/` avec contrôle SHA-256. | Repo léger, contrôle total ICC/tiling/progression, internet requis uniquement au 1er téléchargement (~1 s). | **Retenue** |
| **2. Rust `ort` + modèles embarqués** | Même moteur, `.onnx` inclus dans le bundle Tauri. | 100 % hors-ligne dès le 1er clic, mais +3,5 Mo dans le repo et l'installeur. | Écartée |
| **3. Sidecar `ncnn-vulkan`** | Binaire externe en sous-processus. | Moins de contrôle sur ICC, progression par tuile et architectures SPAN récentes. | Écartée |

---

## 4. Architecture retenue

### 4.1 Backend Rust (`orvian-core::upscale`)
- **`models.rs`** : registre des deux modèles (`UpscaleScale::X2`, `UpscaleScale::X4`), résolution du chemin `data_dir/models/<filename>`, téléchargement HTTP en streaming via `reqwest` vers un fichier `.part` puis renommage atomique après vérification SHA-256 (`sha2`).
- **`color.rs`** : extraction du profil ICC brut depuis les octets source via `image::ImageDecoder::icc_profile()` (support PNG `iCCP`, JPEG `APP2`, WebP `ICCP`) + orientation EXIF appliquée avant inférence, puis réinjection du profil ICC dans le PNG encodé via `png::Encoder` (`iCCP` chunk).
- **`engine.rs`** :
  - Chargement paresseux et mis en cache de la `ort::session::Session` par échelle (`X2` / `X4`), avec `DirectMLExecutionProvider` puis fallback `CPUExecutionProvider`.
  - Inférence par tuiles (`TILE_SIZE = 512`, `OVERLAP = 24`) avec pondération cosinus sur la zone de chevauchement pour fusion sans couture.
  - Détection automatique de la géométrie d'entrée/sortie ONNX (`[1, 3, H, W]` en `f32`, plage `[0.0, 1.0]`).
  - Limite de sécurité sur la taille de sortie (garde-fou anti-OOM si une image dépasse 16 384 px sur un côté après upscale, avec erreur claire).
  - Support d'annulation via `AtomicBool` partagé.
- **Stockage temporaire & Proxy (`proxy/mod.rs`)** :
  - Chaque résultat upscalé est stocké en fichier temporaire dans `data_dir/upscale_cache/<token>.png` (nettoyé au démarrage et plafonné aux 8 derniers résultats).
  - Nouvelle route `GET /upscaled/{token}?nonce=...` sur `MediaProxy` pour afficher l'image upscalée instantanément dans `ImageViewer` sans transférer des dizaines de Mo en base64 sur l'IPC.

### 4.2 Commandes Tauri (`src-tauri/src/commands/mod.rs`)
- `upscale_image(file_id: u64, scale: u8, on_event: Channel<UpscaleEvent>) -> Result<UpscaleResult, AppError>`
  - `UpscaleEvent`: `DownloadingModel { percent }`, `Running { tile, total_tiles, percent, backend }`, `Encoding`.
  - `UpscaleResult`: `{ token, preview_url, width, height, orig_width, orig_height, scale, backend, elapsed_ms, bytes_len }`.
- `cancel_upscale() -> Result<(), AppError>` : déclenche le drapeau d'annulation en cours.
- `save_upscaled_local(token: String, dest_path: String) -> Result<(), AppError>` : copie sécurisée du PNG temporaire vers le chemin choisi via `tauri-plugin-dialog`.
- `upload_upscaled_kdrive(token: String, parent_id: u64, filename: String, on_event: Channel<TransferEvent>) -> Result<FileItem, AppError>` : envoie le PNG sur kDrive via `TransferManager` / `KDriveClient` dans le dossier parent de l'image originale.

### 4.3 Frontend (`ImageViewer.tsx` + `QuickLookModal.tsx` + `src/lib/tauri.ts`)
- Dans la barre inférieure en verre de `ImageViewer` (à côté du zoom / plein écran) :
  - Bouton **Améliorer (IA)** ouvrant un petit popover minimaliste en verre avec choix **×2 (Rapide)** et **×4 (Ultra)** (et indication de la résolution cible).
  - Pendant le calcul : pilule de progression discrète (`Téléchargement modèle…` ou `Upscale ×2 — 64% (GPU)`) avec bouton **Annuler**.
  - Une fois terminé :
    - Pilule de bascule **Original / Amélioré ×2** (raccourci clavier ou clic direct) conservant le zoom et le pan en cours pour inspecter les détails.
    - Deux boutons d'export : **Enregistrer** (ouvre `save()` avec `<nom>_2x.png`) et **Envoyer sur kDrive** (upload dans le dossier parent avec retour visuel `Envoyé`).

---

## 5. Choix laissés à l'implémentation
- Version exacte de `ort` compatible avec la toolchain Rust locale et les binaires DirectML Windows.
- Format exact des tests unitaires Rust (synthèse d'une image de test avec profil ICC + vérification de la préservation du chunk `iCCP`, test du tiling/blending sans couture).
