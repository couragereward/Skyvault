import type { CloudProvider, FileLocationProvider } from '../types/skyvault';

interface ProviderLogoProps {
  provider: CloudProvider | FileLocationProvider | string;
  size?: 'sm' | 'md' | 'lg';
}

const SIZE_CLASS: Record<'sm' | 'md' | 'lg', string> = {
  sm: 'w-8 h-8 rounded-lg',
  md: 'w-10 h-10 rounded-xl',
  lg: 'w-12 h-12 rounded-xl',
};

const ICON_CLASS: Record<'sm' | 'md' | 'lg', string> = {
  sm: 'w-4 h-4',
  md: 'w-5 h-5',
  lg: 'w-6 h-6',
};

export function ProviderLogo({ provider, size = 'md' }: ProviderLogoProps) {
  const boxCls = `${SIZE_CLASS[size]} border border-[var(--sv-border)] bg-[var(--sv-input-bg)] flex items-center justify-center shrink-0 select-none`;
  const svgCls = ICON_CLASS[size];

  if (provider === 'cloudflare_r2') {
    return (
      <div className={boxCls} aria-hidden="true">
        <svg viewBox="0 0 24 24" className={svgCls} fill="none">
          <path
            d="M17.2 17.5H6.3a3.6 3.6 0 0 1-.4-7.18 5.2 5.2 0 0 1 9.95-1.26A3.7 3.7 0 0 1 17.2 17.5Z"
            fill="#F38020"
          />
          <path d="M18.2 13.4h2.1a2.1 2.1 0 0 1 0 4.1h-3.1" stroke="#F6821F" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      </div>
    );
  }

  if (provider === 'backblaze_b2') {
    return (
      <div className={boxCls} aria-hidden="true">
        <svg viewBox="0 0 24 24" className={svgCls} fill="none">
          <path
            d="M12.3 3.5c2.2 2.4 4.7 5.2 4.7 8.5a5 5 0 1 1-10 0c0-2.1 1-4.1 2.3-5.6.2 1.7 1.1 2.7 2 3.3-.2-2 .2-4.2 1-6.2Z"
            fill="#E21E29"
          />
        </svg>
      </div>
    );
  }

  if (provider === 'storj') {
    return (
      <div className={boxCls} aria-hidden="true">
        <svg viewBox="0 0 24 24" className={svgCls} fill="none">
          <path d="M12 3.2 19.5 7.5v9L12 20.8 4.5 16.5v-9L12 3.2Z" fill="#2683FF" />
          <path
            d="M9.3 14.4c0 1 1 1.7 2.7 1.7 1.6 0 2.7-.7 2.7-1.7 0-1-.8-1.5-2.7-1.9-1.9-.4-2.6-.9-2.6-1.9 0-1 1-1.7 2.5-1.7 1.5 0 2.4.6 2.6 1.5"
            stroke="#FFFFFF"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </svg>
      </div>
    );
  }

  if (provider === 'tigris') {
    return (
      <div className={boxCls} aria-hidden="true">
        <svg viewBox="0 0 24 24" className={svgCls} fill="none">
          <rect x="3.5" y="4" width="17" height="16" rx="4" fill="#18B28E" />
          <path d="M7.5 8.8h9M12 8.8v7.4" stroke="#FFFFFF" strokeWidth="2.1" strokeLinecap="round" />
        </svg>
      </div>
    );
  }

  if (provider === 'mega') {
    return (
      <div className={boxCls} aria-hidden="true">
        <svg viewBox="0 0 24 24" className={svgCls} fill="none">
          <circle cx="12" cy="12" r="9.5" fill="#D9272E" />
          <path d="M7.2 15.5v-7h2.1l2.7 3.7 2.7-3.7h2.1v7h-2v-4l-2.8 3.7-2.8-3.7v4h-2Z" fill="#FFFFFF" />
        </svg>
      </div>
    );
  }

  if (provider === 'webdav') {
    return (
      <div className={boxCls} aria-hidden="true">
        <svg viewBox="0 0 24 24" className={svgCls} fill="none">
          <circle cx="6.2" cy="12" r="2.2" stroke="#0082C9" strokeWidth="1.7" />
          <circle cx="17.8" cy="12" r="2.2" stroke="#0082C9" strokeWidth="1.7" />
          <circle cx="12" cy="12" r="3.4" stroke="#0082C9" strokeWidth="1.9" />
        </svg>
      </div>
    );
  }

  if (provider === 'sftp') {
    return (
      <div className={boxCls} aria-hidden="true">
        <svg viewBox="0 0 24 24" className={svgCls} fill="none">
          <rect x="3.5" y="4.5" width="17" height="15" rx="3" fill="#334155" />
          <path
            d="m7.5 9.5 3 2.5-3 2.5M12.5 14.5h4"
            stroke="#34D399"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </div>
    );
  }

  if (provider === 'sky_vault' || provider === 'skyvault_paid' || provider === 'starter') {
    return (
      <div className={boxCls} aria-hidden="true">
        <svg viewBox="0 0 24 24" className={svgCls} fill="none">
          <path
            d="M12 3.2 19 6.3v5.4c0 4.5-2.9 8.2-7 9.6-4.1-1.4-7-5.1-7-9.6V6.3l7-3.1Z"
            fill="var(--sv-accent)"
          />
          <path
            d="M9.5 12.2 11.4 14l3.6-3.8"
            stroke="var(--sv-accent-text)"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </div>
    );
  }

  // Neutral fallback icon
  return (
    <div className={boxCls} aria-hidden="true">
      <svg viewBox="0 0 24 24" className={svgCls} fill="none">
        <rect x="4" y="6" width="16" height="4" rx="1.5" stroke="var(--sv-text-secondary)" strokeWidth="1.6" />
        <path
          d="M5.5 10v7a1.5 1.5 0 0 0 1.5 1.5h10a1.5 1.5 0 0 0 1.5-1.5v-7M10 13.5h4"
          stroke="var(--sv-text-secondary)"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      </svg>
    </div>
  );
}
