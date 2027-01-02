import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ScrollRow } from './ScrollRow';

// jsdom has no layout, so the row's size is stubbed: 200px visible of 500px.
function size(visible: number, total: number) {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(visible);
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(total);
}

afterEach(() => { vi.restoreAllMocks(); });

describe('<ScrollRow />', () => {
  it('shows no cue when everything fits', () => {
    size(500, 500);
    render(<ScrollRow><span>Overview</span></ScrollRow>);
    expect(screen.queryByTestId('scroll-start')).not.toBeInTheDocument();
    expect(screen.queryByTestId('scroll-end')).not.toBeInTheDocument();
  });

  it('points to the side that has more, and updates after scrolling', () => {
    size(200, 500);
    render(<ScrollRow role="tablist"><span>Overview</span></ScrollRow>);
    expect(screen.getByTestId('scroll-end')).toBeInTheDocument();
    expect(screen.queryByTestId('scroll-start')).not.toBeInTheDocument();
    const row = screen.getByRole('tablist');
    row.scrollLeft = 300;
    fireEvent.scroll(row);
    expect(screen.getByTestId('scroll-start')).toBeInTheDocument();
    expect(screen.queryByTestId('scroll-end')).not.toBeInTheDocument();
  });

  it('scrolls when the cue is pressed, without animation for reduced motion', () => {
    size(200, 500);
    const scrollBy = vi.fn();
    HTMLElement.prototype.scrollBy = scrollBy as typeof HTMLElement.prototype.scrollBy;
    window.matchMedia = vi.fn().mockReturnValue({ matches: true }) as unknown as typeof window.matchMedia;
    render(<ScrollRow><span>Overview</span></ScrollRow>);
    fireEvent.click(screen.getByTestId('scroll-end'));
    expect(scrollBy).toHaveBeenCalledWith({ left: 120, behavior: 'auto' });
  });
});
