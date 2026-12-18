import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ContainerCompletedCard } from './ContainerCompletedCard';

const item = (photos: any[]) => ({
  type: 'container_completed', date: '2026-01-01', title: 'Trip', description: null,
  photos, reference_id: 'c1', reference_type: 'container',
}) as any;

describe('ContainerCompletedCard outcome files (EP-24)', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('does not open or embed a stored javascript: URL', () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    const { container } = render(
      <ContainerCompletedCard item={item([{ url: 'javascript:alert(document.domain)', name: 'receipts.pdf', size: 10, mime_type: 'application/pdf' }])} />
    );
    fireEvent.click(screen.getByText(/View 1 outcome file/));
    fireEvent.click(screen.getByText('receipts.pdf'));
    expect(open).not.toHaveBeenCalled();
    expect(container.ownerDocument.querySelector('[src^="javascript:"]')).toBeNull();
  });

  it('does not embed a data: URL as an image', () => {
    render(<ContainerCompletedCard item={item([{ url: 'data:text/html,x', name: 'p.png', size: 10, mime_type: 'image/png' }])} />);
    fireEvent.click(screen.getByText(/View 1 outcome file/));
    expect(document.querySelector('img')).toBeNull();
  });

  it('opens a safe https file with noopener,noreferrer', () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    render(<ContainerCompletedCard item={item([{ url: 'https://abc.supabase.co/storage/v1/object/public/kith-files/a.pdf', name: 'a.pdf', size: 10, mime_type: 'application/pdf' }])} />);
    fireEvent.click(screen.getByText(/View 1 outcome file/));
    fireEvent.click(screen.getByText('a.pdf'));
    expect(open).toHaveBeenCalledWith('https://abc.supabase.co/storage/v1/object/public/kith-files/a.pdf', '_blank', 'noopener,noreferrer');
  });
});
