import { useCallback, useEffect, useRef, useState } from 'react';
import {
  captureNavigationTabSnapshot,
  restoreNavigationTabSnapshot,
  type NavigationTab,
} from '../lib/navigationTabs';
import { getIsPaginated, setIsPaginated, useDriveStore } from '../stores/driveStore';
import type { BreadcrumbNode } from '../stores/driveTypes';

let tabSequence = 0;

function nextTabId(): string {
  tabSequence += 1;
  return `tab-${Date.now().toString(36)}-${tabSequence}`;
}

function makeTab(): NavigationTab {
  return {
    id: nextTabId(),
    snapshot: captureNavigationTabSnapshot(useDriveStore.getState()),
  };
}

interface OpenInNewTabOptions {
  inTrash?: boolean;
  resetOrigin?: boolean;
}

export interface NavigationTabsApi {
  tabs: NavigationTab[];
  activeTabId: string;
  openInNewTab: (folder: BreadcrumbNode, options?: OpenInNewTabOptions) => void;
  openRootInNewTab: () => void;
  activateTab: (id: string) => void;
  closeTab: (id: string) => void;
  reorderTabs: (sourceId: string, targetId: string) => void;
}

/**
 * Keeps the existing drive store as the live, active-tab store. A snapshot is
 * saved on every store update and restored on tab switches. Switching also
 * invalidates the old request sequence so a late response cannot paint over
 * the newly selected tab.
 */
