import React, { useEffect, useState } from 'react';

export interface SubjectAvatarProps {
  src?: string | null;
  name: string;
  size?: 'md' | 'lg';
  shape?: 'rounded' | 'circle';
  testId?: string;
}

function getSafeImageUrl(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

export function getSubjectInitials(name: string): string {
  const cleaned = (name || '')
    .split(/[—–|]/)[0]
    .replace(/^@+/, '')
    .trim();
  if (!cleaned) return '??';
  const parts = cleaned
    .split(/\s+/)
    .map((p) => p.replace(/[^A-Za-z0-9]/g, ''))
    .filter(Boolean);
  if (parts.length === 0) return '??';
  if (parts.length === 1) {
    return parts[0].slice(0, 2).toUpperCase();
  }
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export const SubjectAvatar: React.FC<SubjectAvatarProps> = ({
  src,
  name,
  size = 'md',
  shape = 'rounded',
  testId,
}) => {
  const safeSrc = getSafeImageUrl(src);
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [safeSrc]);

  const sizeClass =
    size === 'lg'
      ? 'w-14 h-14 text-base'
      : 'w-11 h-11 text-xs';
  const shapeClass = shape === 'circle' ? 'rounded-full' : 'rounded-lg';
  const showImage = Boolean(safeSrc && !imgFailed);

  if (showImage && safeSrc) {
    return (
      <div
        data-testid={testId}
        className={`${sizeClass} ${shapeClass} overflow-hidden shrink-0 bg-[#141311] border border-[#3B3832] shadow-sm`}
      >
        <img
          src={safeSrc}
          alt={name ? `Portrait of ${name}` : 'Subject portrait'}
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setImgFailed(true)}
          className="w-full h-full object-cover object-top"
        />
      </div>
    );
  }

  return (
    <div
      data-testid={testId}
      aria-label={name ? `Initials for ${name}` : 'Subject initials'}
      className={`${sizeClass} ${shapeClass} shrink-0 flex items-center justify-center bg-gradient-to-br from-[#2B2823] to-[#171613] border border-[#3B3832] text-[#D97757] font-serif font-semibold tracking-wide select-none`}
    >
      {getSubjectInitials(name)}
    </div>
  );
};
