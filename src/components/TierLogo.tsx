import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { Shield } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { PlanId, PlanRecord } from '../types/skyvault';

interface TierLogoProps {
  planId: PlanId;
  plans: PlanRecord[];
  size?: 'sm' | 'md' | 'lg' | 'xl';
  showTierLabel?: boolean;
  surface?: 'panel' | 'nav';
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<TierLogoProps['size']>, string> = {
  sm: 'h-10 w-14',
  md: 'h-14 w-20',
  lg: 'h-24 w-36',
  xl: 'h-32 w-48',
};

function useActiveThemeMode(): 'light' | 'dark' | 'aura' {
  const readMode = (): 'light' | 'dark' | 'aura' => {
    if (typeof document === 'undefined') return 'aura';
    const cl = document.documentElement.classList;
    if (cl.contains('dark')) return 'dark';
    if (cl.contains('aura')) return 'aura';
    return 'light';
  };

  const [mode, setMode] = useState<'light' | 'dark' | 'aura'>(readMode);

  useEffect(() => {
    const el = document.documentElement;
    const sync = () => setMode(readMode());
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(el, { attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, []);

  return mode;
}

function resolveBlendedLogoSrc(
  tierCode: PlanRecord['tier_code'],
  mode: 'light' | 'dark' | 'aura',
  surface: 'panel' | 'nav',
  fallbackPath: string,
): {
  src: string;
  contrastFilter: string;
} {
  const onDarkSurface = mode === 'dark' || (mode === 'aura' && surface === 'nav');

  if (tierCode === 'stone') {
    return {
      src: onDarkSurface ? '/brand/logo-stone-dark.png' : '/brand/logo-stone.png',
      contrastFilter: onDarkSurface
        ? 'drop-shadow(0 2px 8px rgba(7, 28, 23, 0.45))'
        : 'drop-shadow(0 1px 3px rgba(18, 60, 56, 0.18))',
    };
  }
  if (tierCode === 'gold') {
    return {
      src: '/brand/logo-gold-light.png',
      contrastFilter: onDarkSurface
        ? 'drop-shadow(0 2px 10px rgba(7, 28, 23, 0.45))'
        : 'drop-shadow(0 1px 4px rgba(18, 60, 56, 0.22))',
    };
  }
  if (tierCode === 'diamond') {
    return {
      src: '/brand/logo-diamond-light.png',
      contrastFilter: onDarkSurface
        ? 'drop-shadow(0 2px 10px rgba(7, 28, 23, 0.45))'
        : 'drop-shadow(0 2px 6px rgba(18, 60, 56, 0.28))',
    };
  }
  return { src: fallbackPath, contrastFilter: 'none' };
}

export function TierLogo({
  planId,
  plans,
  size = 'md',
  showTierLabel = false,
  surface = 'panel',
  className = '',
}: TierLogoProps) {
  const prefersReducedMotion = useReducedMotion();
  const mode = useActiveThemeMode();
  const [imgFailed, setImgFailed] = useState(false);

  const plan = plans.find((p) => p.id === planId) ?? plans[0];
  if (!plan) return null;

  const { src, contrastFilter } = resolveBlendedLogoSrc(
    plan.tier_code,
    mode,
    surface,
    plan.logo_path,
  );

  const isNav = surface === 'nav';

  return (
    <div className={`inline-flex items-center gap-2.5 ${className}`}>
      <div
        className={`relative overflow-hidden flex items-center justify-center shrink-0 ${SIZE_CLASSES[size]}`}
      >
        <AnimatePresence mode="wait">
          <motion.div
            key={plan.id}
            initial={prefersReducedMotion ? { opacity: 1 } : { opacity: 0, scale: 0.93 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 1.03 }}
            transition={{ duration: prefersReducedMotion ? 0.01 : 0.25, ease: [0.16, 1, 0.3, 1] }}
            className="relative w-full h-full flex items-center justify-center"
          >
            {imgFailed ? (
              <div
                className={`flex items-center justify-center ${
                  isNav ? 'text-[var(--sv-nav-text)]' : 'text-[var(--sv-accent-link)]'
                }`}
              >
                <Shield className="w-6 h-6" aria-hidden="true" />
              </div>
            ) : (
              <div
                className="relative w-full h-full flex items-center justify-center"
                style={{ filter: contrastFilter }}
              >
                <img
                  src={src}
                  alt={plan.logo_alt}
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
          </motion.div>
        </AnimatePresence>
      </div>

      {showTierLabel && (
        <div className="min-w-0">
          <div
            className={`text-sm font-semibold tracking-tight truncate font-display ${
              isNav ? 'text-[var(--sv-nav-text)]' : 'text-[var(--sv-heading)]'
            }`}
          >
            Sky Vault
          </div>
          <div
            className={`text-xs font-medium truncate ${
              isNav ? 'text-[var(--sv-nav-text-muted)]' : 'text-[var(--sv-accent-link)]'
            }`}
          >
            {plan.name} Tier
          </div>
        </div>
      )}
    </div>
  );
}
