import { describe, it, expect } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import App from '../App';

describe('Orvian shell smoke test', () => {
  it('renders the Orvian shell container', async () => {
    await act(async () => {
      render(<App />);
      await Promise.resolve();
    });
    expect(screen.getByTestId('orvian-shell')).toBeInTheDocument();
  });
});
