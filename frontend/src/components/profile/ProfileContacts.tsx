// components/profile/ProfileContacts.tsx
import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { authService } from '@/services/auth.service';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import showToast from '@/lib/toast';
import { parseApiError, userMessage } from '@/utils/errors';
import { Phone, MessageCircle, Instagram, Facebook, Twitter, Linkedin, Mail, Globe, Trash2, Plus, Pencil, CheckCircle } from 'lucide-react';
import type { UserContact } from '@/types/models';

const CONTACT_TYPES = [
  { value: 'email_secondary', label: 'Secondary Email', icon: Mail },
  { value: 'whatsapp', label: 'WhatsApp', icon: MessageCircle },
  { value: 'phone', label: 'Phone', icon: Phone },
  { value: 'telegram', label: 'Telegram', icon: MessageCircle },
  { value: 'signal', label: 'Signal', icon: MessageCircle },
  { value: 'instagram', label: 'Instagram', icon: Instagram },
  { value: 'facebook', label: 'Facebook', icon: Facebook },
  { value: 'twitter', label: 'Twitter/X', icon: Twitter },
  { value: 'linkedin', label: 'LinkedIn', icon: Linkedin },
  { value: 'custom', label: 'Custom', icon: Globe },
];

const getIcon = (type: string) => {
  const found = CONTACT_TYPES.find(t => t.value === type);
  if (found?.icon) return found.icon;
  return Globe;
};

interface ProfileContactsProps {
  userId: string;
}

// Mirrors the backend contact limits.
const MAX_VALUE = 200;
const MAX_LABEL = 80;
const MAX_COUNTRY_CODE = 10;

interface FormData { type: string; value: string; label: string; country_code: string; is_primary: boolean }
type FieldErrors = Partial<Record<'type' | 'value' | 'label' | 'country_code', string>>;

const EMPTY_FORM: FormData = { type: 'phone', value: '', label: '', country_code: '', is_primary: false };
const typeLabel = (type: string) => CONTACT_TYPES.find((t) => t.value === type)?.label ?? type;
const iconButton = 'p-2 rounded-lg text-text-secondary transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-1';

