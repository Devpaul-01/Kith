import { useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { publicService } from '@/services/public.service';
import { KEYS } from '@/constants/queryKeys';
import { ProgressBar } from '@/components/ui/ProgressBar';
import { Spinner } from '@/components/ui/Spinner';
import { formatCurrency } from '@/utils/currency';
import { formatDate } from '@/utils/date';
import { Avatar } from '@/components/ui/Avatar';
import { API_BASE_URL } from '@/lib/axios';

interface PublicContainer {
  name: string;
  subtitle?: string;
  event_date?: string;
  budget_target?: number;
  total_confirmed_base?: number;
  progress_pct?: number;
  budget_currency?: string;
  currency?: string;   // legacy field name, kept as a fallback
  cover_photo_url?: string;
  // Only present when the organiser turned on "show contributor names" (public_show_names).
  contributors?: PublicContributor[];
}

interface PublicContributor {
  display_name?: string | null;
  status: 'paid' | 'pending';
  /** API-relative; only sent when the person has a picture. */
  avatar_path?: string;
}

export default function PublicContainerPage() {
  const { publicToken } = useParams<{ publicToken: string }>();
  const { data, isLoading } = useQuery({
    queryKey: KEYS.publicContainer(publicToken!),
    queryFn: () => publicService.getPublicContainer(publicToken!),
    staleTime: 120_000,
  });

  const c = data as PublicContainer | undefined;
  // E2E-04b: the API sends budget_currency; reading only `currency` always fell back to USD.
  const currency = c?.budget_currency ?? c?.currency ?? 'USD';

  if (isLoading) return (
    <div className="flex justify-center py-16">
      <Spinner size="lg" />
    </div>
  );

  if (!c) return (
    <div className="text-center py-16 text-text-secondary">
      This link is invalid or the event is no longer available.
    </div>
  );

  return (
    <div className="bg-white rounded-2xl border border-border p-8 mt-8 space-y-5">
      {c.cover_photo_url && (
        <img src={c.cover_photo_url} className="w-full h-48 object-cover rounded-xl" alt="" />
      )}
      <h1 className="text-2xl font-bold text-text-primary">{c.name}</h1>
      {c.subtitle && (
        <p className="text-text-secondary">{c.subtitle}</p>
      )}
      {c.event_date && (
        <p className="text-sm text-text-secondary">📅 {formatDate(c.event_date)}</p>
      )}
      {c.budget_target && (
        <div className="space-y-2">
          <div className="flex justify-between text-sm">
            <span className="text-text-secondary">Collected</span>
            <span className="font-bold text-text-primary">
              {formatCurrency(c.total_confirmed_base ?? 0, currency)}
              {' '}
              <span className="font-normal text-text-secondary">
                of {formatCurrency(c.budget_target, currency)}
              </span>
            </span>
          </div>
          <ProgressBar value={c.progress_pct ?? 0} showLabel />
        </div>
      )}
      {c.contributors && c.contributors.length > 0 && (
        <div className="space-y-2" data-testid="public-contributors">
          <h2 className="text-sm font-semibold text-text-primary">Contributors</h2>
          <ul className="divide-y divide-border">
            {c.contributors.map((p, i) => (
              <li key={`${p.display_name ?? 'anon'}-${i}`} className="flex items-center justify-between py-2 text-sm">
                <span className="flex items-center gap-3 min-w-0">
                  <Avatar src={p.avatar_path ? `${API_BASE_URL ?? ''}${p.avatar_path}` : null} name={p.display_name} size="sm" decorative />
                  <span className="text-text-primary break-words min-w-0">{p.display_name || 'A contributor'}</span>
                </span>
                <span className={p.status === 'paid' ? 'text-green-600 font-medium' : 'text-text-secondary'}>
                  {p.status === 'paid' ? 'Paid' : 'Pending'}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}