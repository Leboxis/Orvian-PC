import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { FileCard } from '../components/FileCard';
import { FileGrid } from '../components/FileGrid';
import { Sidebar } from '../components/Sidebar';
import { getMosaicNavigationItem, getMosaicTrackCount, packGridRows } from '../lib/gridLayout';
import { api, type Category, type FileItem } from '../lib/tauri';
import { useDriveStore } from '../stores/driveStore';
import { DEFAULT_PREFS, usePrefsStore } from '../stores/prefsStore';

const items = Array.from({ length: 17 }, (_, id) => ({ id }));
const sampleFile: FileItem = {
  id: 42,
  name: 'Banner.png',
  type: 'file',
  parent_id: 1,
  size: 204800,
  last_modified_at: 1700000000,
  has_thumbnail: true,
  mime_type: 'image/png',
  is_favorite: false,
  categories: [{ category_id: 7 }],
};
const sampleCategories: Category[] = [
  { id: 7, name: 'Design', color: '#8B5CF6', is_predefined: false },
];

function spans(rows: ReturnType<typeof packGridRows<(typeof items)[number]>>) {
  return rows.map((row) => row.entries.map((entry) => entry.span));
}

afterEach(() => {
  vi.restoreAllMocks();
  useDriveStore.getState().setViewMode('grid');
  usePrefsStore.setState({ prefs: DEFAULT_PREFS });
});

describe('mosaic layout', () => {
  it('keeps the classic grid rows unchanged', () => {
    const rows = packGridRows(items, 4, 'grid');
    expect(spans(rows)).toEqual([
      [1, 1, 1, 1],
      [1, 1, 1, 1],
      [1, 1, 1, 1],
      [1, 1, 1, 1],
      [1],
    ]);
    expect(rows.flatMap((row) => row.entries.map((entry) => entry.item.id))).toEqual(
      items.map((item) => item.id),
    );
  });

  it('uses a 16:11 ratio and alternates wide cards on the left and right', () => {
    const rows = packGridRows(items, 3, 'mosaic');
    expect(spans(rows).slice(0, 4)).toEqual([[16, 11], [11, 16], [16, 11], [11, 16]]);
    expect(rows[0]?.entries.map((entry) => entry.column)).toEqual([0, 16]);
    expect(rows[1]?.entries.map((entry) => entry.column)).toEqual([0, 11]);
  });

  it.each([1, 2, 3, 4, 5, 6, 7])('packs every item without gaps with %i columns', (cols) => {
    const rows = packGridRows(items, cols, 'mosaic');
    expect(rows.flatMap((row) => row.entries.map((entry) => entry.item.id))).toEqual(
      items.map((item) => item.id),
    );
    for (const [rowIndex, row] of rows.entries()) {
      const trackCount = getMosaicTrackCount(cols, rowIndex);
      const usedColumns = row.entries.reduce((total, entry) => total + entry.span, 0);
      if (rowIndex < rows.length - 1) expect(usedColumns).toBe(trackCount);
      for (const entry of row.entries) {
        expect(entry.span).toBeGreaterThanOrEqual(1);
        expect(entry.span).toBeLessThanOrEqual(trackCount);
        expect(entry.column).toBeGreaterThanOrEqual(0);
        expect(entry.column + entry.span).toBeLessThanOrEqual(trackCount);
      }
    }
  });

  it('moves vertically to the nearest card center and stops at boundaries', () => {
    const verticalItems = Array.from({ length: 8 }, (_, id) => ({ id }));
    expect(getMosaicNavigationItem(verticalItems, 0, 3, 1)?.id).toBe(2);
    expect(getMosaicNavigationItem(verticalItems, 1, 3, 1)?.id).toBe(3);
    expect(getMosaicNavigationItem(verticalItems, 2, 3, -1)?.id).toBe(0);
    expect(getMosaicNavigationItem(verticalItems, 0, 3, -1)?.id).toBe(0);
    expect(getMosaicNavigationItem(verticalItems, null, 3, 1)?.id).toBe(0);
  });
});

