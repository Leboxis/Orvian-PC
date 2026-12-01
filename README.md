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

## À tester en conditions réelles (avec un compte kDrive)

Les éléments ci-dessous sont couverts par des tests simulés (wiremock côté Rust, Vitest côté frontend), mais leur comportement **vis-à-vis du vrai serveur kDrive d'Infomaniak** doit être vérifié manuellement avec un compte réel :

- **Shuffle — pagination `limit=1000`** : le client demande désormais 1000 éléments par page pour peupler le cache du shuffle (au lieu de 200). Si l'API réelle refuse (`400`/`422`), le client **retombe automatiquement sur 200** et affiche un avertissement dans la console : `shuffle: limit=1000 rejected by API ... falling back to limit=200`.
  - **Vérification** : ouvrir un dossier contenant plus de 200 fichiers, cliquer plusieurs fois sur le bouton shuffle, puis vérifier dans les logs réseau (ou la sortie console) que les réponses contiennent bien ~1000 éléments — et non 200 — sans message de repli.
- **Shuffle — cache** : après le premier clic sur shuffle dans une vue, les clics suivants ne doivent déclencher **aucune requête API** (cache mémoire). Après toute mutation (ajout, suppression, déplacement, upload, corbeille, restauration, vidage, catégorie), le clic suivant doit recharger la liste (le cache est invalidé).
  - **Vérification** : compter les requêtes dans l'onglet réseau pendant une série de clics, puis déplacer un fichier et cliquer à nouveau : exactement une requête doit être émise pour refraîchir le cache.
- **Tri natif serveur** (`order_by`/`order_for`) : les tris par nom, taille, date d'ajout, modification et type sont envoyés nativement à l'API pour les dossiers, favoris, corbeille et catégorie unique. Confirmer que le serveur accepte le champ `type` en particulier (les autres sont documentés).
- **Pagination par décalage pour le shuffle** : l'API kDrive ne documente que la pagination séquentielle par curseur (`cursor` + `has_more`). Si un essai réel montrait qu'elle accepte un saut direct à une position arbitraire (paramètre `offset`, ou avance rapide du curseur sans consommer les pages), le shuffle pourrait tirer un index au hasard et récupérer **un seul élément en une requête** au lieu de paginer tout le dossier (le cache d'IDs limite déjà ce besoin, mais le décalage éliminerait le coût du tout premier tirage dans les très gros dossiers).
  - **Vérification** : tester sur un gros dossier (plusieurs milliers de fichiers) si `offset` (ou équivalent) fonctionne sur `GET /3/drive/{drive_id}/files/{file_id}/files` ; sinon vérifier si un curseur de la page 1 peut servir de point d'entrée à la page N sans récupérer les pages intermédiaires.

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
