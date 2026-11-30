import { useEffect, useRef, useState } from 'react';
import { IconCheck, IconCopy } from '@tabler/icons-react';
import { AnimatePresence, motion } from 'motion/react';

interface CopyButtonProps {
  value: string;
  label?: string;
  variant?: 'surface' | 'glass';
}

export function CopyButton({
  value,
  label = 'Copier le nom du média',
  variant = 'surface',
}: CopyButtonProps) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current != null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const handleCopy = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
      } else {
        const ta = document.createElement('textarea');
        ta.value = value;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      setCopied(true);
      if (timerRef.current != null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // clipboard blocked
    }
  };

  const baseClass =
    variant === 'glass'
      ? copied
        ? 'bg-emerald-500/25 border-emerald-400/40 text-emerald-300'
        : 'bg-white/12 hover:bg-white/20 border-white/15 text-white/90 hover:text-white'
      : copied
        ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-500'
        : 'bg-tray border-border-subtle text-ink-secondary hover:text-ink hover:border-border-default';

  return (
    <button
      type="button"
      aria-label={copied ? 'Nom copié' : label}
      title={copied ? 'Copié !' : label}
      onClick={(e) => {
        e.stopPropagation();
        void handleCopy();
      }}
      className={`w-7 h-7 rounded-[8px] border backdrop-blur-md flex items-center justify-center transition-colors active:scale-[0.92] cursor-pointer shrink-0 ${baseClass}`}
    >
      <AnimatePresence mode="wait" initial={false}>
        {copied ? (
          <motion.span
            key="check"
            initial={{ opacity: 0, scale: 0.65 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.65 }}
            transition={{ duration: 0.14, ease: [0.22, 1, 0.36, 1] }}
            className="flex items-center justify-center"
          >
            <IconCheck size={14} stroke={2.2} />
          </motion.span>
        ) : (
          <motion.span
            key="copy"
            initial={{ opacity: 0, scale: 0.65 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.65 }}
            transition={{ duration: 0.14, ease: [0.22, 1, 0.36, 1] }}
            className="flex items-center justify-center"
          >
            <IconCopy size={14} stroke={1.75} />
          </motion.span>
        )}
      </AnimatePresence>
    </button>
  );
}
