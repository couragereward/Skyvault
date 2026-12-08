import { LogOut, ShieldCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import { AppShell, type NavSection } from './components/AppShell';
import { LoginPage } from './components/LoginPage';
import { SplashScreen } from './components/SplashScreen';
import { ThemeSelector } from './components/ThemeSelector';
import { TierLogo } from './components/TierLogo';
import { AdminConfigView } from './components/views/AdminConfigView';
import { BackupsView } from './components/views/BackupsView';
import { CloudAccountsView } from './components/views/CloudAccountsView';
import { DashboardView } from './components/views/DashboardView';
import { DiscoverStorageView } from './components/views/DiscoverStorageView';
import { DrawersView } from './components/views/DrawersView';
import { NativeVaultView } from './components/views/NativeVaultView';
import { PlansView } from './components/views/PlansView';
import { RecoveryView } from './components/views/RecoveryView';
import { SettingsView } from './components/views/SettingsView';
import { SviAssistantView } from './components/views/SviAssistantView';
import { useWorkspace } from './hooks/useWorkspace';
import { APP_NAME } from './lib/constants';
import { supabaseClient } from './lib/supabase';
import type { CloudProvider } from './types/skyvault';

type ScreenStage = 'splash' | 'login' | 'app' | 'admin';

export default function App() {
  const [stage, setStage] = useState<ScreenStage>('splash');
  const [activeSection, setActiveSection] = useState<NavSection>('dashboard');
  const [triggerUpload, setTriggerUpload] = useState(false);
  const [focusedProviderId, setFocusedProviderId] = useState<CloudProvider | null>(null);
  const [supabaseRecoveryMode, setSupabaseRecoveryMode] = useState(false);
  const [pendingPaymentVerify, setPendingPaymentVerify] = useState<{
    reference: string;
    transactionId?: string;
  } | null>(null);
  const [paymentCallbackNotice, setPaymentCallbackNotice] = useState<{
    tone: 'success' | 'error';
    text: string;
  } | null>(null);

  const {
    bootstrapQuery,
    workspaceQuery,
    pooledStateQuery,
    pooledPresetsQuery,
    sessionToken,
    adminSessionToken,
    activeTheme,
    themePreference,
    registerAccount,
    loginAccount,
    logoutAccount,
    deleteAccount,
    loginAdmin,
    logoutAdmin,
    requestUserForgotPassword,
    confirmUserResetPassword,
    requestAdminForgotPassword,
    confirmAdminResetPassword,
    updateTheme,
    dismissLegacyNotice,
    testPooledConnection,
    connectPooledAccount,
    updatePooledAccount,
    testExistingPooledAccount,
    syncPooledAccount,
    migratePooledAccount,
    disconnectPooledAccount,
    syncAllPooledAccounts,
    updatePooledSettings,
    uploadPooledFileChunked,
    deletePooledFile,
    downloadAuthenticatedBlob,
    createNativeFolder,
    uploadNativeFile,
    deleteNativeFile,
    startCheckout,
    verifyCheckout,
    downgradeToFree,
    runSubscriptionLifecycle,
    updateAdminPlanConfig,
    createAdminCustomPlan,
    uploadFile,
    mutateFile,
    deleteFilePermanent,
    retryBackup,
    addExclusion,
    removeExclusion,
    runRecoveryJob,
    sendSviMessage,
    confirmSviAction,
    invalidate,
  } = useWorkspace();

  // Capture Paystack/Flutterwave redirect callback reference on load
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const ref = params.get('payment_verify') || params.get('reference') || params.get('tx_ref');
    const transactionId = params.get('transaction_id') || undefined;
    if (!ref) return;

    setPendingPaymentVerify({ reference: ref, transactionId });
    setActiveSection('plans');
    setStage((prev) => (prev === 'splash' ? 'login' : prev));
    window.history.replaceState({}, document.title, window.location.pathname);
  }, []);

  // Automatically verify pending gateway callback once a user session exists
  useEffect(() => {
    if (!pendingPaymentVerify || !sessionToken) return;
    const { reference, transactionId } = pendingPaymentVerify;
    setPendingPaymentVerify(null);
    setStage('app');
    setActiveSection('plans');
    void verifyCheckout
      .mutateAsync({ reference, transaction_id: transactionId })
      .then(() => {
        setPaymentCallbackNotice({
          tone: 'success',
          text: `Payment reference ${reference} verified on the backend. Your subscription and native Sky Vault allocation are active.`,
        });
      })
      .catch((err) => {
        setPaymentCallbackNotice({
          tone: 'error',
          text: err instanceof Error ? err.message : 'Payment verification failed.',
        });
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingPaymentVerify, sessionToken]);

  // Listen for Supabase password recovery redirect links
  useEffect(() => {
    if (!supabaseClient) return;
    const {
      data: { subscription },
    } = supabaseClient.auth.onAuthStateChange((event) => {
      if (event === 'PASSWORD_RECOVERY') {
        setSupabaseRecoveryMode(true);
        setStage('login');
      }
    });
    return () => subscription.unsubscribe();
  }, []);

  if (stage === 'splash') {
    return <SplashScreen onComplete={() => setStage('login')} />;
  }

  if (
    stage === 'login' ||
    (stage === 'admin' && !adminSessionToken) ||
    (stage === 'app' && !sessionToken)
  ) {
    return (
      <LoginPage
        mode={bootstrapQuery.data?.mode ?? workspaceQuery.data?.mode ?? 'demo'}
        themePreference={themePreference}
        supabaseRecoveryMode={supabaseRecoveryMode}
        onClearSupabaseRecovery={() => setSupabaseRecoveryMode(false)}
        onSelectTheme={(theme) => {
          void updateTheme.mutateAsync(theme);
        }}
        onLogin={(payload) => loginAccount.mutateAsync(payload)}
        onRegister={(payload) => registerAccount.mutateAsync(payload)}
        onAdminLogin={(password) => loginAdmin.mutateAsync(password)}
        onRequestUserForgotPassword={(email) => requestUserForgotPassword.mutateAsync(email)}
        onConfirmUserResetPassword={(p) => confirmUserResetPassword.mutateAsync(p)}
        onRequestAdminForgotPassword={(email) => requestAdminForgotPassword.mutateAsync(email)}
        onConfirmAdminResetPassword={(p) => confirmAdminResetPassword.mutateAsync(p)}
        onAuthenticated={() => setStage('app')}
        onAdminAuthenticated={() => setStage('admin')}
        onReplaySplash={() => setStage('splash')}
      />
    );
  }

  if (workspaceQuery.isLoading) {
    return (
      <div className="min-h-screen bg-[var(--sv-bg)] text-[var(--sv-text)] flex items-center justify-center p-6">
        <div className="sv-card w-full max-w-md rounded-2xl p-6 space-y-4">
          <div className="h-5 w-40 rounded bg-[var(--sv-surface-muted)] animate-pulse" />
          <div className="h-4 w-full rounded bg-[var(--sv-surface-muted)] animate-pulse" />
          <div className="h-4 w-2/3 rounded bg-[var(--sv-surface-muted)] animate-pulse" />
        </div>
      </div>
    );
  }

  if (workspaceQuery.isError || !workspaceQuery.data) {
    return (
      <div className="min-h-screen bg-[var(--sv-bg)] text-[var(--sv-text)] flex items-center justify-center p-6">
        <div className="sv-card w-full max-w-md rounded-2xl border-[var(--sv-error)]/40 p-6 space-y-3">
          <h1 className="text-lg font-semibold font-display text-[var(--sv-error)]">
            Unable to load Sky Vault workspace
          </h1>
          <p className="text-sm text-[var(--sv-text-secondary)]">
            {workspaceQuery.error instanceof Error
              ? workspaceQuery.error.message
              : 'The workspace server did not respond.'}
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => workspaceQuery.refetch()}
              className="sv-primary-btn px-4 py-2 rounded-lg text-xs font-semibold"
            >
              Retry Connection
            </button>
            <button
              type="button"
              onClick={() => setStage('login')}
              className="px-4 py-2 rounded-lg text-xs font-medium border border-[var(--sv-border)] bg-[var(--sv-input-bg)]"
            >
              Back to Sign In
            </button>
          </div>
        </div>
      </div>
    );
  }

  const workspace = workspaceQuery.data;
  const pooledState = pooledStateQuery.data ?? null;
  const pooledPresets = pooledPresetsQuery.data ?? null;

  async function handleSignOut() {
    if (supabaseClient) {
      await supabaseClient.auth.signOut().catch(() => undefined);
    }
    await logoutAccount.mutateAsync().catch(() => undefined);
    setStage('login');
  }

  async function handleAdminSignOut() {
    await logoutAdmin.mutateAsync().catch(() => undefined);
    setStage('login');
  }

  async function handleDeleteAccount() {
    await deleteAccount.mutateAsync();
    if (supabaseClient) {
      await supabaseClient.auth.signOut().catch(() => undefined);
    }
    setActiveSection('dashboard');
    setStage('login');
  }

  if (stage === 'admin' && adminSessionToken) {
    return (
      <div className="min-h-screen flex flex-col bg-[var(--sv-bg)] text-[var(--sv-text)]">
        <header className="h-16 px-4 sm:px-6 border-b border-[var(--sv-nav-border)] bg-[var(--sv-nav-bg)] text-[var(--sv-nav-text)] flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <TierLogo
              planId={workspace.profile.plan_id}
              plans={workspace.plans}
              size="sm"
              surface="nav"
            />
            <div className="min-w-0">
              <div className="text-xs text-[var(--sv-nav-text-muted)] truncate flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-[var(--sv-accent-link)] shrink-0" aria-hidden="true" />
                <span>{APP_NAME} · Restricted Administrator Console</span>
              </div>
              <h1 className="text-base sm:text-lg font-semibold text-[var(--sv-nav-text)] truncate font-display">
                Admin Config Dashboard
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-2.5 sm:gap-3 shrink-0">
            <ThemeSelector
              value={themePreference}
              onChange={(theme) => {
                void updateTheme.mutateAsync(theme);
              }}
              surface="nav"
            />
            <button
              type="button"
              onClick={() => void handleAdminSignOut()}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold text-[var(--sv-error)] bg-[var(--sv-error-bg)]/80 hover:bg-[var(--sv-error-bg)] transition-colors whitespace-nowrap"
            >
              <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Sign Out Admin</span>
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-[1400px] w-full mx-auto">
          <AdminConfigView
            workspace={workspace}
            isAdminAuthenticated={Boolean(adminSessionToken)}
            onUpdatePlanConfig={(planId, updates) =>
              updateAdminPlanConfig.mutateAsync({ planId, updates })
            }
            onCreateCustomPlan={(p) => createAdminCustomPlan.mutateAsync(p)}
          />
        </main>
      </div>
    );
  }

  return (
    <AppShell
      activeSection={activeSection}
      onNavigate={setActiveSection}
      profile={workspace.profile}
      plans={workspace.plans}
      mode={workspace.mode}
      demoNotice={workspace.demo_notice}
      legacyMigrationNotice={workspace.legacy_migration_notice}
      onDismissLegacyNotice={() => void dismissLegacyNotice.mutateAsync()}
      themePreference={themePreference}
      onSelectTheme={(theme) => {
        void updateTheme.mutateAsync(theme);
      }}
      onSignOut={() => void handleSignOut()}
      onReplaySplash={() => setStage('splash')}
    >
      {activeSection === 'dashboard' && (
        <DashboardView
          workspace={workspace}
          pooledState={pooledState}
          onNavigate={setActiveSection}
          onQuickUpload={() => {
            setTriggerUpload(true);
            setActiveSection('drawers');
          }}
        />
      )}

      {activeSection === 'discover' && (
        <DiscoverStorageView
          workspace={workspace}
          pooledState={pooledState}
          pooledPresets={pooledPresets}
          focusedProviderId={focusedProviderId}
          onConsumeFocusedProvider={() => setFocusedProviderId(null)}
          onNavigate={setActiveSection}
          onTestPooledConnection={(creds) => testPooledConnection.mutateAsync(creds)}
          onConnectPooledAccount={(p) => connectPooledAccount.mutateAsync(p)}
        />
      )}

      {activeSection === 'accounts' && (
        <CloudAccountsView
          workspace={workspace}
          pooledState={pooledState}
          pooledPresets={pooledPresets}
          onNavigate={setActiveSection}
          onUpdatePooledAccount={(p) => updatePooledAccount.mutateAsync(p)}
          onTestPooledAccount={(id) => testExistingPooledAccount.mutateAsync(id)}
          onSyncPooledAccount={(id) => syncPooledAccount.mutateAsync(id)}
          onMigratePooledAccount={(id) => migratePooledAccount.mutateAsync(id)}
          onDisconnectPooledAccount={(id) => disconnectPooledAccount.mutateAsync(id)}
          onSyncAllPooled={() => syncAllPooledAccounts.mutateAsync()}
          onUpdatePooledSettings={(p) => updatePooledSettings.mutateAsync(p)}
        />
      )}

      {activeSection === 'native_vault' && (
        <NativeVaultView
          workspace={workspace}
          onNavigate={setActiveSection}
          onCreateFolder={(p) => createNativeFolder.mutateAsync(p)}
          onUploadNativeFile={(p) => uploadNativeFile.mutateAsync(p)}
          onDeleteNativeFile={(id) => deleteNativeFile.mutateAsync(id)}
          onDownloadFile={downloadAuthenticatedBlob}
        />
      )}

      {activeSection === 'drawers' && (
        <DrawersView
          workspace={workspace}
          pooledState={pooledState}
          openUploadInitially={triggerUpload}
          onConsumeUploadTrigger={() => setTriggerUpload(false)}
          onNavigate={setActiveSection}
          onUploadFile={(p) => uploadFile.mutateAsync(p)}
          onUploadPooledChunked={uploadPooledFileChunked}
          onDeletePooledFile={(id) => deletePooledFile.mutateAsync(id)}
          onDownloadFile={downloadAuthenticatedBlob}
          onMutateFile={(p) => mutateFile.mutateAsync(p)}
          onDeletePermanent={(p) => deleteFilePermanent.mutateAsync(p)}
        />
      )}

      {activeSection === 'backups' && (
        <BackupsView
          workspace={workspace}
          onRetryBackup={(id) => retryBackup.mutateAsync(id)}
          onAddExclusion={(p) => addExclusion.mutateAsync(p)}
          onRemoveExclusion={(id) => removeExclusion.mutateAsync(id)}
        />
      )}

      {activeSection === 'recovery' && (
        <RecoveryView
          workspace={workspace}
          onRunRecoveryJob={(p) => runRecoveryJob.mutateAsync(p)}
        />
      )}

      {activeSection === 'plans' && (
        <PlansView
          workspace={workspace}
          externalFeedback={paymentCallbackNotice}
          onDismissExternalFeedback={() => setPaymentCallbackNotice(null)}
          onStartCheckout={(p) => startCheckout.mutateAsync(p)}
          onVerifyCheckout={(p) => verifyCheckout.mutateAsync(p)}
          onDowngradeToFree={() => downgradeToFree.mutateAsync()}
          onRunLifecycle={(action) => runSubscriptionLifecycle.mutateAsync(action)}
        />
      )}

      {activeSection === 'svi' && (
        <SviAssistantView
          onSendMessage={sendSviMessage}
          onConfirmAction={confirmSviAction}
          onWorkspaceChanged={() => invalidate()}
          onActionNavigation={(handoff) => {
            if (handoff.open_provider_id) {
              setFocusedProviderId(handoff.open_provider_id);
            }
            if (handoff.navigate_to) {
              setActiveSection(handoff.navigate_to as NavSection);
            }
          }}
        />
      )}

      {activeSection === 'settings' && (
        <SettingsView
          workspace={workspace}
          themePreference={themePreference}
          activeTheme={activeTheme}
          onUpdateTheme={(theme) => updateTheme.mutateAsync(theme)}
          onDeleteAccount={handleDeleteAccount}
        />
      )}
    </AppShell>
  );
}
