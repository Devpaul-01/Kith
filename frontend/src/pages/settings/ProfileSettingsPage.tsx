import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { authService } from '@/services/auth.service';
import { useAuthStore } from '@/store/authStore';
import { Input } from '@/components/ui/Input';
import { Textarea } from '@/components/ui/Textarea';
import { Select } from '@/components/ui/Select';
import { Button } from '@/components/ui/Button';
import { Avatar } from '@/components/ui/Avatar';
import { Card } from '@/components/ui/Card';
import { Tabs } from '@/components/ui/Tabs';
import { useFileUpload } from '@/hooks/useFileUpload';
import { ProfileContacts } from '@/components/profile/ProfileContacts';
import { ProfilePreferences } from '@/components/profile/ProfilePreferences';
import { AccountSecurity } from '@/components/profile/AccountSecurity';
import showToast from '@/lib/toast';
import { parseApiError, userMessage } from '@/utils/errors';
import { MAX_BIO_LENGTH, countryFormValue, countryOptions, timezoneOptions } from '@/constants/locale';
import type { User } from '@/types/models';
import { useMemo, useRef, useState } from 'react';
import { LogOut, User as UserIcon, Bell, Phone as PhoneIcon, Shield } from 'lucide-react';
import { useLogout } from '@/hooks/useLogout';

const AVATAR_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_AVATAR_BYTES = 5 * 1024 * 1024;

// Mirrors the backend updateProfileSchema.
const schema = z.object({
  full_name: z.string().trim().min(2, 'Name must be at least 2 characters').max(100, 'Name must be 100 characters or fewer'),
  bio: z.string().max(MAX_BIO_LENGTH, `Bio must be ${MAX_BIO_LENGTH} characters or fewer`).optional(),
  country_of_residence: z.string().optional(),
  timezone: z.string().optional(),
});

type Form = z.infer<typeof schema>;
type FormField = keyof Form;
const FORM_FIELDS: FormField[] = ['full_name', 'bio', 'country_of_residence', 'timezone'];

// The form shows the canonical value for what is stored: a legacy country name appears as its country.
const formValuesFor = (u: User | null): Form => ({
  full_name: u?.full_name || '',
  bio: u?.bio || '',
  country_of_residence: countryFormValue(u?.country_of_residence),
  timezone: u?.timezone || '',
});

