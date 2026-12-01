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

## Pistes d'exploitation de l'API kDrive (non implémentées)

### Améliorations sur l'existant

| Fonctionnalité API | État actuel dans l'app | Estimation du gain |
|---|---|---|
| **Multi-Drive** (`GET /2/drive`) | L'identifiant du Drive (`871043`) est écrit en dur dans `src-tauri/orvian-core/src/lib.rs`. | **Très fort (ouverture)** — Permet d'utiliser Orvian avec n'importe quel compte ou de basculer entre plusieurs kDrive (perso / pro) sans recompiler l'app. |
| **Recherche avancée côté serveur** (`GET /3/drive/{id}/files/search` avec `directory_id`, `extensions`, `modified_after/before`, `query_scope=content`, `order_by`) | L'app n'envoie que `query` et `types[]`, sans filtrer par dossier, par date, par contenu ni trier côté serveur. | **Fort (précision & vitesse)** — Retrouver un fichier par date, extension ou texte *à l'intérieur* d'un document, ou chercher dans un seul dossier, en quelques millisecondes. |
| **Tri serveur sur la recherche et les multi-catégories** (`order_by` / `order_for`) | L'app trie localement en JavaScript uniquement la page déjà chargée. | **Moyen à fort (fiabilité)** — Le tri porte sur *tous* les résultats du Drive et plus seulement sur les premiers fichiers affichés. |
| **Taille réelle et nombre d'éléments d'un dossier** (`GET .../files/{id}/sizes` & `.../count`) | Les dossiers n'affichent ni leur poids total ni le nombre de fichiers contenus. | **Moyen (lisibilité)** — Voir d'un coup d'œil combien pèse un dossier et combien de fichiers il contient sans avoir à l'ouvrir. |
| **Vérification de doublons avant envoi** (`POST /2/drive/{id}/files/exists`) | L'app envoie les fichiers puis laisse la politique de conflit gérer après coup. | **Moyen (bande passante & temps)** — Évite d'envoyer pour rien des fichiers déjà présents et permet de prévenir l'utilisateur avant de lancer un gros upload. |
| **Sessions d'upload par lots** (`POST .../upload/session/batch/start` & `batch/finish`) | Pour les gros fichiers (> 95 Mo), l'app ouvre et ferme une session par fichier séparément. | **Faible à moyen (vitesse d'envoi)** — Réduit le nombre d'allers-retours réseau quand on envoie plusieurs gros fichiers d'un coup. |
| **URL temporaires directes** (`GET .../files/{id}/temporary_url`) | La lecture vidéo/média passe toujours par le proxy local qui relaye le flux avec le token. | **Moyen (fluidité & simplicité)** — Permet de lire un média directement depuis les serveurs Infomaniak (ou de l'ouvrir dans VLC) sans faire transiter toute la vidéo par le proxy interne. |
| **Réveil d'un Drive en veille** (`POST /3/drive/{id}/wake`) | Non géré. | **Faible mais utile (fiabilité)** — Évite une erreur si le kDrive a été mis en veille après une longue inactivité. |

### Nouvelles fonctionnalités offertes par l'API

| Fonctionnalité API | Ce que ça permettrait dans Orvian | Estimation du gain |
|---|---|---|
| **Liens de partage publics** (`GET/POST/PUT/DELETE .../files/{id}/link`, `GET .../files/links`) | Créer un lien de partage en 1 clic (mot de passe, date d'expiration, droit de téléchargement) et lister tous ses liens actifs. | **Très fort (usage quotidien)** — Plus besoin d'ouvrir le site web kDrive juste pour partager un fichier ou une vidéo à quelqu'un. |
| **Vues « Partagés avec moi » et « Mes partages »** (`GET .../files/shared_with_me`, `.../my_shared` + recherches dédiées) | Ajouter deux onglets dans la barre latérale pour retrouver tous les fichiers collaboratifs. | **Fort (complétude)** — Donne accès à 100 % des fichiers du compte, y compris ceux partagés par d'autres personnes. |
| **Historique des versions** (`GET .../files/{id}/versions`, restaurer, télécharger, supprimer) | Voir les anciennes versions d'un fichier et revenir en arrière en 1 clic en cas d'erreur. | **Fort (sécurité)** — Filet de sécurité précieux (notamment avec l'éditeur de texte intégré) pour ne jamais perdre une ancienne version d'un document. |
| **Statistiques & nettoyage d'espace** (`GET .../statistics/sizes`, `.../files/largest`, `.../files/most_versions`) | Alimenter la page « Espace » : graphiques d'évolution, liste des plus gros fichiers et des fichiers avec trop de versions. | **Fort (gain de stockage)** — Permet d'identifier et nettoyer en 30 secondes ce qui prend le plus de place sur le Drive. |
| **Création de fichiers & conversion** (`POST .../files/{id}/file`, `POST .../files/{id}/convert`) | Créer un document texte/Office vierge directement dans un dossier, ou convertir un fichier côté serveur. | **Moyen (productivité)** — Évite de devoir créer un fichier vide sur son PC puis de l'uploader dans le Drive. |
| **Boîtes de dépôt (Dropboxes)** (`GET/POST .../files/dropboxes`, convertir un dossier en dropbox) | Transformer un dossier en boîte de dépôt pour que des externes puissent y déposer des fichiers sans accès au reste du Drive. | **Moyen (collaboration)** — Très pratique pour récupérer des photos, vidéos ou dossiers clients directement au bon endroit. |
| **Historique d'activité** (`GET .../files/{id}/activities`, `GET .../activities`) | Voir qui a modifié, déplacé ou renommé un fichier et quand (panneau d'infos / journal). | **Moyen (suivi)** — Utile pour comprendre rapidement ce qui a changé sur un dossier ou un projet. |
| **Commentaires sur les fichiers** (`GET/POST/PUT/DELETE .../files/{id}/comments`, likes) | Lire et écrire des commentaires directement sous un fichier dans QuickLook. | **Faible à moyen (travail d'équipe)** — Intéressant surtout si le Drive est utilisé à plusieurs ; peu utile en usage solo. |
| **Import direct depuis un lien kDrive ou un autre cloud** (`POST /2/drive/{id}/imports/*`) | Copier un partage kDrive externe ou importer depuis Google Drive / Dropbox directement de serveur à serveur. | **Moyen (gain de temps)** — Transfère des gigaoctets vers le kDrive sans utiliser la connexion internet ni le disque du PC. |
| **Gestion des accès & droits** (`.../files/{id}/access/*`, verrouillage `DELETE .../lock`) | Gérer qui a accès à un dossier/fichier (utilisateurs, équipes, invitations) ou déverrouiller un fichier bloqué. | **Faible à moyen (administration)** — Évite de passer par l'interface web pour ajuster les permissions sur un Drive partagé. |
| **Validation des catégories IA** (`POST .../categories/{id}/ai-feedback`) | Confirmer ou refuser les catégories proposées automatiquement par l'IA de kDrive. | **Faible (confort)** — Améliore petit à petit le classement automatique si les catégories IA sont utilisées. |
| **Préférences & paramètres du Drive** (`GET/PATCH /2/drive/preferences`, `GET/PUT .../settings/*`) | Régler la durée de conservation de la corbeille, les options de liens ou d'Office depuis les paramètres d'Orvian. | **Faible (confort)** — Centralise les réglages dans l'app mais reste une action occasionnelle. |

## Statut

Projet en développement actif. Branche de travail courante : `vibe/filter-reset-button-285ed7` (PR #1 : bouton de réinitialisation des filtres + cache shuffle).
