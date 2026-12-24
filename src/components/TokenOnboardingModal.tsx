import { useState, type FormEvent } from 'react';
import { IconLoader2, IconShieldLock } from '@tabler/icons-react';
import orvianLogo from '../assets/orvian-logo.png';
import { api } from '../lib/tauri';
import { useDriveStore } from '../stores/driveStore';
import { usePrefsStore } from '../stores/prefsStore';

export function TokenOnboardingModal() {
  const [token, setToken] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const setSessionData = useDriveStore((s) => s.setSessionData);
  const resolveDefaultRoot = useDriveStore((s) => s.resolveDefaultRoot);
  const loadPrefs = usePrefsStore((s) => s.loadPrefs);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!token.trim()) {
      setError('Veuillez coller votre token API Infomaniak.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const [profile, drive] = await api.authSaveToken(token.trim());
      setSessionData(profile, drive);
      await loadPrefs();
      const cats = await api.listCategories().catch(() => []);
      useDriveStore.setState({ categories: cats ?? [] });
      await resolveDefaultRoot();
    } catch (err) {
      setError(String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-sm p-4">
      <div className="w-full max-w-md rounded-[16px] bg-surface border border-border-default p-6 shadow-2xl">
        <div className="flex items-center gap-3 mb-4">
          <img
            src={orvianLogo}
            alt="Orvian"
            draggable={false}
            className="w-9 h-9 shrink-0 object-contain select-none"
          />
          <div>
            <h1 className="text-[16px] font-semibold tracking-[-0.02em] text-ink">
              Connexion à Orvian
            </h1>
            <p className="text-[12px] text-ink-secondary tabular-data">
              Infomaniak kDrive · ID 871043
            </p>
          </div>
        </div>

        <p className="text-[13px] text-ink-secondary leading-relaxed mb-4">
          Collez votre token API personnel Infomaniak (scope <code className="text-ink">drive</code>).
          Il sera chiffré dans le Gestionnaire d&apos;identifiants Windows et ne quittera jamais le cœur Rust.
        </p>

        <form onSubmit={handleSubmit} className="space-y-3">
          <input
            type="password"
            autoFocus
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder="Collez votre token API Infomaniak..."
            className="w-full h-10 px-3 rounded-[10px] bg-input border border-border-default text-[13.5px] text-ink placeholder:text-ink-muted focus:outline-none focus:border-border-strong"
          />

          {error && (
            <p className="text-[12px] text-rose-400 bg-rose-500/10 border border-rose-500/20 rounded-[8px] px-3 py-2">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full h-10 rounded-[10px] bg-cta text-cta-ink text-[13.5px] font-medium flex items-center justify-center gap-2 transition-transform duration-100 active:scale-[0.98] disabled:opacity-60 cursor-pointer"
          >
            {submitting ? (
              <IconLoader2 size={16} stroke={1.75} className="animate-spin" />
            ) : (
              <IconShieldLock size={16} stroke={1.75} />
            )}
            Connecter le drive 871043
          </button>
        </form>
      </div>
    </div>
  );
}
