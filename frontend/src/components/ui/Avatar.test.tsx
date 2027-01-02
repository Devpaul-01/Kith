import '@testing-library/jest-dom/vitest';
import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Avatar, AvatarGroup } from './Avatar';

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

describe('<Avatar /> states', () => {
  it('keeps initials behind the picture until it has loaded', () => {
    render(<Avatar src="https://storage.test/a.png" name="Ada Lovelace" />);
    expect(screen.getByText('AL')).toBeInTheDocument();
    fireEvent.load(screen.getByRole('img'));
    expect(screen.queryByText('AL')).not.toBeInTheDocument();
  });

  it('is silent to screen readers when decorative', () => {
    const { container } = render(<Avatar src="https://storage.test/a.png" name="Ada" decorative />);
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(container.querySelector('img')).toHaveAttribute('alt', '');
  });

  it('copes with a blank or oddly spaced name', () => {
    render(<><Avatar name="   " /><Avatar name="  Ada   Lovelace " /></>);
    expect(screen.getByText('?')).toBeInTheDocument();
    expect(screen.getByText('AL')).toBeInTheDocument();
  });

  it('uses the same box size with and without a picture', () => {
    const { container } = render(<><Avatar name="A" size="sm" /><Avatar name="B" src="https://storage.test/b.png" size="sm" /></>);
    for (const box of Array.from(container.children)) expect(box.className).toContain('w-8 h-8');
  });
});

describe('<AvatarGroup />', () => {
  const people = ['Ada', 'Bola', 'Chidi', 'Dami', 'Eze', 'Femi'].map((name, i) => ({
    id: String(i), name, src: i < 2 ? `https://storage.test/${name}.png` : null,
  }));

  it('gives each person their own picture or initials, and counts the rest', () => {
    const { container } = render(<AvatarGroup people={people} />);
    expect(Array.from(container.querySelectorAll('img')).map((i) => i.getAttribute('src')))
      .toEqual(['https://storage.test/Ada.png', 'https://storage.test/Bola.png']);
    expect(screen.getByText('+2')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Ada, Bola, Chidi, Dami and 2 more' })).toBeInTheDocument();
  });

  it('renders nothing for an empty list', () => {
    const { container } = render(<AvatarGroup people={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
});