export function useNavigationTabs(enabled: boolean): NavigationTabsApi {
  const [tabs, setTabs] = useState<NavigationTab[]>(() => [makeTab()]);
  const tabsRef = useRef(tabs);
  const [activeTabId, setActiveTabId] = useState(() => tabs[0].id);
  const activeTabIdRef = useRef(activeTabId);
  const transitioningRef = useRef(false);
  const tabPaginatedRef = useRef(new Map<string, boolean>());
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const authenticated = useDriveStore((state) => state.authenticated);
  const wasAuthenticatedRef = useRef(authenticated);

  const commitTabs = useCallback((next: NavigationTab[]) => {
    tabsRef.current = next;
    setTabs(next);
  }, []);

  const commitActiveTab = useCallback((id: string) => {
    activeTabIdRef.current = id;
    setActiveTabId(id);
  }, []);

  const captureActiveTab = useCallback(() => {
    if (transitioningRef.current || !enabledRef.current) return;
    const activeId = activeTabIdRef.current;
    const snapshot = captureNavigationTabSnapshot(useDriveStore.getState());
    const next = tabsRef.current.map((tab) =>
      tab.id === activeId ? { ...tab, snapshot } : tab,
    );
    if (next.some((tab, index) => tab !== tabsRef.current[index])) {
      commitTabs(next);
    }
  }, [commitTabs]);

  useEffect(() => {
    if (!enabled) return;
    captureActiveTab();
    return useDriveStore.subscribe(() => captureActiveTab());
  }, [enabled, captureActiveTab]);

  // Disabling the feature leaves one ordinary navigation context behind.
  useEffect(() => {
    if (enabled) return;
    const id = activeTabIdRef.current;
    commitTabs([
      {
        id,
        snapshot: captureNavigationTabSnapshot(useDriveStore.getState()),
      },
    ]);
  }, [enabled, commitTabs]);

  // Do not retain files from an authenticated session after logout.
  useEffect(() => {
    const wasAuthenticated = wasAuthenticatedRef.current;
    wasAuthenticatedRef.current = authenticated;
    if (wasAuthenticated && !authenticated) {
      tabPaginatedRef.current.clear();
      const fresh = makeTab();
      transitioningRef.current = true;
      commitTabs([fresh]);
      commitActiveTab(fresh.id);
      transitioningRef.current = false;
    }
  }, [authenticated, commitActiveTab, commitTabs]);

  const restoreTab = useCallback(
    (tab: NavigationTab) => {
      const shouldRefresh = tab.snapshot.loading || tab.snapshot.loadingMore;
      transitioningRef.current = true;
      commitActiveTab(tab.id);
      const drive = useDriveStore.getState();
      drive.invalidatePendingRequests();
      setIsPaginated(tabPaginatedRef.current.get(tab.id) ?? false);
      useDriveStore.setState(restoreNavigationTabSnapshot(tab.snapshot));
      transitioningRef.current = false;
      captureActiveTab();
      if (shouldRefresh) void useDriveStore.getState().refreshCurrent();
    },
    [captureActiveTab, commitActiveTab],
  );

  const activateTab = useCallback(
    (id: string) => {
      if (!enabledRef.current || id === activeTabIdRef.current) return;
      const target = tabsRef.current.find((tab) => tab.id === id);
      if (!target) return;
      const currentSnapshot = captureNavigationTabSnapshot(useDriveStore.getState());
      const currentId = activeTabIdRef.current;
      tabPaginatedRef.current.set(currentId, getIsPaginated());
      commitTabs(
        tabsRef.current.map((tab) =>
          tab.id === currentId ? { ...tab, snapshot: currentSnapshot } : tab,
        ),
      );
      restoreTab(target);
    },
    [commitTabs, restoreTab],
  );

  const openInNewTab = useCallback(
    (folder: BreadcrumbNode, options: OpenInNewTabOptions = {}) => {
      const drive = useDriveStore.getState();
      if (!enabledRef.current) {
        if (options.inTrash) void drive.openTrashFolder(folder.id, folder.name);
        else void drive.openFolder(folder.id, folder.name, false, options.resetOrigin ?? false);
        return;
      }

      const currentSnapshot = captureNavigationTabSnapshot(drive);
      const currentId = activeTabIdRef.current;
      tabPaginatedRef.current.set(currentId, getIsPaginated());
      const fresh = { id: nextTabId(), snapshot: currentSnapshot };
      commitTabs([
        ...tabsRef.current.map((tab) =>
          tab.id === currentId ? { ...tab, snapshot: currentSnapshot } : tab,
        ),
        fresh,
      ]);
      commitActiveTab(fresh.id);
      transitioningRef.current = true;
      drive.invalidatePendingRequests();
      // A new tab must not inherit transient work or a modal from its source.
      useDriveStore.setState(restoreNavigationTabSnapshot(currentSnapshot));
      const navigation = options.inTrash
        ? drive.openTrashFolder(folder.id, folder.name)
        : drive.openFolder(folder.id, folder.name, false, options.resetOrigin ?? false);
      transitioningRef.current = false;
      captureActiveTab();
      void navigation;
    },
    [captureActiveTab, commitActiveTab, commitTabs],
  );

  const openRootInNewTab = useCallback(() => {
    const drive = useDriveStore.getState();
    openInNewTab(
      { id: drive.rootFolder.id, name: drive.rootFolder.name },
      { resetOrigin: true },
    );
  }, [openInNewTab]);

  const closeTab = useCallback(
    (id: string) => {
      if (!enabledRef.current || tabsRef.current.length <= 1) return;
      const index = tabsRef.current.findIndex((tab) => tab.id === id);
      if (index < 0) return;
      if (id !== activeTabIdRef.current) {
        tabPaginatedRef.current.delete(id);
        commitTabs(tabsRef.current.filter((tab) => tab.id !== id));
        return;
      }

      tabPaginatedRef.current.delete(id);
      const currentSnapshot = captureNavigationTabSnapshot(useDriveStore.getState());
      const remaining = tabsRef.current
        .map((tab) => (tab.id === id ? { ...tab, snapshot: currentSnapshot } : tab))
        .filter((tab) => tab.id !== id);
      const next = remaining[Math.min(index, remaining.length - 1)];
      commitTabs(remaining);
      if (next) restoreTab(next);
    },
    [commitTabs, restoreTab],
  );

  const reorderTabs = useCallback(
    (sourceId: string, targetId: string) => {
      if (sourceId === targetId) return;
      const next = [...tabsRef.current];
      const sourceIndex = next.findIndex((tab) => tab.id === sourceId);
      const targetIndex = next.findIndex((tab) => tab.id === targetId);
      if (sourceIndex < 0 || targetIndex < 0) return;
      const [moved] = next.splice(sourceIndex, 1);
      next.splice(targetIndex, 0, moved);
      commitTabs(next);
    },
    [commitTabs],
  );

  return {
    tabs,
    activeTabId,
    openInNewTab,
    openRootInNewTab,
    activateTab,
    closeTab,
    reorderTabs,
  };
}
