import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import App from '../App';

describe('Orvian shell smoke test', () => {
  it('renders the Orvian shell container', () => {
    render(<App />);
    expect(screen.getByTestId('orvian-shell')).toBeInTheDocument();
  });
});
