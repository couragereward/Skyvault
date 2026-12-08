import { Plus, Save, Shield, Sliders } from 'lucide-react';
import { useState } from 'react';
import { formatBytes, formatDateTime, formatNaira } from '../../lib/constants';
import type { PlanRecord, TierCode, WorkspacePayload } from '../../types/skyvault';
import { StatusBadge } from '../StatusBadge';

const GB = 1024 * 1024 * 1024;

interface AdminConfigViewProps {
  workspace: WorkspacePayload;
  isAdminAuthenticated: boolean;
  onUpdatePlanConfig: (
    planId: string,
    updates: Partial<{
      name: string;
      audience_label: string;
      max_cloud_accounts: number;
      vault_quota_bytes: number;
      price_ngn_monthly: number;
      price_ngn_annual: number;
      grace_period_days: number;
      retention_days: number;
      version_history_days: number;
      duplicate_copy_protection: boolean;
      lossless_dedup_tools: boolean;
      enhanced_recovery: boolean;
      billing_intervals: Array<'monthly' | 'annual'>;
    }>,
  ) => Promise<unknown>;
  onCreateCustomPlan: (payload: {
    id: string;
    name: string;
    tier_code: TierCode;
    audience_label: string;
    max_cloud_accounts: number;
    vault_quota_bytes: number;
    price_ngn_monthly: number;
    price_ngn_annual: number;
    grace_period_days: number;
    retention_days: number;
  }) => Promise<unknown>;
}

interface PlanDraft {
  name: string;
  audience_label: string;
  max_cloud_accounts: number;
  vault_quota_gb: number;
  price_ngn_monthly: number;
  price_ngn_annual: number;
  grace_period_days: number;
  retention_days: number;
  version_history_days: number;
  duplicate_copy_protection: boolean;
  lossless_dedup_tools: boolean;
  enhanced_recovery: boolean;
}

function toDraft(plan: PlanRecord): PlanDraft {
  return {
    name: plan.name,
    audience_label: plan.audience_label,
    max_cloud_accounts: plan.max_cloud_accounts,
    vault_quota_gb: Math.round(plan.vault_quota_bytes / GB),
    price_ngn_monthly: plan.price_ngn_monthly,
    price_ngn_annual: plan.price_ngn_annual,
    grace_period_days: plan.grace_period_days,
    retention_days: plan.retention_days,
    version_history_days: plan.version_history_days,
    duplicate_copy_protection: plan.duplicate_copy_protection,
    lossless_dedup_tools: plan.lossless_dedup_tools,
    enhanced_recovery: plan.enhanced_recovery,
  };
}

