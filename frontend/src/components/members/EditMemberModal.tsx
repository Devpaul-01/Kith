// components/members/EditMemberModal.tsx
import { useState, useEffect } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';
import { memberService, type UpdateMemberPayload } from '@/services/member.service';
import { KEYS } from '@/constants/queryKeys';
import { Modal } from '@/components/ui/Modal';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { Textarea } from '@/components/ui/Textarea';
import { Button } from '@/components/ui/Button';
import { useIsAdmin } from '@/hooks/useIsAdmin';
import showToast from '@/lib/toast';
import { canManageProxies, dateOfBirthField, isUsableAdmin, MIN_DATE_OF_BIRTH, todayDate } from '@/utils/member';
import type { WorkspaceMember } from '@/types/models';

const editMemberSchema = z.object({
  display_name: z.string().min(2, 'Display name is required').max(80),
  role: z.enum(['admin', 'member']).optional(),
  is_proxy: z.boolean().optional(),
  proxy_managed_by: z.string().optional().nullable(),
  is_active: z.boolean().optional(),
  relationship_to_head: z.string().max(100).optional().nullable(),
  relationship_category: z.enum(['blood', 'marriage', 'in_law', 'friend', 'other']).optional(),
  date_of_birth: dateOfBirthField,
  admin_notes: z.string().max(1000).optional().nullable(),
});

type EditMemberForm = z.infer<typeof editMemberSchema>;
type Field = keyof EditMemberForm;

// Mirrors the API, which refuses a member's request that even mentions another field.
const MEMBER_FIELDS: Field[] = ['display_name', 'relationship_to_head', 'date_of_birth'];
const ADMIN_FIELDS: Field[] = [
  ...MEMBER_FIELDS,
  'relationship_category', 'role', 'is_proxy', 'proxy_managed_by', 'is_active', 'admin_notes',
];

const formValues = (member: WorkspaceMember): EditMemberForm => ({
  display_name: member.display_name,
  role: member.role,
  is_proxy: member.is_proxy,
  proxy_managed_by: member.proxy_managed_by || null,
  is_active: member.is_active,
  relationship_to_head: member.relationship_to_head || null,
  relationship_category: member.relationship_category || 'other',
  date_of_birth: member.date_of_birth || null,
  admin_notes: member.admin_notes || null,
});

/** Only what the user changed, so an edit never writes back values it merely displayed. */
function changedFields(next: EditMemberForm, before: EditMemberForm, fields: Field[]): UpdateMemberPayload {
  const blankToNull = (v: unknown) => (v === '' || v === undefined ? null : v);
  return Object.fromEntries(
    fields
      .filter((f) => next[f] !== undefined && blankToNull(next[f]) !== blankToNull(before[f]))
      .map((f) => [f, blankToNull(next[f])]),
  );
}

const RELATIONSHIP_CATEGORIES = [
  { value: 'blood', label: 'Blood Relative' },
  { value: 'marriage', label: 'Marriage / In-Law' },
  { value: 'in_law', label: 'In-Law' },
  { value: 'friend', label: 'Friend' },
  { value: 'other', label: 'Other' },
];

const ROLES = [
  { value: 'member', label: 'Member' },
  { value: 'admin', label: 'Admin' },
];

const ACTIVE_OPTIONS = [
  { value: 'true', label: 'Active' },
  { value: 'false', label: 'Inactive' },
];

interface EditMemberModalProps {
  open: boolean;
  onClose: () => void;
  member: WorkspaceMember;
  workspaceId: string;
  isSelf: boolean;
  admins?: WorkspaceMember[];
  onSuccess?: () => void;
}

