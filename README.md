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

## Statut

Projet en développement actif. Branche de travail courante : `vibe/filter-reset-button-285ed7` (PR #1 : bouton de réinitialisation des filtres + cache shuffle).