export function ProfileContacts({ userId }: ProfileContactsProps) {
  const qc = useQueryClient();
  const [showModal, setShowModal] = useState(false);
  const [editingContact, setEditingContact] = useState<UserContact | null>(null);
  const [deletingContact, setDeletingContact] = useState<UserContact | null>(null);
  const [formData, setFormData] = useState<FormData>(EMPTY_FORM);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});

  const { data, isLoading } = useQuery({
    queryKey: ['user-contacts', userId],
    queryFn: () => authService.getUserContacts(),
  });

  const contacts: UserContact[] = (data as { contacts?: UserContact[] })?.contacts ?? [];

  const closeModal = () => {
    setShowModal(false);
    setEditingContact(null);
    setFormData(EMPTY_FORM);
    setFieldErrors({});
  };

  const saveMutation = useMutation({
    mutationFn: async () => {
      const next = {
        type: formData.type,
        value: formData.value.trim(),
        label: formData.label.trim() || null,
        country_code: formData.type === 'phone'
          ? formData.country_code.trim() || null
          : (editingContact && editingContact.type === formData.type ? editingContact.country_code ?? null : null),
        is_primary: formData.is_primary,
      };
      if (!editingContact) {
        return authService.upsertContact({ ...next, label: next.label ?? undefined, country_code: next.country_code ?? undefined });
      }
      // Edit the existing record in place; send only what changed.
      const c = editingContact;
      const changes: Parameters<typeof authService.updateContact>[1] = {};
      if (next.type !== c.type) changes.type = next.type;
      if (next.value !== c.value) changes.value = next.value;
      if (next.label !== (c.label ?? null)) changes.label = next.label;
      if (next.country_code !== (c.country_code ?? null)) changes.country_code = next.country_code;
      if (next.is_primary !== c.is_primary) changes.is_primary = next.is_primary;
      if (!Object.keys(changes).length) return null;
      return authService.updateContact(c.id, changes);
    },
    onSuccess: (result) => {
      qc.invalidateQueries({ queryKey: ['user-contacts', userId] });
      if (result === null) showToast.info('No changes to save');
      else showToast.success(editingContact ? 'Contact updated' : 'Contact added');
      closeModal();
    },
    // The dialog stays open with everything the person typed.
    onError: (error: unknown) => {
      const { status, field } = parseApiError(error);
      const message = userMessage(error, 'Failed to save contact');
      if (status === 409) setFieldErrors({ value: message });
      else if (status === 400 && field && ['type', 'value', 'label', 'country_code'].includes(field)) setFieldErrors({ [field]: message });
      showToast.error(message);
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (contactId: string) => authService.deleteContact(contactId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['user-contacts', userId] });
      showToast.success('Contact deleted');
      setDeletingContact(null);
    },
    onError: (error: unknown) => {
      showToast.error(userMessage(error, 'Failed to delete contact'));
      setDeletingContact(null);
    },
  });

  const handleEdit = (contact: UserContact) => {
    setEditingContact(contact);
    setFieldErrors({});
    setFormData({
      type: contact.type,
      value: contact.value,
      label: contact.label || '',
      country_code: contact.country_code || '',
      is_primary: contact.is_primary,
    });
    setShowModal(true);
  };

  const validate = (): FieldErrors => {
    const errs: FieldErrors = {};
    const value = formData.value.trim();
    if (!value) errs.value = 'Enter a value';
    else if (value.length > MAX_VALUE) errs.value = `Must be ${MAX_VALUE} characters or fewer`;
    else if (contacts.some((c) => c.id !== editingContact?.id && c.type === formData.type && c.value === value)) {
      errs.value = 'You already have this contact.';
    }
    if (formData.label.trim().length > MAX_LABEL) errs.label = `Must be ${MAX_LABEL} characters or fewer`;
    if (formData.country_code.trim().length > MAX_COUNTRY_CODE) errs.country_code = `Must be ${MAX_COUNTRY_CODE} characters or fewer`;
    return errs;
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (saveMutation.isPending) return;
    const errs = validate();
    setFieldErrors(errs);
    if (Object.keys(errs).length) return;
    saveMutation.mutate();
  };

  const setField = <K extends keyof FormData>(key: K, value: FormData[K]) => {
    setFormData((f) => ({ ...f, [key]: value }));
    setFieldErrors((e) => ({ ...e, [key]: undefined }));
  };

  return (
    <>
      <Card>
        <div className="flex items-center justify-between mb-4">
          <h2 className="font-semibold text-text-primary">Contact Methods</h2>
          <Button size="sm" variant="secondary" onClick={() => setShowModal(true)}>
            <Plus size={14} aria-hidden="true" /> Add Contact
          </Button>
        </div>

        {isLoading && <div className="text-center py-4 text-text-secondary">Loading...</div>}

        {!isLoading && contacts.length === 0 && (
          <div className="text-center py-6 text-text-secondary border border-dashed border-border rounded-lg">
            <p className="text-sm">No contacts added yet</p>
            <p className="text-xs mt-1">Add phone, WhatsApp, email, or social media links</p>
          </div>
        )}

        <ul className="space-y-2" aria-label="Contact methods">
          {contacts.map((contact) => {
            const Icon = getIcon(contact.type);
            const what = `${typeLabel(contact.type)} contact ${contact.value}`;
            return (
              <li
                key={contact.id}
                className="flex items-center justify-between p-3 bg-surface-alt rounded-lg hover:bg-surface transition-colors"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <Icon size={18} className="text-text-secondary shrink-0" aria-hidden="true" />
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <p className="text-sm font-medium text-text-primary break-all">{contact.value}</p>
                      {contact.is_primary && (
                        <span className="text-xs bg-primary/10 text-primary px-1.5 py-0.5 rounded-full">Primary</span>
                      )}
                      {contact.is_verified && (
                        <CheckCircle size={12} className="text-success" aria-label="Verified" role="img" />
                      )}
                    </div>
                    {contact.label && (
                      <p className="text-xs text-text-secondary">{contact.label}</p>
                    )}
                    <p className="text-xs text-text-secondary capitalize mt-0.5">{typeLabel(contact.type)}</p>
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleEdit(contact)}
                    aria-label={`Edit ${what}`}
                    title="Edit contact"
                    className={`${iconButton} hover:text-text-primary hover:bg-surface`}
                  >
                    <Pencil size={14} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setDeletingContact(contact)}
                    aria-label={`Delete ${what}`}
                    title="Delete contact"
                    className={`${iconButton} hover:text-danger hover:bg-red-50`}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      </Card>

      {/* Add/Edit Contact Modal */}
      <Modal open={showModal} onClose={closeModal} title={editingContact ? 'Edit Contact' : 'Add Contact'}>
        <form onSubmit={handleSubmit} noValidate className="space-y-4">
          <Select
            label="Contact Type"
            options={CONTACT_TYPES}
            value={formData.type}
            error={fieldErrors.type}
            onChange={(e) => setField('type', e.target.value)}
          />

          {formData.type === 'phone' && (
            <Input
              label="Country Code"
              placeholder="e.g., +234, +1, +44"
              maxLength={MAX_COUNTRY_CODE}
              value={formData.country_code}
              error={fieldErrors.country_code}
              onChange={(e) => setField('country_code', e.target.value)}
            />
          )}

          <Input
            label="Value"
            placeholder={
              formData.type === 'email_secondary' ? 'email@example.com' :
              formData.type === 'phone' ? '8012345678' :
              formData.type === 'whatsapp' ? '8012345678' :
              formData.type === 'instagram' ? '@username' :
              'Enter contact value'
            }
            maxLength={MAX_VALUE}
            value={formData.value}
            error={fieldErrors.value}
            onChange={(e) => setField('value', e.target.value)}
          />

          <Input
            label="Label (optional)"
            placeholder="e.g., Work, Home, Emergency"
            maxLength={MAX_LABEL}
            value={formData.label}
            error={fieldErrors.label}
            onChange={(e) => setField('label', e.target.value)}
          />

          <label className="flex items-center gap-3 cursor-pointer select-none">
            <input
              type="checkbox"
              className="w-4 h-4 accent-primary"
              checked={formData.is_primary}
              onChange={(e) => setField('is_primary', e.target.checked)}
            />
            <span className="text-sm text-text-primary">Set as primary contact</span>
          </label>

          <div className="flex gap-3 pt-2">
            <Button type="button" variant="secondary" fullWidth onClick={closeModal}>
              Cancel
            </Button>
            <Button type="submit" fullWidth loading={saveMutation.isPending}>
              {editingContact ? 'Save Changes' : 'Add Contact'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Delete confirmation */}
      <Modal
        open={!!deletingContact}
        onClose={() => setDeletingContact(null)}
        title="Delete contact?"
        description={deletingContact ? `${typeLabel(deletingContact.type)}: ${deletingContact.value}` : undefined}
        size="sm"
      >
        <div className="flex gap-3 pt-2">
          <Button type="button" variant="secondary" fullWidth onClick={() => setDeletingContact(null)}>
            Keep contact
          </Button>
          <Button
            type="button"
            variant="danger"
            fullWidth
            loading={deleteMutation.isPending}
            onClick={() => deletingContact && deleteMutation.mutate(deletingContact.id)}
          >
            Delete contact
          </Button>
        </div>
      </Modal>
    </>
  );
}
