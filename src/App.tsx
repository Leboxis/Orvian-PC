import { useEffect } from 'react';
import { listen } from '@tauri-apps/api/event';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { Sidebar } from './components/Sidebar';
import { SubHeaderBar } from './components/SubHeaderBar';
import { TokenOnboardingModal } from './components/TokenOnboardingModal';
import { Topbar } from './components/Topbar';
import { api } from './lib/tauri';
import { useDriveStore } from './stores/driveStore';
import { usePrefsStore } from './stores/prefsStore';

export default function App() {
  const authenticated = useDriveStore((s) => s.authenticated);
  const authChecked = useDriveStore((s) => s.authChecked);
  const bootstrap = useDriveStore((s) => s.bootstrap);
  const setAuthenticated = useDriveStore((s) => s.setAuthenticated);
  const refreshCurrent = useDriveStore((s) => s.refreshCurrent);
  const breadcrumbs = useDriveStore((s) => s.breadcrumbs);
  const handleTransferEvent = useDriveStore((s) => s.handleTransferEvent);

  const loadPrefs = usePrefsStore((s) => s.loadPrefs);

  useEffect(() => {
    void loadPrefs();
    void bootstrap();
  }, [bootstrap, loadPrefs]);

  useEffect(() => {
    let unlistenAuth: (() => void) | undefined;
    let unlistenFolder: (() => void) | undefined;
    void listen('auth-required', () => setAuthenticated(false))
      .then((u) => {
        unlistenAuth = u;
      })
      .catch(() => {});
    void listen<number>('folder-updated', () => {
      void refreshCurrent();
    })
      .then((u) => {
        unlistenFolder = u;
      })
      .catch(() => {});
    return () => {
      unlistenAuth?.();
      unlistenFolder?.();
    };
  }, [refreshCurrent, setAuthenticated]);

  const handleNewFolder = async () => {
    const name = window.prompt('Nom du nouveau dossier :');
    if (!name?.trim()) return;
    const parentId = breadcrumbs[breadcrumbs.length - 1]?.id ?? 1;
    await api.createFolder(parentId, name.trim());
    await refreshCurrent();
  };

  const handleImport = async () => {
    const selected = await openDialog({ multiple: true, directory: false });
    if (!selected) return;
    const paths = Array.isArray(selected) ? selected : [selected];
    const destId = breadcrumbs[breadcrumbs.length - 1]?.id ?? 1;
    const txId = `up-${Date.now()}`;
    await api.uploadLocalPaths(txId, paths, destId, handleTransferEvent);
    await refreshCurrent();
  };

  return (
    <div
      data-testid="orvian-shell"
      className="h-screen w-screen bg-backdrop p-0 flex overflow-hidden text-ink"
    >
      <div className="flex-1 flex min-w-0 bg-canvas overflow-hidden">
        <Sidebar onNewFolder={() => void handleNewFolder()} onImport={() => void handleImport()} />
        <div className="flex-1 flex flex-col min-w-0 bg-canvas relative">
          <Topbar />
          <SubHeaderBar />
          <main className="flex-1 min-h-0 overflow-hidden px-6 pb-4" />
        </div>
      </div>

      {authChecked && !authenticated && <TokenOnboardingModal />}
    </div>
  );
}
