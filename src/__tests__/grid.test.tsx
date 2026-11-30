import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { FileCard } from '../components/FileCard';
import { ContextMenu } from '../components/ContextMenu';
import { Topbar } from '../components/Topbar';
import type { Category, FileItem } from '../lib/tauri';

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

describe('Task 7: 120Hz FileCard, Density Slider & ContextMenu', () => {
  it('FileCard uses kdrive-thumb:// binary URL without base64 and displays tabular metadata', () => {
    render(
      <FileCard
        id={sampleFile.id}
        name={sampleFile.name}
        kind={sampleFile.type}
        size={sampleFile.size ?? 0}
        modifiedAt={sampleFile.last_modified_at ?? 0}
        hasThumbnail={sampleFile.has_thumbnail}
        isFavorite={sampleFile.is_favorite}
        color={sampleFile.color ?? null}
        categoryIds={[7]}
        categories={sampleCategories}
        aspect="16:10"
        showSize
        showDate
        showCategories
        showExtension={false}
        selected={false}
        focused={false}
        onClick={vi.fn()}
        onDoubleClick={vi.fn()}
        onContextMenu={vi.fn()}
      />,
    );

    const img = screen.getByRole('img', { name: 'Banner.png' });
    expect(img.getAttribute('src')).toBe('kdrive-thumb://localhost/42?w=360&h=240');
    expect(img.getAttribute('src')).not.toContain('data:');
    expect(screen.getByText('Design')).toBeInTheDocument();
  });

  it('ContextMenu exposes basic actions and NEVER renders share link actions', () => {
    render(
      <ContextMenu
        item={sampleFile}
        position={{ x: 100, y: 100 }}
        categories={sampleCategories}
        isPinned={false}
        onClose={vi.fn()}
        onQuickLook={vi.fn()}
        onDownload={vi.fn()}
        onRename={vi.fn()}
        onDuplicate={vi.fn()}
        onToggleFavorite={vi.fn()}
        onToggleCategory={vi.fn()}
        onTogglePin={vi.fn()}
        onTrash={vi.fn()}
      />,
    );

    expect(screen.getByText(/Aperçu rapide/i)).toBeInTheDocument();
    expect(screen.getByText(/Télécharger/i)).toBeInTheDocument();
    expect(screen.getByText(/Renommer/i)).toBeInTheDocument();
    expect(screen.getByText(/Mettre à la corbeille/i)).toBeInTheDocument();
    expect(screen.getByText('Design')).toBeInTheDocument();
    expect(screen.queryByText(/partag/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/lien/i)).not.toBeInTheDocument();
  });

  it('Density slider updates --grid-card-min CSS variable on root', () => {
    render(<Topbar />);
    const slider = screen.getByLabelText(/Taille des cartes de la grille/i);
    fireEvent.change(slider, { target: { value: '248' } });
    expect(document.documentElement.style.getPropertyValue('--grid-card-min')).toBe('248px');
  });
});
