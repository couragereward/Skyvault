import { ArrowRight } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import { useEffect } from 'react';
import { SilverBrandLogo } from './SilverBrandLogo';

interface SplashScreenProps {
  onComplete: () => void;
}

export function SplashScreen({ onComplete }: SplashScreenProps) {
  const prefersReducedMotion = useReducedMotion();

  useEffect(() => {
    const timer = window.setTimeout(onComplete, prefersReducedMotion ? 1200 : 3800);
    return () => window.clearTimeout(timer);
  }, [onComplete, prefersReducedMotion]);

  return (
    <div
      className="min-h-screen w-full bg-[var(--sv-bg)] text-[var(--sv-text)] flex flex-col items-center justify-center p-6 relative overflow-hidden"
      style={{ backgroundImage: 'var(--sv-ambient-glow)' }}
    >
      <motion.div
        initial={prefersReducedMotion ? { opacity: 1 } : { opacity: 0, scale: 0.96 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: prefersReducedMotion ? 0.01 : 0.45, ease: [0.16, 1, 0.3, 1] }}
        className="flex flex-col items-center text-center space-y-6 max-w-md w-full relative z-10"
      >
        <SilverBrandLogo size="xl" />

        <div className="w-48 h-1.5 rounded-full bg-[var(--sv-surface)] border border-[var(--sv-border)] overflow-hidden">
          <motion.div
            initial={{ scaleX: 0 }}
            animate={{ scaleX: 1 }}
            transition={{ duration: prefersReducedMotion ? 0.8 : 3.6, ease: 'linear' }}
            className="h-full w-full origin-left bg-[var(--sv-accent)]"
          />
        </div>

        <button
          type="button"
          onClick={onComplete}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-medium text-[var(--sv-text-secondary)] hover:text-[var(--sv-heading)] hover:bg-[var(--sv-surface)] border border-transparent hover:border-[var(--sv-border)] transition-colors"
        >
          <span>Continue to Sign In</span>
          <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
        </button>
      </motion.div>
    </div>
  );
}
