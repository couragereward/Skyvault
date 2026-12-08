import { Shield } from 'lucide-react';
import { useEffect, useState } from 'react';

interface SilverBrandLogoProps {
  size?: 'md' | 'lg' | 'xl';
  className?: string;
}

const SILVER_SIZE_CLASSES: Record<NonNullable<SilverBrandLogoProps['size']>, string> = {
  md: 'h-24 w-36',
  lg: 'h-36 w-52',
  xl: 'h-52 w-72 sm:h-60 sm:w-80',
};

export function SilverBrandLogo({ size = 'xl', className = '' }: SilverBrandLogoProps) {
  const readMode = (): 'light' | 'dark' | 'aura' => {
    if (typeof document === 'undefined') return 'aura';
    const cl = document.documentElement.classList;
    if (cl.contains('dark')) return 'dark';
    if (cl.contains('aura')) return 'aura';
    return 'light';
  };

  const [mode, setMode] = useState<'light' | 'dark' | 'aura'>(readMode);
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    const el = document.documentElement;
    const sync = () => setMode(readMode());
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(el, { attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, []);

  const src = '/brand/logo-silver-light.png';

  return (
    <div
      className={`relative flex items-center justify-center overflow-hidden ${SILVER_SIZE_CLASSES[size]} ${className}`}
    >
      {imgFailed ? (
        <Shield className="w-12 h-12 text-[var(--sv-accent-link)]" aria-hidden="true" />
      ) : (
        <div
          className="relative w-full h-full flex items-center justify-center"
          style={{
            filter:
              mode === 'dark'
                ? 'drop-shadow(0 0 14px rgba(16, 185, 129, 0.22))'
                : mode === 'aura'
                  ? 'drop-shadow(0 2px 8px rgba(18, 60, 56, 0.24))'
                  : 'drop-shadow(0 2px 8px rgba(20, 83, 45, 0.22))',
          }}
        >
          <img
            src={src}
            alt="Sky Vault Silver Shield — One Place. All Your Data."
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className="w-full h-full object-contain select-none"
          />
          <div
            aria-hidden="true"
            className="absolute inset-0 overflow-hidden pointer-events-none"
            style={{
              WebkitMaskImage: `url(${src})`,
              maskImage: `url(${src})`,
              WebkitMaskRepeat: 'no-repeat',
              maskRepeat: 'no-repeat',
              WebkitMaskPosition: 'center',
              maskPosition: 'center',
              WebkitMaskSize: 'contain',
              maskSize: 'contain',
            }}
          >
            <div className="sv-glint-bar" />
          </div>
        </div>
      )}
    </div>
  );
}