export default function ProfileSettingsPage() {
  const { dbUser, setDbUser, memberships } = useAuthStore();
  const fileRef = useRef<HTMLInputElement>(null);
  const queryClient = useQueryClient();
  const { uploadFile, uploading } = useFileUpload();
  const [activeTab, setActiveTab] = useState<'profile' | 'contacts' | 'preferences' | 'security'>('profile');

  const { register, handleSubmit, reset, setError, watch, formState: { errors, dirtyFields } } = useForm<Form>({
    resolver: zodResolver(schema),
    defaultValues: formValuesFor(dbUser),
  });

  // Options include the stored value, so a saved country or timezone is never shown as blank.
  const countries = useMemo(() => countryOptions(dbUser?.country_of_residence), [dbUser?.country_of_residence]);
  const timezones = useMemo(() => timezoneOptions(dbUser?.timezone), [dbUser?.timezone]);
  const bioLength = (watch('bio') ?? '').length;

  const updateProfileMutation = useMutation({
    mutationFn: (data: Partial<Form>) => authService.updateProfile(data),
    onSuccess: (data: unknown) => {
      const { user } = data as { user: User };
      setDbUser(user, useAuthStore.getState().memberships);
      reset(formValuesFor(user));
      showToast.success('Profile updated');
    },
    onError: (error: unknown) => {
      // Put the server's reason next to the field it is about, so Save never seems to do nothing.
      const { field, status } = parseApiError(error);
      if (status === 400 && field && (FORM_FIELDS as string[]).includes(field)) {
        setError(field as FormField, { message: userMessage(error, 'This value is not valid') });
      }
      showToast.error(userMessage(error, 'Failed to update profile'));
    },
  });

  // Only changed fields are sent: saving a name never rewrites a country or timezone the person did not touch.
  function onSubmit(values: Form) {
    const payload: Partial<Form> = {};
    for (const f of FORM_FIELDS) {
      if (dirtyFields[f]) payload[f] = values[f]?.trim?.() ?? values[f];
    }
    if (dirtyFields.country_of_residence && !payload.country_of_residence) {
      setError('country_of_residence', { message: 'Choose a country to save' });
      return;
    }
    if (dirtyFields.timezone && !payload.timezone) {
      setError('timezone', { message: 'Choose a timezone to save' });
      return;
    }
    if (!Object.keys(payload).length) {
      showToast.info('No changes to save');
      return;
    }
    updateProfileMutation.mutate(payload);
  }

  const { logout, isLoggingOut } = useLogout();

  async function handleAvatarChange(e: React.ChangeEvent<HTMLInputElement>) {
    const input = e.target;
    const file = input.files?.[0];
    input.value = ''; // lets the same file be chosen again after a failure
    if (!file || uploading) return;

    if (!AVATAR_TYPES.includes(file.type)) {
      showToast.error('Choose a JPG, PNG or WebP image.');
      return;
    }
    if (file.size > MAX_AVATAR_BYTES) {
      showToast.error('That photo is larger than 5MB. Choose a smaller one.');
      return;
    }

    // The profile only changes once the server has accepted the file; until then the old photo stays.
    let updated: User | undefined;
    const result = await uploadFile(
      (f) => authService.getAvatarUploadUrl(f),
      async (filePath) => {
        updated = (await authService.updateProfile({ avatar_url: filePath })).user;
      },
      file
    );
    if (result && updated) {
      setDbUser(updated, useAuthStore.getState().memberships);
      // Lists fetched earlier still hold the old picture.
      queryClient.invalidateQueries();
      showToast.success('Avatar updated');
    }
  }

  const tabs = [
    { id: 'profile', label: 'Profile', icon: UserIcon },
    { id: 'contacts', label: 'Contacts', icon: PhoneIcon },
    { id: 'preferences', label: 'Preferences', icon: Bell },
    { id: 'security', label: 'Security', icon: Shield },
  ];

  if (!dbUser) return null;

  return (
    <div className="p-4 sm:p-6 max-w-3xl mx-auto space-y-5">
      <h1 className="text-xl font-bold text-text-primary">Profile Settings</h1>

      {/* Avatar Section */}
      <Card className="space-y-4">
        <div className="flex items-center gap-4">
          <Avatar src={dbUser.avatar_url} name={dbUser.full_name} size="lg" />
          <div>
            <Button variant="secondary" size="sm" onClick={() => fileRef.current?.click()} loading={uploading}>
              Change photo
            </Button>
            <input ref={fileRef} type="file" accept={AVATAR_TYPES.join(',')} aria-label="Choose profile photo" className="hidden" onChange={handleAvatarChange} />
            <p className="text-xs text-text-secondary mt-1">JPG, PNG or WebP — max 5MB</p>
          </div>
        </div>

        {/* Email (read-only) */}
        <div className="border-t border-border pt-4">
          <label className="text-xs font-medium text-text-secondary">Email Address</label>
          <p className="text-sm text-text-primary mt-1">{dbUser.email}</p>
          <p className="text-xs text-text-secondary mt-0.5">Email cannot be changed. Contact support if needed.</p>
        </div>
      </Card>

      {/* Tabs */}
      <Tabs
        tabs={tabs.map(t => ({ id: t.id, label: t.label }))}
        activeTab={activeTab}
        onChange={(id) => setActiveTab(id as typeof activeTab)}
      />

      {/* Profile Tab */}
      {activeTab === 'profile' && (
        <Card>
          <form onSubmit={handleSubmit(onSubmit)} noValidate className="space-y-4">
            <Input
              label="Full Name"
              placeholder="Your full name"
              error={errors.full_name?.message}
              {...register('full_name')}
            />
            <Textarea
              label="Bio"
              placeholder="Tell us about yourself..."
              rows={3}
              maxLength={MAX_BIO_LENGTH}
              error={errors.bio?.message}
              hint={`${bioLength}/${MAX_BIO_LENGTH} characters`}
              {...register('bio')}
            />
            <Select
              label="Country of Residence"
              options={countries}
              placeholder="Select your country"
              error={errors.country_of_residence?.message}
              {...register('country_of_residence')}
            />
            <Select
              label="Timezone"
              options={timezones}
              placeholder="Select your timezone"
              error={errors.timezone?.message}
              {...register('timezone')}
            />
            <Button type="submit" loading={updateProfileMutation.isPending}>
              Save Changes
            </Button>
          </form>
        </Card>
      )}

      {/* Contacts Tab */}
      {activeTab === 'contacts' && dbUser && (
        <ProfileContacts userId={dbUser.id} />
      )}

      {/* Preferences Tab */}
      {activeTab === 'preferences' && dbUser && (
        <ProfilePreferences user={dbUser} />
      )}

      {/* Security Tab */}
      {activeTab === 'security' && (
        <AccountSecurity />
      )}

      {/* Danger Zone */}
      <Card>
        <h2 className="font-semibold text-text-primary mb-4">Account</h2>
        <Button variant="danger" onClick={logout} loading={isLoggingOut}>
          <LogOut size={16} /> Log out
        </Button>
      </Card>
    </div>
  );
}