export function AdminConfigView({
  workspace,
  isAdminAuthenticated,
  onUpdatePlanConfig,
  onCreateCustomPlan,
}: AdminConfigViewProps) {
  const [drafts, setDrafts] = useState<Record<string, PlanDraft>>(() =>
    Object.fromEntries(workspace.plans.map((p) => [p.id, toDraft(p)])),
  );
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  const [showNewPlan, setShowNewPlan] = useState(false);
  const [newPlanId, setNewPlanId] = useState('');
  const [newPlanName, setNewPlanName] = useState('');
  const [newTierCode, setNewTierCode] = useState<TierCode>('gold');
  const [newAudience, setNewAudience] = useState('Custom team storage plan');
  const [newMaxAccounts, setNewMaxAccounts] = useState(20);
  const [newQuotaGb, setNewQuotaGb] = useState(250);
  const [newMonthlyPrice, setNewMonthlyPrice] = useState(9500);
  const [newAnnualPrice, setNewAnnualPrice] = useState(95000);
  const [newGraceDays, setNewGraceDays] = useState(14);
  const [newRetentionDays, setNewRetentionDays] = useState(60);

  if (!isAdminAuthenticated) {
    return (
      <div className="sv-card rounded-xl p-6 space-y-2">
        <h2 className="text-base font-bold font-display text-[var(--sv-heading)]">
          Administrator Access Required
        </h2>
        <p className="text-xs text-[var(--sv-text-secondary)]">
          Sign in from the Admin Login tab on the Login Page with the special administrator password to access the configuration dashboard.
        </p>
      </div>
    );
  }

  function updateField<K extends keyof PlanDraft>(planId: string, field: K, value: PlanDraft[K]) {
    setDrafts((prev) => {
      const base = prev[planId] ?? toDraft(workspace.plans.find((p) => p.id === planId)!);
      return {
        ...prev,
        [planId]: { ...base, [field]: value },
      };
    });
  }

  async function savePlan(planId: string) {
    const draft = drafts[planId];
    if (!draft) return;
    setBusyId(planId);
    setFeedback(null);
    try {
      await onUpdatePlanConfig(planId, {
        name: draft.name,
        audience_label: draft.audience_label,
        max_cloud_accounts: Number(draft.max_cloud_accounts),
        vault_quota_bytes: Math.max(0, Number(draft.vault_quota_gb)) * GB,
        price_ngn_monthly: Number(draft.price_ngn_monthly),
        price_ngn_annual: Number(draft.price_ngn_annual),
        grace_period_days: Number(draft.grace_period_days),
        retention_days: Number(draft.retention_days),
        version_history_days: Number(draft.version_history_days),
        duplicate_copy_protection: draft.duplicate_copy_protection,
        lossless_dedup_tools: draft.lossless_dedup_tools,
        enhanced_recovery: draft.enhanced_recovery,
      });
      setFeedback({
        tone: 'success',
        text: `Updated "${draft.name}" entitlements and persisted audit log entry.`,
      });
    } catch (err) {
      setFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Unable to save plan configuration',
      });
    } finally {
      setBusyId(null);
    }
  }

  async function handleCreateCustom(e: React.FormEvent) {
    e.preventDefault();
    setBusyId('__new__');
    setFeedback(null);
    try {
      const created = (await onCreateCustomPlan({
        id: newPlanId,
        name: newPlanName,
        tier_code: newTierCode,
        audience_label: newAudience,
        max_cloud_accounts: Number(newMaxAccounts),
        vault_quota_bytes: Math.max(0, Number(newQuotaGb)) * GB,
        price_ngn_monthly: Number(newMonthlyPrice),
        price_ngn_annual: Number(newAnnualPrice),
        grace_period_days: Number(newGraceDays),
        retention_days: Number(newRetentionDays),
      })) as { plan?: PlanRecord };
      if (created?.plan) {
        setDrafts((prev) => ({ ...prev, [created.plan!.id]: toDraft(created.plan!) }));
      }
      setShowNewPlan(false);
      setNewPlanId('');
      setNewPlanName('');
      setFeedback({ tone: 'success', text: `Created custom subscription tier "${newPlanName}".` });
    } catch (err) {
      setFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Unable to create custom plan',
      });
    } finally {
      setBusyId(null);
    }
  }

  const adminAudits = workspace.audit_log.filter((a) => a.actor === 'admin');

  return (
    <div className="space-y-6">
      <section className="sv-hero-card rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1 max-w-2xl">
          <div className="flex items-center gap-2">
            <Sliders className="w-4 h-4 text-[var(--sv-accent-link)]" aria-hidden="true" />
            <h2 className="text-base font-semibold font-display text-[var(--sv-heading)]">
              Admin Subscription & Entitlement Configuration
            </h2>
          </div>
          <p className="text-xs text-[var(--sv-text-secondary)]">
            Dynamically configure connected account limits, native Sky Vault Storage quotas, NGN pricing, grace periods, and custom subscription tiers. Changes take effect immediately across backend checks and UI views.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowNewPlan((v) => !v)}
          className="sv-primary-btn inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold"
        >
          <Plus className="w-3.5 h-3.5" aria-hidden="true" />
          <span>{showNewPlan ? 'Close Custom Tier Form' : 'Create Custom Plan Tier'}</span>
        </button>
      </section>

      {feedback && (
        <div
          role="status"
          className={`rounded-lg border px-4 py-3 text-xs font-medium ${
            feedback.tone === 'success'
              ? 'border-[var(--sv-success-fill)]/30 bg-[var(--sv-success-bg)] text-[var(--sv-success)]'
              : 'border-[var(--sv-error-fill)]/30 bg-[var(--sv-error-bg)] text-[var(--sv-error)]'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {showNewPlan && (
        <form onSubmit={handleCreateCustom} className="sv-card rounded-xl p-5 space-y-4">
          <h3 className="text-sm font-bold font-display text-[var(--sv-heading)]">
            New Custom Subscription Plan
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div>
              <label className="block font-medium mb-1">Plan ID (slug)</label>
              <input
                type="text"
                required
                value={newPlanId}
                onChange={(e) => setNewPlanId(e.target.value)}
                placeholder="enterprise_2tb"
                className="w-full px-3 py-2 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-input-bg)] font-mono"
              />
            </div>
            <div>
              <label className="block font-medium mb-1">Display Name</label>
              <input
                type="text"
                required
                value={newPlanName}
                onChange={(e) => setNewPlanName(e.target.value)}
                placeholder="Enterprise Studio"
                className="w-full px-3 py-2 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-input-bg)]"
              />
            </div>
            <div>
              <label className="block font-medium mb-1">Emblem Tier</label>
              <select
                value={newTierCode}
                onChange={(e) => setNewTierCode(e.target.value as TierCode)}
                className="w-full px-3 py-2 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-input-bg)]"
              >
                <option value="stone">Silver / Stone</option>
                <option value="gold">Gold</option>
                <option value="diamond">Diamond</option>
              </select>
            </div>
            <div>
              <label className="block font-medium mb-1">Max External Accounts</label>
              <input
                type="number"
                min={1}
                max={500}
                value={newMaxAccounts}
                onChange={(e) => setNewMaxAccounts(Number(e.target.value))}
                className="w-full px-3 py-2 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-input-bg)] tabular-nums"
              />
            </div>
            <div>
              <label className="block font-medium mb-1">Native Sky Vault Storage (GB)</label>
              <input
                type="number"
                min={0}
                value={newQuotaGb}
                onChange={(e) => setNewQuotaGb(Number(e.target.value))}
                className="w-full px-3 py-2 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-input-bg)] tabular-nums"
              />
            </div>
            <div>
              <label className="block font-medium mb-1">Monthly Price (NGN)</label>
              <input
                type="number"
                min={0}
                value={newMonthlyPrice}
                onChange={(e) => setNewMonthlyPrice(Number(e.target.value))}
                className="w-full px-3 py-2 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-input-bg)] tabular-nums"
              />
            </div>
            <div>
              <label className="block font-medium mb-1">Annual Price (NGN)</label>
              <input
                type="number"
                min={0}
                value={newAnnualPrice}
                onChange={(e) => setNewAnnualPrice(Number(e.target.value))}
                className="w-full px-3 py-2 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-input-bg)] tabular-nums"
              />
            </div>
            <div>
              <label className="block font-medium mb-1">Grace Period (Days)</label>
              <input
                type="number"
                min={0}
                value={newGraceDays}
                onChange={(e) => setNewGraceDays(Number(e.target.value))}
                className="w-full px-3 py-2 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-input-bg)] tabular-nums"
              />
            </div>
            <div>
              <label className="block font-medium mb-1">Retention Window (Days)</label>
              <input
                type="number"
                min={0}
                value={newRetentionDays}
                onChange={(e) => setNewRetentionDays(Number(e.target.value))}
                className="w-full px-3 py-2 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-input-bg)] tabular-nums"
              />
            </div>
            <div className="sm:col-span-3">
              <label className="block font-medium mb-1">Audience Description</label>
              <input
                type="text"
                value={newAudience}
                onChange={(e) => setNewAudience(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-input-bg)]"
              />
            </div>
          </div>
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={busyId === '__new__'}
              className="sv-primary-btn px-4 py-2 rounded-lg text-xs font-semibold"
            >
              {busyId === '__new__' ? 'Creating Plan...' : 'Create Plan Tier'}
            </button>
          </div>
        </form>
      )}

      {/* Plan Configuration Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {workspace.plans.map((plan) => {
          const draft = drafts[plan.id] ?? toDraft(plan);
          return (
            <div key={plan.id} className="sv-card rounded-xl p-5 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-base font-bold font-display text-[var(--sv-heading)]">
                    {plan.name}
                  </h3>
                  <div className="text-[11px] font-mono text-[var(--sv-text-secondary)]">
                    id: {plan.id} · {plan.max_cloud_accounts} accounts ·{' '}
                    {plan.vault_quota_bytes > 0 ? formatBytes(plan.vault_quota_bytes) : '0 GB'}
                  </div>
                </div>
                <StatusBadge
                  compact
                  tone="success"
                  label={plan.price_ngn_monthly === 0 ? 'Free' : formatNaira(plan.price_ngn_monthly)}
                />
              </div>

              <div className="space-y-2.5 text-xs">
                <div>
                  <label className="block font-medium mb-1">Plan Name</label>
                  <input
                    type="text"
                    value={draft.name}
                    onChange={(e) => updateField(plan.id, 'name', e.target.value)}
                    className="w-full px-3 py-1.5 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-input-bg)]"
                  />
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block font-medium mb-1">Max Accounts</label>
                    <input
                      type="number"
                      min={1}
                      max={500}
                      value={draft.max_cloud_accounts}
                      onChange={(e) =>
                        updateField(plan.id, 'max_cloud_accounts', Number(e.target.value))
                      }
                      className="w-full px-3 py-1.5 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-input-bg)] tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block font-medium mb-1">Native Storage (GB)</label>
                    <input
                      type="number"
                      min={0}
                      value={draft.vault_quota_gb}
                      onChange={(e) =>
                        updateField(plan.id, 'vault_quota_gb', Number(e.target.value))
                      }
                      className="w-full px-3 py-1.5 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-input-bg)] tabular-nums"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block font-medium mb-1">Monthly (₦)</label>
                    <input
                      type="number"
                      min={0}
                      value={draft.price_ngn_monthly}
                      onChange={(e) =>
                        updateField(plan.id, 'price_ngn_monthly', Number(e.target.value))
                      }
                      className="w-full px-3 py-1.5 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-input-bg)] tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block font-medium mb-1">Annual (₦)</label>
                    <input
                      type="number"
                      min={0}
                      value={draft.price_ngn_annual}
                      onChange={(e) =>
                        updateField(plan.id, 'price_ngn_annual', Number(e.target.value))
                      }
                      className="w-full px-3 py-1.5 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-input-bg)] tabular-nums"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="block font-medium mb-1">Grace (d)</label>
                    <input
                      type="number"
                      min={0}
                      value={draft.grace_period_days}
                      onChange={(e) =>
                        updateField(plan.id, 'grace_period_days', Number(e.target.value))
                      }
                      className="w-full px-2.5 py-1.5 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-input-bg)] tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block font-medium mb-1">Retention (d)</label>
                    <input
                      type="number"
                      min={0}
                      value={draft.retention_days}
                      onChange={(e) =>
                        updateField(plan.id, 'retention_days', Number(e.target.value))
                      }
                      className="w-full px-2.5 py-1.5 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-input-bg)] tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block font-medium mb-1">Versions (d)</label>
                    <input
                      type="number"
                      min={0}
                      value={draft.version_history_days}
                      onChange={(e) =>
                        updateField(plan.id, 'version_history_days', Number(e.target.value))
                      }
                      className="w-full px-2.5 py-1.5 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-input-bg)] tabular-nums"
                    />
                  </div>
                </div>

                <div className="space-y-1.5 pt-2 border-t border-[var(--sv-border)]">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.duplicate_copy_protection}
                      onChange={(e) =>
                        updateField(plan.id, 'duplicate_copy_protection', e.target.checked)
                      }
                    />
                    <span>Duplicate-copy protection</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.lossless_dedup_tools}
                      onChange={(e) =>
                        updateField(plan.id, 'lossless_dedup_tools', e.target.checked)
                      }
                    />
                    <span>Lossless deduplication tools</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.enhanced_recovery}
                      onChange={(e) =>
                        updateField(plan.id, 'enhanced_recovery', e.target.checked)
                      }
                    />
                    <span>Enhanced recovery</span>
                  </label>
                </div>
              </div>

              <button
                type="button"
                disabled={busyId === plan.id}
                onClick={() => savePlan(plan.id)}
                className="w-full sv-primary-btn inline-flex items-center justify-center gap-1.5 py-2 px-4 rounded-lg text-xs font-semibold disabled:opacity-60"
              >
                <Save className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{busyId === plan.id ? 'Saving...' : 'Save Entitlement Rules'}</span>
              </button>
            </div>
          );
        })}
      </div>

      {/* Admin Audit Log */}
      <section className="sv-card rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[var(--sv-border)] flex items-center gap-2">
          <Shield className="w-4 h-4 text-[var(--sv-accent-link)]" aria-hidden="true" />
          <h3 className="text-base font-semibold font-display text-[var(--sv-heading)]">
            Admin Configuration Audit Trail ({adminAudits.length})
          </h3>
        </div>
        {adminAudits.length === 0 ? (
          <div className="p-6 text-xs text-[var(--sv-text-secondary)]">
            No configuration modifications recorded yet. Updating any tier above creates an immutable audit record.
          </div>
        ) : (
          <div className="divide-y divide-[var(--sv-border)] text-xs">
            {adminAudits.slice(0, 10).map((entry) => (
              <div key={entry.id} className="px-5 py-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="font-semibold text-[var(--sv-text)]">{entry.action}</span>{' '}
                  <span className="font-mono text-[var(--sv-text-secondary)]">
                    ({entry.resource_id})
                  </span>
                </div>
                <span className="text-[var(--sv-text-secondary)] tabular-nums">
                  {formatDateTime(entry.created_at)}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
