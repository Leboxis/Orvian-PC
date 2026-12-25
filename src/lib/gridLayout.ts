export type GridVariant = 'grid' | 'mosaic';

export interface GridRowEntry<T> {
  item: T;
  span: number;
  column: number;
}

export interface GridRow<T> {
  entries: GridRowEntry<T>[];
}

const MOSAIC_WIDE_SPAN = 16;
const MOSAIC_BASE_SPAN = 11;

export function getMosaicTrackCount(columns: number, rowIndex: number): number {
  const cols = Number.isFinite(columns) ? Math.max(1, Math.floor(columns)) : 1;
  if (cols === 1) return 1;
  if (cols === 2) return rowIndex % 2 === 0 ? MOSAIC_WIDE_SPAN : MOSAIC_BASE_SPAN * 2;
  return MOSAIC_WIDE_SPAN + MOSAIC_BASE_SPAN * (cols - 2);
}

function makeRow<T>(items: T[], spans: number[]): GridRow<T> {
  let column = 0;
  return {
    entries: items.map((item, index) => {
      const span = spans[index] ?? 1;
      const entry = { item, span, column };
      column += span;
      return entry;
    }),
  };
}

export function packGridRows<T>(
  items: T[],
  columns: number,
  variant: GridVariant,
): GridRow<T>[] {
  const cols = Number.isFinite(columns) ? Math.max(1, Math.floor(columns)) : 1;

  if (variant === 'grid' || cols === 1) {
    const rows: GridRow<T>[] = [];
    for (let start = 0; start < items.length; start += cols) {
      const rowItems = items.slice(start, start + cols);
      rows.push(makeRow(rowItems, rowItems.map(() => 1)));
    }
    return rows;
  }

  const rows: GridRow<T>[] = [];
  let itemIndex = 0;
  let rowIndex = 0;

  while (itemIndex < items.length) {
    let spans: number[];
    if (cols === 2) {
      spans = rowIndex % 2 === 0 ? [MOSAIC_WIDE_SPAN] : [MOSAIC_BASE_SPAN, MOSAIC_BASE_SPAN];
    } else {
      const wideIndex = rowIndex % 2 === 0 ? 0 : cols - 2;
      spans = Array.from({ length: cols - 1 }, (_, index) =>
        index === wideIndex ? MOSAIC_WIDE_SPAN : MOSAIC_BASE_SPAN,
      );
    }

    const rowItems = items.slice(itemIndex, itemIndex + spans.length);
    rows.push(makeRow(rowItems, spans.slice(0, rowItems.length)));
    itemIndex += rowItems.length;
    rowIndex += 1;
  }

  return rows;
}

export function getMosaicNavigationItem<T extends { id: number }>(
  items: T[],
  focusedId: number | null,
  columns: number,
  direction: -1 | 1,
): T | undefined {
  const rows = packGridRows(items, columns, 'mosaic');
  if (rows.length === 0) return undefined;
  if (focusedId == null) return rows[0]?.entries[0]?.item;

  const rowIndex = rows.findIndex((row) =>
    row.entries.some((entry) => entry.item.id === focusedId),
  );
  if (rowIndex < 0) return rows[0]?.entries[0]?.item;

  const row = rows[rowIndex];
  const current = row?.entries.find((entry) => entry.item.id === focusedId);
  if (!row || !current) return undefined;

  const targetRow = rows[rowIndex + direction];
  if (!targetRow) return current.item;

  const currentCenter = current.column + current.span / 2;
  let closest: GridRowEntry<T> | undefined;
  let closestDistance = Number.POSITIVE_INFINITY;
  for (const entry of targetRow.entries) {
    const distance = Math.abs(entry.column + entry.span / 2 - currentCenter);
    if (distance < closestDistance) {
      closest = entry;
      closestDistance = distance;
    }
  }
  return closest?.item;
}