export function EditMemberModal({ open, onClose, member, workspaceId, isSelf, admins = [], onSuccess }: EditMemberModalProps) {
  const qc = useQueryClient();
  const isAdmin = useIsAdmin();
  const [conflict, setConflict] = useState(false);

  const { register, handleSubmit, watch, setValue, reset, formState: { errors } } = useForm<EditMemberForm>({
    resolver: zodResolver(editMemberSchema),
    defaultValues: formValues(member),
  });

  const watchedIsProxy = watch('is_proxy');

  // Also runs when the member is re-read, so the form and its version stay in step.
  useEffect(() => {
    if (open) reset(formValues(member));
  }, [open, member]);

  useEffect(() => {
    if (!open) setConflict(false);
  }, [open]);

  const updateMutation = useMutation({
    mutationFn: (payload: UpdateMemberPayload) => memberService.update(workspaceId, member.id, payload),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: KEYS.members(workspaceId) });
      qc.invalidateQueries({ queryKey: KEYS.member(workspaceId, member.id) });
      qc.invalidateQueries({ queryKey: KEYS.profileHistory(workspaceId, member.id) });
      qc.invalidateQueries({ queryKey: KEYS.engagement(workspaceId) });
      showToast.success('Member updated successfully');
      onSuccess?.();
      onClose();
    },
    onError: (error: any) => {
      const message = error?.response?.data?.error?.message || 'Failed to update member';
      showToast.error(message);
      if (error?.response?.status === 409) {
        setConflict(true);
        qc.invalidateQueries({ queryKey: KEYS.member(workspaceId, member.id) });
      }
    },
  });

  const onSubmit = (data: EditMemberForm) => {
    setConflict(false);
    const next = { ...data, proxy_managed_by: data.is_proxy ? data.proxy_managed_by || null : null };
    const changes = changedFields(next, formValues(member), isAdmin ? ADMIN_FIELDS : MEMBER_FIELDS);
    if (Object.keys(changes).length === 0) {
      onClose();
      return;
    }
    updateMutation.mutate({ ...changes, version: member.updated_at });
  };

  const handleClose = () => {
    reset(formValues(member));
    onClose();
  };

  const usableAdmins = admins.filter(isUsableAdmin);
  // Determine if user can edit role (can't demote self if last admin)
  const canEditRole = !isSelf || (member.role === 'admin' && usableAdmins.length > 1);
  const isLastAdmin = isSelf && isUsableAdmin(member) && usableAdmins.length === 1;
  const hasOwnLogin = Boolean(member.user_id) && !member.is_proxy;

  const managerOptions = admins
    .filter((a) => canManageProxies(a) && a.id !== member.id)
    .map((a) => ({ value: a.id, label: a.display_name }));
  // Keep the current manager selectable even if they have since left, so it is shown as it is.
  if (member.proxy_managed_by && !managerOptions.some((o) => o.value === member.proxy_managed_by)) {
    const manager = member.proxy_manager;
    const label = !manager
      ? 'Current manager (unavailable)'
      : manager.status === 'active' ? manager.display_name : `${manager.display_name} (${manager.status})`;
    managerOptions.push({ value: member.proxy_managed_by, label });
  }

  return (
    <Modal open={open} onClose={handleClose} title={`Edit ${member.display_name}`} size="lg">
      <div className="max-h-[calc(80vh-100px)] overflow-y-auto px-1">
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
          {conflict && (
            <p role="alert" className="text-sm text-text-primary bg-yellow-50 border border-yellow-200 rounded-lg p-3">
              Someone else changed this member. The form now shows the latest details; make your change again.
            </p>
          )}

          <Input
            label="Display Name"
            placeholder="Full name"
            error={errors.display_name?.message}
            {...register('display_name')}
          />

          {isAdmin && (
            <>
              {/* Role - with warning for last admin */}
              <Select
                label="Role"
                options={ROLES}
                error={errors.role?.message}
                hint={watchedIsProxy ? 'Proxy members have no login, so they cannot be admins.' : undefined}
                disabled={!canEditRole || watchedIsProxy}
                {...register('role')}
              />
              {isLastAdmin && (
                <p className="text-xs text-warning -mt-2">You are the last admin. Promote another member first to change your role.</p>
              )}

              {/* Active Status - only for admins editing others */}
              {!isSelf && (
                <Select
                  label="Status"
                  options={ACTIVE_OPTIONS}
                  {...register('is_active', { setValueAs: (v) => v === true || v === 'true' })}
                />
              )}

              {/* Proxy Member Toggle */}
              <div>
                <label className="flex items-center gap-3 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    className="w-4 h-4 accent-primary"
                    checked={!!watchedIsProxy}
                    disabled={hasOwnLogin}
                    onChange={(e) => {
                      setValue('is_proxy', e.target.checked);
                      setValue('role', e.target.checked ? 'member' : member.role);
                    }}
                  />
                  <span className="text-sm text-text-primary">This is a proxy member (managed by an admin)</span>
                </label>
                {hasOwnLogin && (
                  <p className="text-xs text-text-secondary mt-1">
                    This person signs in with their own account, so they cannot be a proxy member.
                  </p>
                )}
              </div>

              {/* Proxy Managed By - only shown if is_proxy is true */}
              {watchedIsProxy && (
                <Select
                  label="Managed By (Admin)"
                  options={managerOptions}
                  placeholder="Select an admin"
                  error={errors.proxy_managed_by?.message}
                  {...register('proxy_managed_by')}
                />
              )}
            </>
          )}

          {/* Relationship Fields */}
          <div className="grid grid-cols-2 gap-3">
            <Input
              label="Relationship to Head"
              placeholder="e.g., Son, Cousin, Friend"
              {...register('relationship_to_head')}
            />
            {isAdmin && (
              <Select
                label="Relationship Category"
                options={RELATIONSHIP_CATEGORIES}
                {...register('relationship_category')}
              />
            )}
          </div>

          <Input
            label="Date of Birth"
            type="date"
            min={MIN_DATE_OF_BIRTH}
            max={todayDate()}
            error={errors.date_of_birth?.message}
            {...register('date_of_birth')}
          />

          {/* Admin Notes - only visible to admins editing others */}
          {isAdmin && !isSelf && (
            <Textarea
              label="Admin Notes (private)"
              placeholder="Internal notes about this member..."
              rows={2}
              {...register('admin_notes')}
            />
          )}

          <div className="flex gap-3 pt-2">
            <Button variant="secondary" fullWidth type="button" onClick={handleClose}>
              Cancel
            </Button>
            <Button fullWidth type="submit" loading={updateMutation.isPending}>
              Save Changes
            </Button>
          </div>
        </form>
      </div>
    </Modal>
  );
}
