import '@testing-library/jest-dom/vitest';
import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Avatar } from './Avatar';

describe('<Avatar /> (PROF-06)', () => {
  it('shows the image when there is a URL', () => {
    render(<Avatar src="https://storage.test/sign/a.png" name="Ada Lovelace" />);
    expect(screen.getByRole('img', { name: 'Ada Lovelace' })).toHaveAttribute('src', 'https://storage.test/sign/a.png');
  });

  it('shows initials when there is no URL', () => {
    render(<Avatar src={null} name="Ada Lovelace" />);
    expect(screen.getByText('AL')).toBeInTheDocument();
  });

  it('falls back to initials when the image cannot load, and tries again for a new URL', () => {
    const { rerender } = render(<Avatar src="https://storage.test/expired.png" name="Ada Lovelace" />);
    fireEvent.error(screen.getByRole('img'));
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(screen.getByText('AL')).toBeInTheDocument();

    rerender(<Avatar src="https://storage.test/fresh.png" name="Ada Lovelace" />);
    expect(screen.getByRole('img')).toHaveAttribute('src', 'https://storage.test/fresh.png');
  });
});
