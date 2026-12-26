// components/profile/ProfilePreferences.tsx
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { authService } from '@/services/auth.service';
import { useAuthStore } from '@/store/authStore';
import { Card } from '@/components/ui/Card';
import { Select } from '@/components/ui/Select';
import showToast from '@/lib/toast';
import type { User } from '@/types/models';
import { PushNotificationToggle } from '@/components/notifications/PushNotificationToggle';

const LANGUAGES = [
  { value: 'en', label: 'English' },
  { value: 'es', label: 'Español' },
  { value: 'fr', label: 'Français' },
  { value: 'de', label: 'Deutsch' },
  { value: 'pt', label: 'Português' },
  { value: 'ar', label: 'العربية' },
  { value: 'hi', label: 'हिन्दी' },
  { value: 'zh', label: '中文' },
  { value: 'ja', label: '日本語' },
];

interface ProfilePreferencesProps {
  user: User;
}

export function ProfilePreferences({ user }: ProfilePreferencesProps) {
  const qc = useQueryClient();
  const { setDbUser, memberships } = useAuthStore();

  const updateEmailDigest = useMutation({
    mutationFn: (email_digest_enabled: boolean) => authService.updateProfile({ email_digest_enabled }),
    // The second argument is the value passed to mutate(); it is not in scope otherwise.
    onSuccess: (data: any, email_digest_enabled: boolean) => {
      setDbUser(data.user, memberships);
      showToast.success(email_digest_enabled ? 'Email notifications enabled' : 'Email notifications disabled');
    },
    onError: (error: any) => {
      console.error('Email digest toggle error:', error);
      showToast.error('Failed to update preference');
    },
  });

  const updateLanguage = useMutation({
    mutationFn: (preferred_language: string) => authService.updateProfile({ preferred_language }),
    onSuccess: (data: any) => {
      setDbUser(data.user, memberships);
      showToast.success('Language preference updated');
    },
    onError: () => showToast.error('Failed to update language'),
  });

  return (
    <Card>
      <h2 className="font-semibold text-text-primary mb-4">Preferences</h2>
      <div className="space-y-4">
        {/* Language */}
        <div>
          <label className="text-xs font-medium text-text-secondary mb-1 block">
            Preferred Language
          </label>
          <Select
            options={LANGUAGES}
            value={user.preferred_language || 'en'}
            onChange={(e) => updateLanguage.mutate(e.target.value)}
          />
        </div>

        {/* Push notifications: permission + device registration live in one shared control */}
        <PushNotificationToggle className="p-3 bg-surface-alt rounded-lg border-0" />

        {/* Email Digest Toggle */}
        <label className="flex items-center justify-between cursor-pointer select-none p-3 bg-surface-alt rounded-lg">
          <div>
            <p className="text-sm font-medium text-text-primary">Email notifications — disputes and announcements</p>
            <p className="text-xs text-text-secondary">Get an email when a contribution is disputed or an admin posts an announcement. Doesn't affect in-app or push notifications.</p>
          </div>
          <div className="relative inline-block w-10 h-5">
            <input
              type="checkbox"
              className="peer opacity-0 w-0 h-0"
              checked={user.email_digest_enabled}
              onChange={(e) => updateEmailDigest.mutate(e.target.checked)}
            />
            <div className="absolute cursor-pointer top-0 left-0 right-0 bottom-0 bg-gray-300 rounded-full peer-checked:bg-primary transition-colors before:absolute before:content-[''] before:h-4 before:w-4 before:left-0.5 before:bottom-0.5 before:bg-white before:rounded-full before:transition-transform peer-checked:before:translate-x-5" />
          </div>
        </label>
      </div>
    </Card>
  );
}
