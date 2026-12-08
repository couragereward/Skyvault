import { AlertTriangle, Check, CreditCard, ExternalLink, Shield, X } from 'lucide-react';
import { useState } from 'react';
import { formatBytes, formatDateTime, formatNaira } from '../../lib/constants';
import type { PaymentGateway, PlanId, WorkspacePayload } from '../../types/skyvault';
import { StatusBadge } from '../StatusBadge';
import { TierLogo } from '../TierLogo';

interface PlansViewProps {
  workspace: WorkspacePayload;
  externalFeedback?: { tone: 'success' | 'error'; text: string } | null;
  onDismissExternalFeedback?: () => void;
  onStartCheckout: (payload: {
    plan_id: PlanId;
    gateway: PaymentGateway;
    billing_cycle: 'monthly' | 'annual';
  }) => Promise<
    | { status: 'gateway_not_configured'; error: string; required_env_var: string; webhook_url: string; pending_reference: string }
    | { status: string; authorization_url?: string; reference?: string; access_code?: string }
  >;
  onVerifyCheckout: (payload: { reference: string; transaction_id?: string }) => Promise<unknown>;
  onDowngradeToFree: () => Promise<unknown>;
  onRunLifecycle: (
    action:
      | 'enter_grace_period'
      | 'expire_subscription'
      | 'cancel_subscription'
      | 'refund_latest'
      | 'restore_active',
  ) => Promise<unknown>;
}

