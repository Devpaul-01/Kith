import toast from 'react-hot-toast';

export const showToast = {
  success: (m: string) => toast.success(m, { duration: 3500 }),
  error: (m: string) => toast.error(m, { duration: 5000 }),
  // react-hot-toast has no .info(); callers (AddFromGroupModal, InvitePage) were calling it.
  info: (m: string) => toast(m, { icon: 'ℹ️', duration: 4000 }),
  loading: (m: string) => toast.loading(m),
  dismiss: (id?: string) => toast.dismiss(id),
};

export default showToast;