describe('mosaic integration', () => {
  it('keeps card click and context menu interactions without expanding the card', () => {
    const onClick = vi.fn();
    const onContextMenu = vi.fn();
    render(
      <FileCard
        variant="mosaic"
        id={sampleFile.id}
        name={sampleFile.name}
        kind={sampleFile.type}
        size={sampleFile.size ?? 0}
        hasThumbnail={sampleFile.has_thumbnail}
        isFavorite={sampleFile.is_favorite}
        color={sampleFile.color ?? null}
        categoryIds={[7]}
        categories={sampleCategories}
        aspect="4:3"
        showSize
        showCategories
        showExtension={false}
        selected={false}
        focused
        onClick={onClick}
        onDoubleClick={vi.fn()}
        onContextMenu={onContextMenu}
      />,
    );

    const card = screen.getByRole('gridcell');
    expect(card.className).toContain('h-full');
    expect(card.className).toContain('rounded-[16px]');
    expect(card).toHaveClass('ring-2');
    expect(card).not.toHaveClass('ring-inset');
    expect(screen.getByText('Banner.png')).toHaveClass('text-white');
    expect(screen.getByText('Banner.png')).toHaveStyle({
      textShadow: '0 1px 3px rgba(0,0,0,0.95)',
    });
    expect(screen.getByText('Banner.png').parentElement).toHaveClass('pt-4', 'pb-2');
    expect(screen.getByText('Banner.png').parentElement).not.toHaveClass('pt-10');
    fireEvent.click(card);
    fireEvent.contextMenu(card, { clientX: 10, clientY: 20 });
    expect(onClick).toHaveBeenCalledWith(42, expect.anything());
    expect(onContextMenu).toHaveBeenCalledWith(42, expect.anything());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('renders alternating spans with accessible rows and preserves opening', async () => {
    const gridItems = Array.from({ length: 6 }, (_, index) => ({
      ...sampleFile,
      id: index + 1,
      name: `Image ${index + 1}.png`,
    }));
    const onOpenItem = vi.fn();
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(660);
    render(
      <FileGrid
        variant="mosaic"
        items={gridItems}
        categories={sampleCategories}
        onOpenItem={onOpenItem}
        onContextMenu={vi.fn()}
        onDropMove={vi.fn()}
      />,
    );

    const rows = await screen.findAllByRole('row');
    expect(rows.length).toBeGreaterThanOrEqual(2);
    const firstCells = within(rows[0]!).getAllByRole('gridcell');
    const secondCells = within(rows[1]!).getAllByRole('gridcell');
    expect(firstCells.map((cell) => cell.parentElement?.style.gridColumn)).toEqual([
      'span 16',
      'span 11',
      'span 11',
    ]);
    expect(secondCells.map((cell) => cell.parentElement?.style.gridColumn)).toEqual([
      'span 11',
      'span 11',
      'span 16',
    ]);
    expect(rows[0]?.style.gridTemplateColumns).toContain('repeat(38');
    expect(rows[1]?.style.gridTemplateColumns).toContain('repeat(38');
    expect(firstCells[0]?.parentElement).toHaveAttribute('role', 'presentation');

    fireEvent.click(firstCells[0]!);
    expect(onOpenItem).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }));
  });

  it('selects mosaic from the sidebar', async () => {
    render(<Sidebar onNewFolder={vi.fn()} />);
    const button = screen.getByRole('button', { name: 'Vue mosaïque' });
    fireEvent.click(button);
    expect(useDriveStore.getState().viewMode).toBe('mosaic');
    await waitFor(() => expect(button).toHaveAttribute('aria-pressed', 'true'));
  });

  it('restores mosaic as the default view', async () => {
    vi.spyOn(api, 'getPreferences').mockResolvedValue({
      ...DEFAULT_PREFS,
      default_view: 'mosaic',
    });
    vi.spyOn(api, 'getPinnedSpaces').mockResolvedValue([]);
    vi.spyOn(api, 'getCacheStats').mockResolvedValue({ disk_bytes: 0, limit_mb: 512 });

    await usePrefsStore.getState().loadPrefs();

    expect(useDriveStore.getState().viewMode).toBe('mosaic');
  });
});
