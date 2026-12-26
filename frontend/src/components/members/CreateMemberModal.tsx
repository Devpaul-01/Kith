// components/members/CreateMemberModal.tsx
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';
import { memberService, type CreateMemberPayload } from '@/services/member.service';
import { KEYS } from '@/constants/queryKeys';
import { Modal } from '@/components/ui/Modal';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { Textarea } from '@/components/ui/Textarea';
import { Button } from '@/components/ui/Button';
import showToast from '@/lib/toast';
import { useWorkspaceStore } from '@/store/workspaceStore';
import { canManageProxies, dateOfBirthField, MIN_DATE_OF_BIRTH, todayDate } from '@/utils/member';
import type { WorkspaceMember } from '@/types/models';

const createMemberSchema = z.object({
  display_name: z.string().min(2, 'Display name is required').max(80),
  proxy_managed_by: z.string().min(1, 'Choose an admin'),
  relationship_to_head: z.string().max(100).optional().nullable(),
  relationship_category: z.enum(['blood', 'marriage', 'in_law', 'friend', 'other']).optional().default('other'),
  date_of_birth: dateOfBirthField,
  admin_notes: z.string().max(1000).optional().nullable(),
});

type CreateMemberForm = z.infer<typeof createMemberSchema>;

const RELATIONSHIP_CATEGORIES = [
  { value: 'blood', label: 'Blood Relative' },
  { value: 'marriage', label: 'Marriage / In-Law' },
  { value: 'in_law', label: 'In-Law' },
  { value: 'friend', label: 'Friend' },
  { value: 'other', label: 'Other' },
];

interface CreateMemberModalProps {
  open: boolean;
  onClose: () => void;
  workspaceId: string;
  admins?: WorkspaceMember[];
}

export function CreateMemberModal({ open, onClose, workspaceId, admins = [] }: CreateMemberModalProps) {
  const qc = useQueryClient();

  // The admin adding them looks after them unless they choose someone else.
  const myId = useWorkspaceStore((s) => s.member?.id) ?? '';

  const { register, handleSubmit, reset, formState: { errors } } = useForm<CreateMemberForm>({
    resolver: zodResolver(createMemberSchema),
    defaultValues: {
      proxy_managed_by: myId,
      relationship_category: 'other',
    },
  });

  // The admin list is still loading when the dialog first opens. A native select can't show a value
  // it has no option for, so the caller is listed from the start.
  const managerOptions = admins.filter(canManageProxies).map(a => ({ value: a.id, label: a.display_name }));
  if (myId && !managerOptions.some(o => o.value === myId)) managerOptions.unshift({ value: myId, label: 'You' });

  const createMutation = useMutation({
    mutationFn: (payload: CreateMemberPayload) => memberService.create(workspaceId, payload),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: KEYS.members(workspaceId) });
      showToast.success('Member added successfully');
      reset();
      onClose();
    },
    onError: (error: any) => {
      const message = error?.response?.data?.error?.message || 'Failed to add member';
      showToast.error(message);
    },
  });

  const onSubmit = (data: CreateMemberForm) => {
    createMutation.mutate({
      ...data,
      role: 'member',
      is_proxy: true,
      date_of_birth: data.date_of_birth || null,
    });
  };

  const handleClose = () => {
    reset();
    onClose();
  };

  return (
    <Modal open={open} onClose={handleClose} title="Add Member" size="lg">
      <div className="max-h-[calc(80vh-100px)] overflow-y-auto px-1">
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
          <Input
            label="Display Name *"
            placeholder="Full name"
            error={errors.display_name?.message}
            {...register('display_name')}
          />

          <p className="text-sm text-text-secondary">
            They won't have their own login, so an admin records for them. If they should sign in themselves, send an invite link instead.
          </p>

          <Select
            label="Managed By (Admin)"
            options={managerOptions}
            placeholder="Select an admin"
            error={errors.proxy_managed_by?.message}
            {...register('proxy_managed_by')}
          />

          {/* Relationship Fields */}
          <div className="grid grid-cols-2 gap-3">
            <Input
              label="Relationship to Head"
              placeholder="e.g., Son, Cousin, Friend"
              {...register('relationship_to_head')}
            />
            <Select
              label="Relationship Category"
              options={RELATIONSHIP_CATEGORIES}
              {...register('relationship_category')}
            />
          </div>

          <Input
            label="Date of Birth"
            type="date"
            min={MIN_DATE_OF_BIRTH}
            max={todayDate()}
            error={errors.date_of_birth?.message}
            {...register('date_of_birth')}
          />

          {/* Admin Notes - only visible to admins (but this modal is admin-only anyway) */}
          <Textarea
            label="Admin Notes (private)"
            placeholder="Internal notes about this member..."
            rows={2}
            {...register('admin_notes')}
          />

          <div className="flex gap-3 pt-2">
            <Button variant="secondary" fullWidth type="button" onClick={handleClose}>
              Cancel
            </Button>
            <Button fullWidth type="submit" loading={createMutation.isPending}>
              Add Member
            </Button>
          </div>
        </form>
      </div>
    </Modal>
  );
}