export function PlansView({
  workspace,
  externalFeedback,
  onDismissExternalFeedback,
  onStartCheckout,
  onVerifyCheckout,
  onDowngradeToFree,
  onRunLifecycle,
}: PlansViewProps) {
  const { entitlements, gateway_availability } = workspace;
  const currentPlanId = workspace.profile.plan_id;
  const nextDefaultPlan: PlanId =
    currentPlanId === 'free'
      ? workspace.plans[1]?.id ?? 'free'
      : workspace.plans[2]?.id ?? workspace.plans[1]?.id ?? currentPlanId;

  const [previewPlanId, setPreviewPlanId] = useState<PlanId>(nextDefaultPlan);
  const [billingCycle, setBillingCycle] = useState<'monthly' | 'annual'>('monthly');
  const [gateway, setGateway] = useState<'paystack' | 'flutterwave'>('paystack');
  const [busyPlan, setBusyPlan] = useState<PlanId | null>(null);
  const [verifyingRef, setVerifyingRef] = useState(false);
  const [lifecycleBusy, setLifecycleBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [gatewayNotice, setGatewayNotice] = useState<{
    error: string;
    required_env_var: string;
    webhook_url: string;
    authorization_url?: string;
    reference?: string;
  } | null>(null);

  const previewPlan = workspace.plans.find((p) => p.id === previewPlanId) ?? workspace.plans[0];

  async function handlePlanSelect(planId: PlanId) {
    setBusyPlan(planId);
    setFeedback(null);
    setGatewayNotice(null);
    try {
      if (planId === 'free') {
        await onDowngradeToFree();
        setFeedback({
          tone: 'success',
          text: 'Downgraded to Free tier. Your existing connected accounts and any stored native Sky Vault files have been preserved safely.',
        });
        return;
      }

      const res = await onStartCheckout({
        plan_id: planId,
        gateway,
        billing_cycle: billingCycle,
      });

      if (res.status === 'gateway_not_configured' && 'required_env_var' in res) {
        setGatewayNotice({
          error: res.error,
          required_env_var: res.required_env_var,
          webhook_url: res.webhook_url,
          reference: res.pending_reference,
        });
        return;
      }

      if ('authorization_url' in res && res.authorization_url) {
        setGatewayNotice({
          error: `Checkout initialized cleanly on ${gateway}. Complete your NGN payment on the gateway checkout page to activate your plan via backend verification.`,
          required_env_var: '',
          webhook_url: `${gateway_availability.public_app_url}/api/webhooks/${gateway}`,
          authorization_url: res.authorization_url,
          reference: res.reference,
        });
      }
    } catch (err) {
      setFeedback({ tone: 'error', text: err instanceof Error ? err.message : 'Checkout failed' });
    } finally {
      setBusyPlan(null);
    }
  }

  async function triggerLifecycle(
    action:
      | 'enter_grace_period'
      | 'expire_subscription'
      | 'cancel_subscription'
      | 'refund_latest'
      | 'restore_active',
  ) {
    setLifecycleBusy(true);
    setFeedback(null);
    try {
      await onRunLifecycle(action);
      setFeedback({
        tone: 'success',
        text: `Applied lifecycle state "${action.replace(/_/g, ' ')}". Existing user files and external connections remain preserved.`,
      });
    } catch (err) {
      setFeedback({ tone: 'error', text: err instanceof Error ? err.message : 'Lifecycle update failed' });
    } finally {
      setLifecycleBusy(false);
    }
  }

  async function handleVerifyReference(reference: string) {
    setVerifyingRef(true);
    setFeedback(null);
    try {
      await onVerifyCheckout({ reference });
      setGatewayNotice(null);
      setFeedback({
        tone: 'success',
        text: `Payment reference ${reference} verified on the backend. Your subscription and entitlements are active.`,
      });
    } catch (err) {
      setFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Payment verification failed.',
      });
    } finally {
      setVerifyingRef(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Live Entitlement & Tier Preview Banner */}
      <section className="sv-hero-card rounded-xl p-6 flex flex-col lg:flex-row items-start lg:items-center justify-between gap-6">
        <div className="flex flex-col sm:flex-row items-start sm:items-center gap-5">
          <TierLogo planId={previewPlan.id} plans={workspace.plans} size="xl" />
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-[var(--sv-accent-link)]">
              <span>
                Active: {entitlements.plan_name} · {entitlements.connected_accounts_count} / {entitlements.max_cloud_accounts} Accounts
              </span>
              <StatusBadge
                compact
                tone={
                  entitlements.subscription_status === 'active' || entitlements.subscription_status === 'free'
                    ? 'success'
                    : entitlements.subscription_status === 'grace_period'
                      ? 'warning'
                      : 'error'
                }
                label={entitlements.subscription_status.replace(/_/g, ' ').toUpperCase()}
              />
            </div>
            <h2 className="text-xl font-bold font-display text-[var(--sv-heading)]">
              {previewPlan.vault_quota_bytes > 0
                ? `${previewPlan.name}: ${previewPlan.max_cloud_accounts} Accounts + ${formatBytes(previewPlan.vault_quota_bytes)} Native Sky Vault`
                : `${previewPlan.name}: ${previewPlan.max_cloud_accounts} External Cloud Accounts`}
            </h2>
            <p className="text-xs text-[var(--sv-text-secondary)] max-w-xl">
              {entitlements.retention_policy_summary}
            </p>
            {entitlements.renewal_date && (
              <p className="text-[11px] text-[var(--sv-text-secondary)] tabular-nums">
                Current period renews/expires: {formatDateTime(entitlements.renewal_date)}
              </p>
            )}
          </div>
        </div>

        <div className="flex flex-col sm:items-end gap-3 w-full lg:w-auto">
          <div className="inline-flex p-1 rounded-lg bg-[var(--sv-input-bg)] border border-[var(--sv-border)]">
            <button
              type="button"
              onClick={() => setBillingCycle('monthly')}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                billingCycle === 'monthly'
                  ? 'bg-[var(--sv-accent)] text-[var(--sv-accent-text)] font-semibold'
                  : 'text-[var(--sv-text-secondary)] hover:text-[var(--sv-text)]'
              }`}
            >
              Monthly (NGN)
            </button>
            <button
              type="button"
              onClick={() => setBillingCycle('annual')}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                billingCycle === 'annual'
                  ? 'bg-[var(--sv-accent)] text-[var(--sv-accent-text)] font-semibold'
                  : 'text-[var(--sv-text-secondary)] hover:text-[var(--sv-text)]'
              }`}
            >
              Annual (Save 2 Months)
            </button>
          </div>

          <div className="flex items-center gap-2 text-xs">
            <span className="text-[var(--sv-text-secondary)]">NGN Gateway:</span>
            <button
              type="button"
              onClick={() => setGateway('paystack')}
              className={`px-2.5 py-1 rounded border text-xs font-medium transition-colors ${
                gateway === 'paystack'
                  ? 'border-[var(--sv-accent)] bg-[var(--sv-selected-bg)] text-[var(--sv-heading)]'
                  : 'border-[var(--sv-border)] bg-[var(--sv-input-bg)] text-[var(--sv-text-secondary)]'
              }`}
            >
              Paystack{' '}
              {gateway_availability.paystack_configured
                ? gateway_availability.paystack_mode === 'live'
                  ? '✓ Live'
                  : '✓ Test Mode'
                : '(Setup Req)'}
            </button>
            <button
              type="button"
              onClick={() => setGateway('flutterwave')}
              className={`px-2.5 py-1 rounded border text-xs font-medium transition-colors ${
                gateway === 'flutterwave'
                  ? 'border-[var(--sv-accent)] bg-[var(--sv-selected-bg)] text-[var(--sv-heading)]'
                  : 'border-[var(--sv-border)] bg-[var(--sv-input-bg)] text-[var(--sv-text-secondary)]'
              }`}
            >
              Flutterwave {gateway_availability.flutterwave_configured ? '✓' : '(Setup Req)'}
            </button>
          </div>
        </div>
      </section>

      {externalFeedback && (
        <div
          role="status"
          className={`rounded-lg border px-4 py-3 text-xs font-medium flex items-center justify-between gap-2 ${
            externalFeedback.tone === 'success'
              ? 'border-[var(--sv-success-fill)]/30 bg-[var(--sv-success-bg)] text-[var(--sv-success)]'
              : 'border-[var(--sv-error-fill)]/30 bg-[var(--sv-error-bg)] text-[var(--sv-error)]'
          }`}
        >
          <span>{externalFeedback.text}</span>
          <button type="button" onClick={onDismissExternalFeedback} aria-label="Dismiss payment notification">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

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

      {gatewayNotice && (
        <div className="rounded-xl border border-[var(--sv-warning-fill)]/40 bg-[var(--sv-warning-bg)] p-4 space-y-2 text-xs text-[var(--sv-warning)]">
          <div className="font-semibold flex items-center gap-1.5">
            <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>
              {gatewayNotice.authorization_url
                ? 'Complete Payment via Official Gateway'
                : 'Backend Payment Verification Required'}
            </span>
          </div>
          <p>{gatewayNotice.error}</p>
          {gatewayNotice.required_env_var && (
            <p>
              Missing Server Secret:{' '}
              <code className="px-1.5 py-0.5 rounded bg-[var(--sv-surface-elevated)] text-[var(--sv-text)] font-mono">
                {gatewayNotice.required_env_var}
              </code>
            </p>
          )}
          <p>
            Webhook Endpoint:{' '}
            <code className="px-1.5 py-0.5 rounded bg-[var(--sv-surface-elevated)] text-[var(--sv-text)] font-mono">
              {gatewayNotice.webhook_url}
            </code>
          </p>
          {gatewayNotice.authorization_url && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <a
                href={gatewayNotice.authorization_url}
                target="_blank"
                rel="noopener noreferrer"
                className="sv-primary-btn inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold"
              >
                <span>Proceed to Checkout ({gatewayNotice.reference})</span>
                <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
              </a>
              {gatewayNotice.reference && (
                <button
                  type="button"
                  disabled={verifyingRef}
                  onClick={() => void handleVerifyReference(gatewayNotice.reference!)}
                  className="px-4 py-2 rounded-lg text-xs font-semibold border border-[var(--sv-border)] bg-[var(--sv-surface-elevated)] text-[var(--sv-text)] hover:bg-[var(--sv-surface-muted)] disabled:opacity-60"
                >
                  {verifyingRef ? 'Verifying...' : 'Verify Payment Now'}
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Plan Comparison Cards */}
      <section className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {workspace.plans.map((plan) => {
          const isCurrent = plan.id === currentPlanId;
          const price =
            billingCycle === 'annual' ? plan.price_ngn_annual : plan.price_ngn_monthly;
          return (
            <div
              key={plan.id}
              onMouseEnter={() => setPreviewPlanId(plan.id)}
              onFocus={() => setPreviewPlanId(plan.id)}
              className={`sv-card rounded-xl p-5 flex flex-col justify-between gap-5 ${
                isCurrent ? 'border-[var(--sv-accent)] ring-1 ring-[var(--sv-accent)]/40' : ''
              }`}
            >
              <div className="space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <TierLogo planId={plan.id} plans={workspace.plans} size="md" />
                  {isCurrent && <StatusBadge compact tone="success" label="Active Plan" />}
                </div>

                <div>
                  <h3 className="text-lg font-bold font-display text-[var(--sv-heading)]">
                    {plan.name}
                  </h3>
                  <p className="text-xs text-[var(--sv-text-secondary)] mt-0.5">
                    {plan.audience_label}
                  </p>
                </div>

                <div className="text-2xl font-bold font-display tabular-nums text-[var(--sv-heading)]">
                  {price === 0 ? '₦0' : formatNaira(price)}
                  <span className="text-xs font-normal text-[var(--sv-text-secondary)]">
                    {price === 0 ? ' forever' : billingCycle === 'annual' ? ' / year' : ' / month'}
                  </span>
                </div>

                <ul className="space-y-2 text-xs text-[var(--sv-text)] border-t border-[var(--sv-border)] pt-4">
                  <li className="flex items-center gap-2">
                    <Check className="w-3.5 h-3.5 text-[var(--sv-accent-link)] shrink-0" />
                    <span>
                      Connected External Accounts:{' '}
                      <strong className="tabular-nums">Up to {plan.max_cloud_accounts}</strong>
                    </span>
                  </li>
                  <li className="flex items-center gap-2">
                    <Check className="w-3.5 h-3.5 text-[var(--sv-accent-link)] shrink-0" />
                    <span>
                      My Sky Vault Native Storage:{' '}
                      <strong className="tabular-nums">
                        {plan.vault_quota_bytes > 0 ? formatBytes(plan.vault_quota_bytes) : '0 GB'}
                      </strong>
                    </span>
                  </li>
                  <li className="flex items-center gap-2">
                    <Check className="w-3.5 h-3.5 text-[var(--sv-accent-link)] shrink-0" />
                    <span>
                      Grace / Retention Policy:{' '}
                      <strong className="tabular-nums">
                        {plan.grace_period_days}d grace · {plan.retention_days}d retention
                      </strong>
                    </span>
                  </li>
                  <li className="flex items-center gap-2">
                    <Check className="w-3.5 h-3.5 text-[var(--sv-accent-link)] shrink-0" />
                    <span>
                      Duplicate-copy protection:{' '}
                      <strong>{plan.duplicate_copy_protection ? 'Included' : 'Not included'}</strong>
                    </span>
                  </li>
                  <li className="flex items-center gap-2">
                    <Check className="w-3.5 h-3.5 text-[var(--sv-accent-link)] shrink-0" />
                    <span>
                      Version history:{' '}
                      <strong className="tabular-nums">
                        {plan.version_history_days > 0 ? `${plan.version_history_days} days` : 'None'}
                      </strong>
                    </span>
                  </li>
                </ul>
              </div>

              <div className="space-y-2">
                <button
                  type="button"
                  disabled={isCurrent || busyPlan === plan.id}
                  onClick={() => handlePlanSelect(plan.id)}
                  className={`w-full py-2.5 px-4 rounded-lg text-xs font-semibold transition-opacity ${
                    isCurrent
                      ? 'border border-[var(--sv-border)] bg-[var(--sv-input-bg)] text-[var(--sv-text-secondary)] cursor-default'
                      : 'sv-primary-btn'
                  }`}
                >
                  {isCurrent
                    ? 'Current Plan'
                    : busyPlan === plan.id
                      ? 'Initializing...'
                      : plan.price_ngn_monthly === 0
                        ? 'Downgrade to Free (Preserves Data)'
                        : `Subscribe via ${gateway === 'paystack' ? 'Paystack' : 'Flutterwave'}`}
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewPlanId(plan.id)}
                  className="w-full py-1.5 text-[11px] font-medium text-[var(--sv-accent-link)] hover:underline"
                >
                  Preview {plan.name} Emblem
                </button>
              </div>
            </div>
          );
        })}
      </section>

      {/* Subscription Lifecycle & Retention Policies */}
      <section className="sv-card rounded-xl p-5 space-y-3">
        <div className="flex items-center gap-2">
          <Shield className="w-4 h-4 text-[var(--sv-accent-link)]" aria-hidden="true" />
          <h3 className="text-sm font-semibold font-display text-[var(--sv-heading)]">
            Subscription Lifecycle, Grace Period & Data Preservation Controls
          </h3>
        </div>
        <p className="text-xs text-[var(--sv-text-secondary)]">
          Sky Vault never silently deletes your native files or disconnects external accounts upon expiration or downgrade. Verify lifecycle states below:
        </p>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={lifecycleBusy}
            onClick={() => triggerLifecycle('enter_grace_period')}
            className="px-3 py-1.5 rounded-lg text-xs font-medium border border-[var(--sv-border)] bg-[var(--sv-input-bg)] hover:bg-[var(--sv-surface-muted)]"
          >
            Enter Grace Period
          </button>
          <button
            type="button"
            disabled={lifecycleBusy}
            onClick={() => triggerLifecycle('expire_subscription')}
            className="px-3 py-1.5 rounded-lg text-xs font-medium border border-[var(--sv-border)] bg-[var(--sv-input-bg)] hover:bg-[var(--sv-surface-muted)]"
          >
            Expire (Read-Only Retention)
          </button>
          <button
            type="button"
            disabled={lifecycleBusy}
            onClick={() => triggerLifecycle('cancel_subscription')}
            className="px-3 py-1.5 rounded-lg text-xs font-medium border border-[var(--sv-border)] bg-[var(--sv-input-bg)] hover:bg-[var(--sv-surface-muted)]"
          >
            Cancel Subscription
          </button>
          <button
            type="button"
            disabled={lifecycleBusy}
            onClick={() => triggerLifecycle('refund_latest')}
            className="px-3 py-1.5 rounded-lg text-xs font-medium border border-[var(--sv-border)] bg-[var(--sv-input-bg)] hover:bg-[var(--sv-surface-muted)]"
          >
            Mark Refunded
          </button>
          <button
            type="button"
            disabled={lifecycleBusy}
            onClick={() => triggerLifecycle('restore_active')}
            className="px-3 py-1.5 rounded-lg text-xs font-semibold border border-[var(--sv-accent)] text-[var(--sv-accent-link)] bg-[var(--sv-selected-bg)]"
          >
            Restore Active Status
          </button>
        </div>
      </section>

      {/* Subscription & Naira Payment History */}
      <section className="sv-card rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[var(--sv-border)] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <CreditCard className="w-4 h-4 text-[var(--sv-accent-link)]" aria-hidden="true" />
            <h3 className="text-base font-semibold font-display text-[var(--sv-heading)]">
              Subscription & Naira Payment History
            </h3>
          </div>
          <span className="text-xs text-[var(--sv-text-secondary)]">
            Backend-verified ledger only
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[var(--sv-border)] text-xs text-[var(--sv-text-secondary)]">
                <th className="py-2.5 px-4 font-medium">Reference</th>
                <th className="py-2.5 px-3 font-medium">Plan & Cycle</th>
                <th className="py-2.5 px-3 font-medium">Gateway & Status</th>
                <th className="py-2.5 px-3 font-medium text-right">Amount (NGN)</th>
                <th className="py-2.5 px-4 font-medium text-right">Date</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--sv-border)] text-sm">
              {workspace.subscriptions.map((sub) => (
                <tr key={sub.id} className="hover:bg-[var(--sv-surface-muted)]/60">
                  <td className="py-3 px-4 font-mono text-xs">{sub.gateway_reference}</td>
                  <td className="py-3 px-3 text-xs capitalize">
                    {sub.plan_id.replace('_', ' ')} · {sub.billing_cycle}
                  </td>
                  <td className="py-3 px-3 text-xs capitalize">
                    {sub.gateway} · {sub.status}
                  </td>
                  <td className="py-3 px-3 text-xs text-right tabular-nums font-medium">
                    {formatNaira(sub.amount_ngn)}
                  </td>
                  <td className="py-3 px-4 text-xs text-right tabular-nums text-[var(--sv-text-secondary)]">
                    {formatDateTime(sub.paid_at)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
