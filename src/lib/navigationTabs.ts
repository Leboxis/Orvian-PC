import type { Category } from './tauri';
import type { BreadcrumbNode, DriveState } from '../stores/driveTypes';

/**
 * State owned by a navigation tab. Authentication, transfers, categories and
 * media metadata deliberately remain shared by the application shell.
 */
export interface NavigationTabSnapshot {
  view: DriveState['view'];
  activeCategoryId: DriveState['activeCategoryId'];
  activeCategoryIds: DriveState['activeCategoryIds'];
  rootFolder: DriveState['rootFolder'];
  breadcrumbs: DriveState['breadcrumbs'];
  folderOrigin: DriveState['folderOrigin'];
  trashBreadcrumbs: DriveState['trashBreadcrumbs'];
  items: DriveState['items'];
  loading: DriveState['loading'];
  loadingMore: DriveState['loadingMore'];
  hasMore: DriveState['hasMore'];
  nextCursor: DriveState['nextCursor'];
  totalCount: DriveState['totalCount'];
  totalCountComplete: DriveState['totalCountComplete'];
  totalCountKey: DriveState['totalCountKey'];
  filteredTotalCount: DriveState['filteredTotalCount'];
  error: DriveState['error'];
  sortBy: DriveState['sortBy'];
  sortDir: DriveState['sortDir'];
  fileTypeFilter: DriveState['fileTypeFilter'];
  videoOrientationFilter: DriveState['videoOrientationFilter'];
  videoQualityFilter: DriveState['videoQualityFilter'];
  viewMode: DriveState['viewMode'];
  visibleColumns: DriveState['visibleColumns'];
  selectedIds: DriveState['selectedIds'];
  selectAllMode: DriveState['selectAllMode'];
  excludedIds: DriveState['excludedIds'];
  focusedId: DriveState['focusedId'];
  revealItemId: DriveState['revealItemId'];
  localFilter: DriveState['localFilter'];
  searchQuery: DriveState['searchQuery'];
  searchApiQuery: DriveState['searchApiQuery'];
  searchClientMatch: DriveState['searchClientMatch'];
  searchScope: DriveState['searchScope'];
  searchDirectoryId: DriveState['searchDirectoryId'];
  searchDirectoryName: DriveState['searchDirectoryName'];
  searchOrigin: DriveState['searchOrigin'];
}

export interface NavigationTab {
  id: string;
  snapshot: NavigationTabSnapshot;
}

export function captureNavigationTabSnapshot(state: DriveState): NavigationTabSnapshot {
  return {
    view: state.view,
    activeCategoryId: state.activeCategoryId,
    activeCategoryIds: state.activeCategoryIds,
    rootFolder: state.rootFolder,
    breadcrumbs: state.breadcrumbs,
    folderOrigin: state.folderOrigin,
    trashBreadcrumbs: state.trashBreadcrumbs,
    items: state.items,
    loading: state.loading,
    loadingMore: state.loadingMore,
    hasMore: state.hasMore,
    nextCursor: state.nextCursor,
    totalCount: state.totalCount,
    totalCountComplete: state.totalCountComplete,
    totalCountKey: state.totalCountKey,
    filteredTotalCount: state.filteredTotalCount,
    error: state.error,
    sortBy: state.sortBy,
    sortDir: state.sortDir,
    fileTypeFilter: state.fileTypeFilter,
    videoOrientationFilter: state.videoOrientationFilter,
    videoQualityFilter: state.videoQualityFilter,
    viewMode: state.viewMode,
    visibleColumns: state.visibleColumns,
    selectedIds: state.selectedIds,
    selectAllMode: state.selectAllMode,
    excludedIds: state.excludedIds,
    focusedId: state.focusedId,
    revealItemId: state.revealItemId,
    localFilter: state.localFilter,
    searchQuery: state.searchQuery,
    searchApiQuery: state.searchApiQuery,
    searchClientMatch: state.searchClientMatch,
    searchScope: state.searchScope,
    searchDirectoryId: state.searchDirectoryId,
    searchDirectoryName: state.searchDirectoryName,
    searchOrigin: state.searchOrigin,
  };
}

/** Clone mutable containers when putting a snapshot back into the live store. */
export function restoreNavigationTabSnapshot(
  snapshot: NavigationTabSnapshot,
): Partial<DriveState> {
  return {
    ...snapshot,
    activeCategoryIds: [...snapshot.activeCategoryIds],
    rootFolder: { ...snapshot.rootFolder },
    breadcrumbs: snapshot.breadcrumbs.map((crumb) => ({ ...crumb })),
    folderOrigin: snapshot.folderOrigin
      ? {
          ...snapshot.folderOrigin,
          categoryIds: [...snapshot.folderOrigin.categoryIds],
        }
      : null,
    trashBreadcrumbs: snapshot.trashBreadcrumbs.map((crumb) => ({ ...crumb })),
    items: [...snapshot.items],
    selectedIds: new Set(snapshot.selectedIds),
    excludedIds: new Set(snapshot.excludedIds),
    searchOrigin: snapshot.searchOrigin
      ? {
          ...snapshot.searchOrigin,
          activeCategoryIds: [...snapshot.searchOrigin.activeCategoryIds],
        }
      : null,
    resolvingSelection: false,
    quickLookId: null,
    quickLookAdHoc: null,
    pickingRandom: false,
  };
}

export function navigationTabTitle(
  snapshot: NavigationTabSnapshot,
  categories: readonly Category[] = [],
): string {
  switch (snapshot.view) {
    case 'drive':
      return snapshot.breadcrumbs.at(-1)?.name ?? snapshot.rootFolder.name;
    case 'trash':
      return snapshot.trashBreadcrumbs.at(-1)?.name ?? 'Corbeille';
    case 'search':
      return snapshot.searchQuery.trim()
        ? `Recherche : ${snapshot.searchQuery.trim()}`
        : 'Recherche';
    case 'categories': {
      if (snapshot.activeCategoryIds.length === 0) return 'Catégories';
      const names = snapshot.activeCategoryIds
        .map((id) => categories.find((category) => category.id === id)?.name)
        .filter((name): name is string => Boolean(name));
      return names.length > 0 ? `Catégories · ${names.join(' + ')}` : 'Catégories';
    }
    case 'recents':
      return 'Récents';
    case 'favorites':
      return 'Favoris';
    case 'storage':
      return 'Stockage';
    default:
      return 'Orvian';
  }
}

export function navigationTabDescription(
  snapshot: NavigationTabSnapshot,
  categories: readonly Category[] = [],
): string {
  const title = navigationTabTitle(snapshot, categories);
  if (snapshot.view === 'drive') {
    return snapshot.breadcrumbs.map((crumb: BreadcrumbNode) => crumb.name).join(' / ') || title;
  }
  if (snapshot.view === 'trash') {
    return snapshot.trashBreadcrumbs.map((crumb) => crumb.name).join(' / ') || title;
  }
  return title;
}
