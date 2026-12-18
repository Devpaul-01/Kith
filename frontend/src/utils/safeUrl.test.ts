import { describe, it, expect, vi, afterEach } from 'vitest';
import { safeHttpUrl, openSafeUrl } from './safeUrl';

describe('safeHttpUrl', () => {
  it.each([
    'javascript:alert(document.domain)',
    'JaVaScRiPt:alert(1)',
    ' javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'blob:https://example.com/uuid',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
    '//example.com/x',
    'not a url',
    '',
    null,
    undefined,
    42,
  ])('rejects %p', (value) => {
    expect(safeHttpUrl(value)).toBeNull();
  });

  it('accepts https URLs', () => {
    expect(safeHttpUrl('https://abc.supabase.co/storage/v1/object/public/kith-files/a.png'))
      .toBe('https://abc.supabase.co/storage/v1/object/public/kith-files/a.png');
  });
});

describe('openSafeUrl', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('opens a safe URL with noopener,noreferrer', () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    expect(openSafeUrl('https://example.com/a.pdf')).toBe(true);
    expect(open).toHaveBeenCalledWith('https://example.com/a.pdf', '_blank', 'noopener,noreferrer');
  });

  it('never calls window.open for a javascript: URL', () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    expect(openSafeUrl('javascript:alert(1)')).toBe(false);
    expect(open).not.toHaveBeenCalled();
  });
});
