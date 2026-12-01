import { memo } from 'react';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { IconDownload, IconFolder, IconFolderFilled, IconRefresh, IconTrash, IconX } from '@tabler/icons-react';
import { motion } from 'motion/react';
import { formatBytes } from '../lib/format';
import { usePrefsStore } from '../stores/prefsStore';
import { useUpdateStore } from '../stores/updateStore';

const ACCENTS = ['#FF007A', '#389BFF', '#10B981', '#8B5CF6', '#E85D22'];

export const PersonalizeDrawer = memo(function PersonalizeDrawer() {
  const open = usePrefsStore((s) => s.personalizeOpen);
  if (!open) return null;
  return <PersonalizeDrawerContent />;
});

function PersonalizeDrawerContent() {
  const setOpen = usePrefsStore((s) => s.setPersonalizeOpen);
  const prefs = usePrefsStore((s) => s.prefs);
  const pinnedSpaces = usePrefsStore((s) => s.pinnedSpaces);
  const cacheStats = usePrefsStore((s) => s.cacheStats);
  const updatePrefs = usePrefsStore((s) => s.updatePrefs);
  const setCardWidthLive = usePrefsStore((s) => s.setCardWidthLive);
  const savePinnedSpaces = usePrefsStore((s) => s.savePinnedSpaces);
  const unpinFolder = usePrefsStore((s) => s.unpinFolder);
  const clearThumbCache = usePrefsStore((s) => s.clearThumbCache);
  const updateStatus = useUpdateStore((s) => s.status);
  const updateVersion = useUpdateStore((s) => s.version);
  const updateProgress = useUpdateStore((s) => s.progress);
  const checkForUpdate = useUpdateStore((s) => s.checkForUpdate);
  const installAndRestart = useUpdateStore((s) => s.installAndRestart);

  const pickDownloadDir = async () => {
    const dir = await openDialog({ directory: true, multiple: false });
    if (typeof dir === 'string') {
      await updatePrefs({ download_dir: dir });
    }
  };

  return (
    <div
      onClick={() => setOpen(false)}
      className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] flex justify-end"
    >
      <motion.aside
        initial={{ x: 380, opacity: 0.7 }}
        animate={{ x: 0, opacity: 1 }}
        transition={{ type: 'spring', stiffness: 400, damping: 36 }}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md h-full bg-sidebar border-l border-border-default flex flex-col overflow-hidden shadow-2xl"
      >
        <div className="h-14 px-5 border-b border-border-subtle flex items-center justify-between shrink-0">
          <div>
            <h2 className="text-[15px] font-semibold tracking-[-0.02em] text-ink">
              Personnaliser Orvian
            </h2>
            <p className="text-[11.5px] text-ink-muted tabular-data">kDrive 871043</p>
          </div>
          <button
            type="button"
            aria-label="Fermer les réglages"
            onClick={() => setOpen(false)}
            className="w-8 h-8 rounded-[9px] bg-surface border border-border-subtle flex items-center justify-center text-ink-secondary hover:text-ink cursor-pointer"
          >
            <IconX size={16} stroke={1.75} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-6">
          <section className="space-y-2.5">
            <h3 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-muted">
              Thème
            </h3>
            <div className="grid grid-cols-3 gap-2">
              {[
                { id: 'dark', label: 'Sombre' },
                { id: 'light', label: 'Clair' },
                { id: 'system', label: 'Système' },
              ].map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => void updatePrefs({ theme: t.id })}
                  className={`h-9 rounded-[10px] text-[13px] font-medium border transition-colors cursor-pointer ${
                    prefs.theme === t.id
                      ? 'bg-surface-active border-[var(--user-accent)] text-ink'
                      : 'bg-surface border-border-subtle text-ink-secondary hover:text-ink'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </section>

          <section className="space-y-2.5">
            <h3 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-muted">
              Couleur d&apos;accent
            </h3>
            <div className="flex items-center gap-2.5">
              {ACCENTS.map((hex) => (
                <button
                  key={hex}
                  type="button"
                  aria-label={`Accent ${hex}`}
                  onClick={() => void updatePrefs({ accent: hex })}
                  className={`w-7 h-7 rounded-full cursor-pointer transition-transform active:scale-90 ${
                    prefs.accent.toLowerCase() === hex.toLowerCase()
                      ? 'ring-2 ring-offset-2 ring-offset-[var(--bg-sidebar)] ring-white'
                      : ''
                  }`}
                  style={{ backgroundColor: hex }}
                />
              ))}
              <input
                type="color"
                aria-label="Couleur d'accent personnalisée"
                value={prefs.accent}
                onChange={(e) => void updatePrefs({ accent: e.target.value })}
                className="w-7 h-7 rounded-full bg-transparent border border-border-default cursor-pointer"
              />
            </div>
          </section>

          <section className="space-y-3">
            <h3 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-muted">
              Grille & Cartes
            </h3>
            <div className="space-y-1.5">
              <div className="flex justify-between text-[12.5px] text-ink-secondary">
                <span>Largeur des cartes</span>
                <span className="tabular-data text-ink">{prefs.card_width}px</span>
              </div>
              <input
                type="range"
                aria-label="Taille des cartes de la grille"
                min={140}
                max={360}
                step={4}
                value={prefs.card_width}
                onChange={(e) => setCardWidthLive(Number(e.target.value))}
                onPointerUp={(e) =>
                  void updatePrefs({ card_width: Number((e.target as HTMLInputElement).value) })
                }
                onKeyUp={(e) =>
                  void updatePrefs({ card_width: Number((e.target as HTMLInputElement).value) })
                }
                className="w-full accent-[var(--user-accent)] cursor-pointer"
              />
            </div>

            <div className="flex items-center justify-between">
              <span className="text-[13px] text-ink-secondary">Format miniature</span>
              <div className="flex gap-1.5">
                {(['4:3', '16:10', '1:1'] as const).map((ratio) => (
                  <button
                    key={ratio}
                    type="button"
                    onClick={() => void updatePrefs({ card_aspect: ratio })}
                    className={`h-7 px-3 rounded-[8px] text-[12px] font-medium border cursor-pointer ${
                      prefs.card_aspect === ratio
                        ? 'bg-surface-active border-[var(--user-accent)] text-ink'
                        : 'bg-surface border-border-subtle text-ink-secondary'
                    }`}
                  >
                    {ratio}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-between">
              <span className="text-[13px] text-ink-secondary">Vue par défaut</span>
              <div className="flex gap-1.5">
                {(
                  [
                    ['grid', 'Grille'],
                    ['list', 'Liste'],
                  ] as const
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => void updatePrefs({ default_view: mode })}
                    className={`h-7 px-3 rounded-[8px] text-[12px] font-medium border cursor-pointer ${
                      prefs.default_view === mode
                        ? 'bg-surface-active border-[var(--user-accent)] text-ink'
                        : 'bg-surface border-border-subtle text-ink-secondary'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2 pt-1">
              {(
                [
                  ['show_size', 'Afficher la taille'],
                  ['show_categories', 'Afficher les badges de catégories'],
                  ['show_extension', 'Afficher le badge d’extension'],
                ] as const
              ).map(([key, label]) => (
                <label
                  key={key}
                  className="flex items-center justify-between text-[13px] text-ink-secondary cursor-pointer"
                >
                  <span>{label}</span>
                  <input
                    type="checkbox"
                    checked={Boolean(prefs[key])}
                    onChange={(e) => void updatePrefs({ [key]: e.target.checked })}
                    className="w-4 h-4 accent-[var(--user-accent)] rounded-[4px]"
                  />
                </label>
              ))}
            </div>
          </section>

          {pinnedSpaces.length > 0 && (
            <section className="space-y-2.5">
              <h3 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-muted">
                Espaces épinglés
              </h3>
              <div className="space-y-1.5">
                {pinnedSpaces.map((sp) => (
                  <div
                    key={sp.folder_id}
                    className="flex items-center justify-between gap-2 px-3 py-2 rounded-[10px] bg-surface border border-border-subtle"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <IconFolderFilled size={16} style={{ color: sp.color }} />
                      <span className="text-[13px] text-ink truncate">{sp.label}</span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <input
                        type="color"
                        aria-label={`Couleur ${sp.label}`}
                        value={sp.color}
                        onChange={(e) => {
                          const next = pinnedSpaces.map((item) =>
                            item.folder_id === sp.folder_id
                              ? { ...item, color: e.target.value }
                              : item,
                          );
                          void savePinnedSpaces(next);
                        }}
                        className="w-5 h-5 rounded-full bg-transparent cursor-pointer"
                      />
                      <button
                        type="button"
                        aria-label={`Retirer ${sp.label}`}
                        onClick={() => void unpinFolder(sp.folder_id)}
                        className="text-ink-muted hover:text-rose-400 cursor-pointer"
                      >
                        <IconTrash size={14} stroke={1.75} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          <section className="space-y-3">
            <h3 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-muted">
              Comportement & Cache
            </h3>

            <label className="flex flex-col gap-1 text-[12.5px] text-ink-secondary">
              <span>Action au clic sur un fichier</span>
              <select
                value={prefs.double_click_action}
                onChange={(e) => void updatePrefs({ double_click_action: e.target.value })}
                className="h-9 px-2.5 rounded-[10px] bg-surface border border-border-default text-[13px] text-ink"
              >
                <option value="quicklook">Aperçu rapide intégré (QuickLook)</option>
                <option value="download_open">Télécharger & Ouvrir dans Windows</option>
              </select>
            </label>

            <label className="flex flex-col gap-1 text-[12.5px] text-ink-secondary">
              <span>Politique en cas de doublon à l&apos;upload</span>
              <select
                aria-label="Politique en cas de doublon"
                value={prefs.conflict_policy}
                onChange={(e) => void updatePrefs({ conflict_policy: e.target.value })}
                className="h-9 px-2.5 rounded-[10px] bg-surface border border-border-default text-[13px] text-ink"
              >
                <option value="rename">Renommer automatiquement (recommandé)</option>
                <option value="version">Créer une nouvelle version</option>
                <option value="error">Ignorer / Signaler une erreur</option>
              </select>
            </label>

            <div className="flex items-center justify-between gap-2 rounded-[10px] bg-surface border border-border-subtle p-3">
              <div className="min-w-0">
                <div className="text-[12.5px] text-ink font-medium">Dossier de téléchargement</div>
                <div className="text-[11.5px] text-ink-muted truncate">
                  {prefs.download_dir || 'Téléchargements Windows par défaut'}
                </div>
              </div>
              <button
                type="button"
                onClick={() => void pickDownloadDir()}
                className="h-8 px-2.5 rounded-[8px] bg-tray border border-border-default text-[12px] text-ink-secondary hover:text-ink flex items-center gap-1 cursor-pointer shrink-0"
              >
                <IconFolder size={13} stroke={1.75} />
                Choisir
              </button>
            </div>

            <div className="rounded-[10px] bg-surface border border-border-subtle p-3 space-y-2.5">
              <div className="flex items-center justify-between text-[12.5px]">
                <span className="text-ink font-medium">Cache miniatures Rust</span>
                <span className="text-ink-secondary tabular-data">
                  {formatBytes(cacheStats.disk_bytes)} / {prefs.thumb_cache_mb} Mo
                </span>
              </div>
              <input
                type="range"
                min={256}
                max={4096}
                step={256}
                value={prefs.thumb_cache_mb}
                onChange={(e) => void updatePrefs({ thumb_cache_mb: Number(e.target.value) })}
                className="w-full accent-[var(--user-accent)] cursor-pointer"
              />
              <button
                type="button"
                onClick={() => void clearThumbCache()}
                className="w-full h-8 rounded-[8px] bg-tray border border-border-default hover:border-border-strong text-[12.5px] text-ink-secondary hover:text-ink transition-colors cursor-pointer"
              >
                Vider le cache
              </button>
            </div>

            <div className="rounded-[10px] bg-surface border border-border-subtle p-3 space-y-2">
              <div className="flex items-center justify-between text-[12.5px]">
                <span className="text-ink font-medium">Mises à jour</span>
                <span className="text-[11.5px] text-ink-muted">
                  {updateStatus === 'checking'
                    ? 'Vérification…'
                    : updateStatus === 'available'
                      ? `v${updateVersion} disponible`
                      : updateStatus === 'downloading'
                        ? `Téléchargement${updateProgress != null ? ` ${updateProgress}%` : '…'}`
                        : updateStatus === 'installing'
                          ? 'Installation…'
                          : updateStatus === 'up-to-date'
                            ? 'À jour'
                            : updateStatus === 'error'
                              ? 'Erreur'
                              : 'GitHub Releases'}
                </span>
              </div>
              {updateStatus === 'available' ? (
                <button
                  type="button"
                  onClick={() => void installAndRestart()}
                  style={{ backgroundColor: 'var(--user-accent)' }}
                  className="w-full h-8 rounded-[8px] text-[12.5px] font-medium text-white flex items-center justify-center gap-1.5 hover:opacity-90 cursor-pointer"
                >
                  <IconDownload size={13.5} stroke={2} />
                  Installer v{updateVersion} et redémarrer
                </button>
              ) : (
                <button
                  type="button"
                  disabled={
                    updateStatus === 'checking' ||
                    updateStatus === 'downloading' ||
                    updateStatus === 'installing'
                  }
                  onClick={() => void checkForUpdate(false)}
                  className="w-full h-8 rounded-[8px] bg-tray border border-border-default hover:border-border-strong text-[12.5px] text-ink-secondary hover:text-ink transition-colors flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer"
                >
                  <IconRefresh size={13.5} stroke={1.75} />
                  Vérifier les mises à jour
                </button>
              )}
            </div>
          </section>
        </div>
      </motion.aside>
    </div>
  );
}
