import { format } from 'date-fns';
import { z } from 'zod';
import type { WorkspaceMember } from '@/types/models';

/** An admin who can actually sign in and act. The workspace must always keep one. */
export const isUsableAdmin = (m: WorkspaceMember) => m.role === 'admin' && m.is_active && Boolean(m.user_id);

/** Who the API accepts as the manager of a proxy member. */
export const canManageProxies = (m: WorkspaceMember) => m.role === 'admin' && m.is_active;

export const MIN_DATE_OF_BIRTH = '1900-01-01';
export const todayDate = () => format(new Date(), 'yyyy-MM-dd');

/** Optional value of a date input. Blank means "not known". */
export const dateOfBirthField = z
  .string()
  .optional()
  .nullable()
  .refine((v) => !v || v >= MIN_DATE_OF_BIRTH, 'Date of birth cannot be before 1900')
  .refine((v) => !v || v <= todayDate(), 'Date of birth cannot be in the future');
