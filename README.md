# Orvian-PC

Application de bureau (Tauri) pour kDrive, inspirée de l'interface Orvian web : navigation, catégories, corbeille, favoris, aperçus QuickLook, miniatures, téléversements et téléchargements.

## Structure

- `src/` — interface React/TypeScript (Zustand, Base UI, Tailwind)
- `src-tauri/` — application Tauri (commandes, état)
- `src-tauri/orvian-core/` — cœur Rust : client API kDrive, cache, miniatures, proxy média, transferts

## Développement

```bash
pnpm install
pnpm dev          # interface (Vite)
pnpm test        # tests frontend (Vitest)
pnpm tauri dev   # application complète
```

```bash
cd src-tauri
cargo test -p orvian-core --lib   # tests du cœur Rust
```

## Vérifications en conditions réelles (drive `871043`)

Vérifié sur le vrai serveur kDrive d'Infomaniak (dossier de 5 995 fichiers) :

- **Shuffle — pagination `limit=1000`** : **validé**. `1000` est strictement le plafond maximal de l'API (`1001`..`4000` renvoient `422 validation_failed`). Le repli automatique sur `200` reste en place par sécurité.
- **Shuffle — cache mémoire** : **validé**. 1er tirage via l'API, tirages suivants en ~6 ms (0 requête), invalidation effective après mutation.
- **Tri natif serveur (`order_by`/`order_for`)** : **validé** (`name`, `size`, `added_at`, `last_modified_at` et `type` acceptés sur dossiers, favoris, corbeille et catégorie unique).
- **Pagination par `offset`** : **non supportée** par l'API kDrive (`offset` ignoré, curseur keyset Base64 `{"type","id"}`). `limit=1000` + cache mémoire reste la meilleure approche.

## Feuille de route (à faire)

- **Navigation par onglets** — ouvrir plusieurs dossiers en onglets (comme un navigateur), pour copier/déplacer entre dossiers sans naviguer en zigzag.
- **Couleur de dossier personnalisée** — un clic droit sur un dossier → palette de couleurs. Le modèle `FileItem` expose déjà `color` et l'API kDrive supporte la couleur des dossiers ; reste à brancher l'UI et la commande d'update.
- **Statistiques du Drive** — une page « Espace » avec répartition par type (photos/vidéos/documents), évolution dans le temps et plus gros dossiers, plus dynamique que le simple compteur actuel.
- **Export d'une sélection en ZIP** — `build_archive` est déjà implémenté côté Rust (`orvian-core`) : brancher l'action « Télécharger en ZIP » dans la sélection multiple/BulkActionBar et suivre la tâche asynchrone (`poll_async_task`).
- **File de transferts améliorée (TransferPill 2.0)** — transformer la pilule de progression en vraie file de transferts : vitesse instantanée + ETA calculées depuis les events `Progress`, états pause/reprise/file d'attente, « Ouvrir le dossier » à la fin d'un téléchargement, « Réessayer » sur échec, limite de 3 transferts simultanés (paramétrable) et historique léger.
  - **Maquette visuelle** : [`docs/design/transfer-panel-mockup.html`](docs/design/transfer-panel-mockup.html) — à ouvrir dans un navigateur (tokens du thème Orvian).
- **Menu contextuel de l'OS (« Envoyer vers Orvian »)** — entrée de clic droit dans l'Explorateur Windows pointant vers l'exécutable avec un flag `--upload` (via single-instance Tauri pour router vers l'app ouverte), dossier de destination paramétrable, réutilisation de la `conflict_policy` existante, notifications système quand l'app est fermée.

## Statut

Projet en développement actif. Branche de travail courante : `vibe/filter-reset-button-285ed7` (PR #1 : bouton de réinitialisation des filtres + cache shuffle).
