import { AlertTriangle, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { formatDateTime } from '../../lib/constants';
import type { ThemePreference, WorkspacePayload } from '../../types/skyvault';
import { StatusBadge } from '../StatusBadge';
import { ThemeSelector } from '../ThemeSelector';
import { TierLogo } from '../TierLogo';

interface SettingsViewProps {
  workspace: WorkspacePayload;
  themePreference: ThemePreference;
  activeTheme: 'light' | 'dark' | 'aura';
  onUpdateTheme: (theme: ThemePreference) => Promise<unknown>;
  onDeleteAccount: () => Promise<void>;
}

const THEME_METADATA: Record<
  'light' | 'dark' | 'aura',
  {
    name: string;
    modeLabel: string;
    description: string;
    swatches: Array<{ label: string; hex: string }>;
  }
> = {
  light: {
    name: 'Emerald Bloom',
    modeLabel: 'Light Mode',
    description: 'Soft pearl-white canvas with sage surfaces, crisp emerald actions, and deep forest typography.',
    swatches: [
      { label: 'Canvas', hex: '#F8FAF7' },
      { label: 'Surface', hex: '#E8F0E9' },
      { label: 'Accent', hex: '#059669' },
      { label: 'Highlight', hex: '#D1FAE5' },
    ],
  },
  dark: {
    name: 'Emerald Noir',
    modeLabel: 'Dark Mode',
    description: 'Deep forest-green canvas with rich emerald accents and soft lime highlights.',
    swatches: [
      { label: 'Canvas', hex: '#071C17' },
      { label: 'Surface', hex: '#142B25' },
      { label: 'Accent', hex: '#10B981' },
      { label: 'Highlight', hex: '#D9F99D' },
    ],
  },
  aura: {
    name: 'Emerald Aura',
    modeLabel: 'System Default',
    description: 'Independent signature palette blending Mist, Deep Jade navigation, Sage cards, Ocean Emerald buttons, and Muted Champagne accents.',
    swatches: [
      { label: 'Mist', hex: '#E5E9DC' },
      { label: 'Deep Jade', hex: '#123C38' },
      { label: 'Ocean Emerald', hex: '#2C7770' },
      { label: 'Sage', hex: '#B7C9AE' },
      { label: 'Champagne', hex: '#D5C59B' },
    ],
  },
};

export function SettingsView({
  workspace,
  themePreference,
  activeTheme,
  onUpdateTheme,
  onDeleteAccount,
}: SettingsViewProps) {
  const currentMeta = THEME_METADATA[activeTheme];
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [confirmPhrase, setConfirmPhrase] = useState('');
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  async function handleConfirmDeleteAccount() {
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      await onDeleteAccount();
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'Unable to delete account');
      setDeleteBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Unified Icon-Only Emerald Theme Selector */}
      <section className="sv-hero-card rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1 max-w-2xl">
            <h2 className="text-base font-semibold font-display text-[var(--sv-heading)]">
              Appearance — {currentMeta.name}
            </h2>
            <p className="text-xs text-[var(--sv-text-secondary)]">
              {currentMeta.modeLabel} · {currentMeta.description}
            </p>
          </div>

          <ThemeSelector
            value={themePreference}
            onChange={(theme) => void onUpdateTheme(theme)}
          />
        </div>

        <div className="pt-3 border-t border-[var(--sv-border)] flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--sv-text-secondary)]">
            <span className="font-medium text-[var(--sv-heading)]">Active Palette</span>
            <div className="flex items-center gap-2">
              {currentMeta.swatches.map((swatch) => (
                <div key={swatch.hex} className="inline-flex items-center gap-1.5">
                  <span
                    className="w-4 h-4 rounded border border-[var(--sv-border)]"
                    style={{ backgroundColor: swatch.hex }}
                    title={`${swatch.label} (${swatch.hex})`}
                  />
                  <span className="font-mono text-[11px]">{swatch.hex}</span>
                </div>
              ))}
            </div>
          </div>

          <span className="text-xs text-[var(--sv-text-secondary)]">
            Saved automatically across sessions
          </span>
        </div>
      </section>

      {/* Profile & Tier Overview */}
      <section className="sv-card rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <TierLogo planId={workspace.profile.plan_id} plans={workspace.plans} size="lg" />
          <div>
            <div className="text-base font-semibold font-display text-[var(--sv-heading)]">
              {workspace.profile.full_name}
            </div>
            <div className="text-xs text-[var(--sv-text-secondary)]">{workspace.profile.email}</div>
            <div className="text-xs text-[var(--sv-accent-link)] font-medium mt-1">
              User ID: <span className="font-mono">{workspace.profile.user_id}</span> · Role:{' '}
              <span className="uppercase font-semibold">{workspace.profile.role}</span> · Accounts:{' '}
              <span className="tabular-nums">
                {workspace.entitlements.connected_accounts_count}/{workspace.entitlements.max_cloud_accounts}
              </span>
            </div>
          </div>
        </div>
        <StatusBadge
          tone={workspace.mode === 'supabase' ? 'success' : 'warning'}
          label={workspace.mode === 'supabase' ? 'Live Supabase Connected' : 'Local Server Store Active'}
        />
      </section>

      {/* IMPLEMENTED vs PENDING Integrations Matrix */}
      <section className="sv-card rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[var(--sv-border)]">
          <h3 className="text-base font-semibold font-display text-[var(--sv-heading)]">
            Integration & Deployment Matrix (Implemented vs Pending)
          </h3>
          <p className="text-xs text-[var(--sv-text-secondary)]">
            Full documentation in <code className="font-mono">docs/SETUP_AND_INTEGRATIONS.md</code> and SQL migrations in <code className="font-mono">supabase/migrations/</code>.
          </p>
        </div>
        <div className="divide-y divide-[var(--sv-border)]">
          {workspace.integrations.map((item) => {
            const tone = item.state === 'IMPLEMENTED' ? 'success' : 'warning';
            const label =
              item.state === 'IMPLEMENTED'
                ? 'Implemented'
                : item.state === 'ANDROID_APP'
                  ? 'Android Companion'
                  : 'Pending Config';
            return (
              <div
                key={item.key}
                className="p-4 flex flex-wrap items-center justify-between gap-3"
              >
                <div className="space-y-0.5 max-w-2xl">
                  <div className="text-sm font-medium text-[var(--sv-text)]">{item.name}</div>
                  <div className="text-xs text-[var(--sv-text-secondary)]">{item.detail}</div>
                </div>
                <StatusBadge compact tone={tone} label={label} />
              </div>
            );
          })}
        </div>
      </section>

      {/* Audit Log */}
      <section className="sv-card rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[var(--sv-border)]">
          <h3 className="text-base font-semibold font-display text-[var(--sv-heading)]">
            Security & Activity Audit Log
          </h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[var(--sv-border)] text-xs text-[var(--sv-text-secondary)]">
                <th className="py-2.5 px-4 font-medium">Actor</th>
                <th className="py-2.5 px-3 font-medium">Action</th>
                <th className="py-2.5 px-3 font-medium">Resource</th>
                <th className="py-2.5 px-4 font-medium text-right">Timestamp</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--sv-border)] text-xs">
              {workspace.audit_log.slice(0, 15).map((entry) => (
                <tr key={entry.id} className="hover:bg-[var(--sv-surface-muted)]/60">
                  <td className="py-2.5 px-4 font-mono">{entry.actor}</td>
                  <td className="py-2.5 px-3 font-medium text-[var(--sv-text)]">{entry.action}</td>
                  <td className="py-2.5 px-3 font-mono text-[var(--sv-text-secondary)]">
                    {entry.resource_type}
                  </td>
                  <td className="py-2.5 px-4 text-right tabular-nums text-[var(--sv-text-secondary)]">
                    {formatDateTime(entry.created_at)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Account Deletion */}
      <section className="sv-card rounded-xl border-[var(--sv-error)]/40 p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1 max-w-2xl">
          <div className="flex items-center gap-2 text-sm font-semibold font-display text-[var(--sv-error)]">
            <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>Delete Sky Vault Account</span>
          </div>
          <p className="text-xs text-[var(--sv-text-secondary)]">
            Permanently removes your Sky Vault user profile, encrypted storage credentials, pooled file index, and native Sky Vault bytes. Files stored inside your external provider accounts (R2, B2, Storj, Tigris, MEGA, WebDAV, SFTP) are left untouched.
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            setConfirmPhrase('');
            setDeleteError(null);
            setShowDeleteConfirm(true);
          }}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold text-[var(--sv-error)] border border-[var(--sv-error)]/40 bg-[var(--sv-error-bg)]/60 hover:bg-[var(--sv-error-bg)]"
        >
          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Delete Account</span>
        </button>
      </section>

      {showDeleteConfirm && (
        <div
          className="fixed inset-0 z-50 backdrop-blur-[2px] flex items-center justify-center p-4"
          style={{ backgroundColor: 'var(--sv-backdrop)' }}
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="delete-account-title"
        >
          <div className="sv-card w-full max-w-md rounded-2xl border-[var(--sv-error)]/40 p-6 space-y-4">
            <h3
              id="delete-account-title"
              className="text-base font-bold font-display text-[var(--sv-error)]"
            >
              Permanently Delete Account?
            </h3>
            <p className="text-xs text-[var(--sv-text-secondary)] leading-relaxed">
              This will immediately delete your Sky Vault profile, encrypted storage credentials, unified pooled index, and native Sky Vault storage bytes. Your files inside external storage providers will remain untouched.
            </p>
            <div className="space-y-1">
              <label className="block text-xs font-medium text-[var(--sv-text)]">
                Type <code className="font-mono font-bold">DELETE</code> to confirm
              </label>
              <input
                type="text"
                value={confirmPhrase}
                onChange={(e) => setConfirmPhrase(e.target.value)}
                placeholder="DELETE"
                className="w-full px-3 py-2 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-input-bg)] text-sm font-mono text-[var(--sv-text)]"
              />
            </div>
            {deleteError && (
              <div className="text-xs text-[var(--sv-error)]">{deleteError}</div>
            )}
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShowDeleteConfirm(false)}
                className="px-4 py-2 rounded-lg text-xs font-medium border border-[var(--sv-border)] bg-[var(--sv-input-bg)]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleteBusy || confirmPhrase.trim() !== 'DELETE'}
                onClick={() => void handleConfirmDeleteAccount()}
                className="px-4 py-2 rounded-lg text-xs font-semibold bg-[var(--sv-error-fill)] text-white disabled:opacity-50"
              >
                {deleteBusy ? 'Deleting...' : 'Delete Forever'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
