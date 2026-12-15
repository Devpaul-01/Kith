import { useState } from 'react';
import { useLocation, Link } from 'react-router-dom';
import { MailCheck } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { authService } from '@/services/auth.service';
import { useMutation } from '@tanstack/react-query';
import showToast from '@/lib/toast';
import { getErrorMessage } from '@/utils/errors';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function VerifyEmailPage() {
  const { state } = useLocation();
  // Set when we arrive straight from signup. Without it (for example from the
  // login page's "Resend link") we have to ask who the email should go to.
  const knownEmail = (state as { email?: string } | null)?.email;
  const [typedEmail, setTypedEmail] = useState('');
  const email = (knownEmail ?? typedEmail).trim();

  const { mutate, isPending } = useMutation({
    mutationFn: () => authService.resendVerification(email),
    onSuccess: () => showToast.success('Verification email sent. Check your inbox.'),
    onError: (e: unknown) => showToast.error(getErrorMessage(e)),
  });

  return (
    <div className="text-center space-y-4">
      <MailCheck className="mx-auto text-primary" size={48} />
      <h2 className="text-2xl font-bold text-text-primary">Check your inbox</h2>
      {knownEmail ? (
        <p className="text-sm text-text-secondary">We sent a verification link to <strong>{knownEmail}</strong>. Click it to activate your account before logging in.</p>
      ) : (
        <div className="space-y-3 text-left">
          <p className="text-sm text-text-secondary text-center">Enter the email you signed up with and we will send a new verification link.</p>
          <Input
            label="Email address"
            type="email"
            autoComplete="email"
            placeholder="you@example.com"
            value={typedEmail}
            onChange={(e) => setTypedEmail(e.target.value)}
          />
        </div>
      )}
      <Button
        variant="secondary"
        fullWidth
        onClick={() => mutate()}
        loading={isPending}
        disabled={!EMAIL_PATTERN.test(email)}
      >
        Resend verification email
      </Button>
      <Link to="/login" className="block text-sm text-primary hover:underline">Back to login</Link>
    </div>
  );
}
