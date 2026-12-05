import { describe, it, expect, vi, beforeEach } from 'vitest';

const { toast } = vi.hoisted(() => {
  const fn: any = vi.fn(() => 'id-info');
  fn.success = vi.fn(() => 'id-ok'); fn.error = vi.fn(() => 'id-err'); fn.loading = vi.fn(() => 'id-load'); fn.dismiss = vi.fn();
  return { toast: fn };
});
vi.mock('react-hot-toast', () => ({ default: toast }));

import showToast from './toast';

beforeEach(() => { vi.clearAllMocks(); });

describe('showToast', () => {
  it('exposes info(), which the app calls (it used to be undefined -> TypeError)', () => {
    expect(typeof showToast.info).toBe('function');
    showToast.info('All members were already participants');
    expect(toast).toHaveBeenCalledWith('All members were already participants', expect.objectContaining({ icon: 'ℹ️' }));
  });

  it('success, error, loading and dismiss are unchanged', () => {
    showToast.success('ok'); showToast.error('bad'); showToast.loading('wait'); showToast.dismiss('x');
    expect(toast.success).toHaveBeenCalledWith('ok', { duration: 3500 });
    expect(toast.error).toHaveBeenCalledWith('bad', { duration: 5000 });
    expect(toast.loading).toHaveBeenCalledWith('wait');
    expect(toast.dismiss).toHaveBeenCalledWith('x');
  });
});
