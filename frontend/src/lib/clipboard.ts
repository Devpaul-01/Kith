import showToast from '@/lib/toast';

export async function copyText(text: string, done: string, failed: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    showToast.success(done);
    return true;
  } catch {
    showToast.error(failed);
    return false;
  }
}
