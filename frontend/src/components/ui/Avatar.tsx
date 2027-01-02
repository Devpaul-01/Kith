import { useState } from 'react';
import { cn } from '@/utils/cn';

const SIZES = { xs: 'w-6 h-6 text-[0.65rem]', sm: 'w-8 h-8 text-xs', md: 'w-10 h-10 text-sm', lg: 'w-14 h-14 text-lg' };
const COLORS = ['bg-blue-100 text-blue-700', 'bg-purple-100 text-purple-700', 'bg-green-100 text-green-700', 'bg-orange-100 text-orange-700', 'bg-pink-100 text-pink-700'];

export type AvatarSize = keyof typeof SIZES;

interface Props {
  src?: string | null;
  name?: string | null;
  size?: AvatarSize;
  className?: string;
  /** Set when the name is written next to the picture, so it is not announced twice. */
  decorative?: boolean;
}

function initialsOf(name?: string | null) {
  const words = (name ?? '').trim().split(/\s+/).filter(Boolean);
  return words.length ? words.slice(0, 2).map((w) => w[0]).join('').toUpperCase() : '?';
}

/**
 * A person's picture, with their initials underneath while it loads and in its place when
 * there is none or it cannot be loaded. The box keeps one size in every state.
 */
export function Avatar({ src, name, size = 'md', className, decorative = false }: Props) {
  // Keyed by URL, so a new picture is tried again after an old one failed.
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null);
  const showImage = Boolean(src) && failedSrc !== src;
  const color = COLORS[(name?.trim().charCodeAt(0) || 0) % COLORS.length];

  return (
    <span
      className={cn('relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full font-bold leading-none select-none', SIZES[size], color, className)}
      aria-hidden={decorative || undefined}
    >
      {(!showImage || loadedSrc !== src) && <span aria-hidden="true">{initialsOf(name)}</span>}
      {!showImage && !decorative && name && <span className="sr-only">{name}</span>}
      {showImage && (
        <img
          src={src as string}
          alt={decorative ? '' : name ?? ''}
          loading="lazy"
          decoding="async"
          // Google's image host rejects some requests that carry a referrer.
          referrerPolicy="no-referrer"
          onLoad={() => setLoadedSrc(src as string)}
          onError={() => setFailedSrc(src as string)}
          className="absolute inset-0 h-full w-full object-cover"
        />
      )}
    </span>
  );
}

export interface AvatarPerson { id: string; name?: string | null; src?: string | null }

/** Up to `max` overlapping pictures, then a count of the rest. Read out as one list of names. */
export function AvatarGroup({ people, max = 4, size = 'xs', className }: { people: AvatarPerson[]; max?: number; size?: AvatarSize; className?: string }) {
  if (!people.length) return null;
  const shown = people.slice(0, max);
  const rest = people.length - shown.length;
  const label = shown.map((p) => p.name || 'Unnamed').join(', ') + (rest ? ` and ${rest} more` : '');

  return (
    <span role="img" aria-label={label} className={cn('inline-flex items-center -space-x-2', className)}>
      {shown.map((p) => (
        <Avatar key={p.id} src={p.src} name={p.name} size={size} decorative className="ring-2 ring-white dark:ring-gray-900" />
      ))}
      {rest > 0 && (
        <span aria-hidden="true" className={cn('inline-flex shrink-0 items-center justify-center rounded-full bg-gray-100 font-bold text-gray-600 ring-2 ring-white dark:bg-gray-800 dark:text-gray-300 dark:ring-gray-900', SIZES[size])}>
          +{rest}
        </span>
      )}
    </span>
  );
}
