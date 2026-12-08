import {
  AlertTriangle,
  BotMessageSquare,
  Cloud,
  Compass,
  CreditCard,
  FolderKanban,
  HardDrive,
  HardDriveDownload,
  History,
  LayoutDashboard,
  LogOut,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  RotateCcw,
  Settings,
  X,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { APP_NAME } from '../lib/constants';
import type { PlanRecord, ProfileRecord, ThemePreference } from '../types/skyvault';
import { ThemeSelector } from './ThemeSelector';
import { TierLogo } from './TierLogo';

export type NavSection =
  | 'dashboard'
  | 'discover'
  | 'accounts'
  | 'native_vault'
  | 'drawers'
  | 'backups'
  | 'recovery'
  | 'plans'
  | 'svi'
  | 'settings';

interface AppShellProps {
  activeSection: NavSection;
  onNavigate: (section: NavSection) => void;
  profile: ProfileRecord;
  plans: PlanRecord[];
  mode: 'demo' | 'supabase';
  demoNotice: string;
  legacyMigrationNotice?: string | null;
  onDismissLegacyNotice?: () => void;
  themePreference: ThemePreference;
  onSelectTheme: (theme: ThemePreference) => void;
  onSignOut: () => void;
  onReplaySplash: () => void;
  children: ReactNode;
}

const BASE_NAV_ITEMS: Array<{
  id: NavSection;
  label: string;
  icon: typeof LayoutDashboard;
}> = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'discover', label: 'Discover Storage', icon: Compass },
  { id: 'accounts', label: 'Connected Accounts', icon: Cloud },
  { id: 'native_vault', label: 'My Sky Vault Storage', icon: HardDrive },
  { id: 'drawers', label: 'Storage Drawers', icon: FolderKanban },
  { id: 'backups', label: 'Lossless Backups', icon: History },
  { id: 'recovery', label: 'Recovery Centre', icon: HardDriveDownload },
  { id: 'plans', label: 'Plans & Billing', icon: CreditCard },
  { id: 'svi', label: 'Sky Vault Intelligence', icon: BotMessageSquare },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export function AppShell({
  activeSection,
  onNavigate,
  profile,
  plans,
  mode,
  demoNotice,
  legacyMigrationNotice,
  onDismissLegacyNotice,
  themePreference,
  onSelectTheme,
  onSignOut,
  onReplaySplash,
  children,
}: AppShellProps) {
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);

  const visibleNavItems = BASE_NAV_ITEMS;
  const currentPlan = plans.find((p) => p.id === profile.plan_id) ?? plans[0];
  const currentNav = visibleNavItems.find((item) => item.id === activeSection);

  const renderNavList = (collapsed: boolean, onAfterClick?: () => void) => (
    <nav aria-label="Primary navigation" className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
      {visibleNavItems.map((item) => {
        const Icon = item.icon;
        const active = item.id === activeSection;
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => {
              onNavigate(item.id);
              onAfterClick?.();
            }}
            title={collapsed ? item.label : undefined}
            aria-current={active ? 'page' : undefined}
            className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap min-h-[40px] ${
              active
                ? 'sv-primary-btn font-semibold'
                : 'text-[var(--sv-nav-text)]/80 hover:text-[var(--sv-nav-text)] hover:bg-[var(--sv-nav-hover)]'
            } ${collapsed ? 'justify-center px-2' : ''}`}
          >
            <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
            {!collapsed && <span className="truncate">{item.label}</span>}
          </button>
        );
      })}
    </nav>
  );

  return (
    <div className="min-h-screen flex bg-[var(--sv-bg)] text-[var(--sv-text)]">
      {/* Desktop / Tablet Sidebar */}
      <aside
        className={`hidden md:flex flex-col shrink-0 border-r border-[var(--sv-nav-border)] bg-[var(--sv-nav-bg)] text-[var(--sv-nav-text)] transition-[width,background-color,border-color] duration-200 ${
          sidebarCollapsed ? 'w-[76px]' : 'w-[260px]'
        }`}
      >
        <div className="h-16 px-4 flex items-center justify-between border-b border-[var(--sv-nav-border)]">
          {sidebarCollapsed ? (
            <TierLogo planId={profile.plan_id} plans={plans} size="sm" surface="nav" />
          ) : (
            <TierLogo planId={profile.plan_id} plans={plans} size="sm" showTierLabel surface="nav" />
          )}
          <button
            type="button"
            onClick={() => setSidebarCollapsed((v) => !v)}
            aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            className="p-1.5 rounded-md text-[var(--sv-nav-text-muted)] hover:text-[var(--sv-nav-text)] hover:bg-[var(--sv-nav-hover)]"
          >
            {sidebarCollapsed ? (
              <PanelLeftOpen className="w-4 h-4" />
            ) : (
              <PanelLeftClose className="w-4 h-4" />
            )}
          </button>
        </div>

        {renderNavList(sidebarCollapsed)}

        <div className="p-3 border-t border-[var(--sv-nav-border)] space-y-1">
          <button
            type="button"
            onClick={onReplaySplash}
            title={sidebarCollapsed ? 'Replay Splash' : undefined}
            className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium text-[var(--sv-nav-text)]/80 hover:text-[var(--sv-nav-text)] hover:bg-[var(--sv-nav-hover)] transition-colors ${
              sidebarCollapsed ? 'justify-center px-2' : ''
            }`}
          >
            <RotateCcw className="w-4 h-4 shrink-0" aria-hidden="true" />
            {!sidebarCollapsed && <span className="truncate">Replay Splash</span>}
          </button>
          <button
            type="button"
            onClick={onSignOut}
            title={sidebarCollapsed ? 'Sign Out' : undefined}
            className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium text-[var(--sv-nav-text)]/80 hover:text-[var(--sv-error)] hover:bg-[var(--sv-error-bg)] transition-colors ${
              sidebarCollapsed ? 'justify-center px-2' : ''
            }`}
          >
            <LogOut className="w-4 h-4 shrink-0" aria-hidden="true" />
            {!sidebarCollapsed && <span className="truncate">Sign Out</span>}
          </button>
        </div>
      </aside>

      {/* Mobile Slide-Over Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 md:hidden flex">
          <div
            className="fixed inset-0 backdrop-blur-[2px]"
            style={{ backgroundColor: 'var(--sv-backdrop)' }}
            onClick={() => setMobileOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative w-72 max-w-[85vw] bg-[var(--sv-nav-bg)] text-[var(--sv-nav-text)] border-r border-[var(--sv-nav-border)] flex flex-col z-10">
            <div className="h-16 px-4 flex items-center justify-between border-b border-[var(--sv-nav-border)]">
              <TierLogo planId={profile.plan_id} plans={plans} size="sm" showTierLabel surface="nav" />
              <button
                type="button"
                onClick={() => setMobileOpen(false)}
                aria-label="Close navigation menu"
                className="p-2 rounded-lg text-[var(--sv-nav-text-muted)] hover:text-[var(--sv-nav-text)]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            {renderNavList(false, () => setMobileOpen(false))}
            <div className="p-3 border-t border-[var(--sv-nav-border)] space-y-1">
              <button
                type="button"
                onClick={() => {
                  setMobileOpen(false);
                  onReplaySplash();
                }}
                className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium text-[var(--sv-nav-text)]/85 hover:bg-[var(--sv-nav-hover)]"
              >
                <RotateCcw className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Replay Splash</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMobileOpen(false);
                  onSignOut();
                }}
                className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium text-[var(--sv-error)] bg-[var(--sv-error-bg)]/70 hover:bg-[var(--sv-error-bg)]"
              >
                <LogOut className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Sign Out</span>
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-16 px-4 sm:px-6 border-b border-[var(--sv-nav-border)] bg-[var(--sv-nav-bg)] text-[var(--sv-nav-text)] flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              aria-label="Open navigation menu"
              className="md:hidden p-2 rounded-lg text-[var(--sv-nav-text-muted)] hover:bg-[var(--sv-nav-hover)]"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="min-w-0">
              <div className="text-xs text-[var(--sv-nav-text-muted)] truncate">
                {APP_NAME} / {currentNav?.label ?? 'Dashboard'}
              </div>
              <h1 className="text-base sm:text-lg font-semibold text-[var(--sv-nav-text)] truncate font-display">
                {currentNav?.label ?? 'Dashboard'}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-2.5 sm:gap-3 shrink-0">
            <ThemeSelector value={themePreference} onChange={onSelectTheme} surface="nav" />

            <button
              type="button"
              onClick={() => onNavigate('svi')}
              className="sv-primary-btn hidden sm:inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0"
            >
              <BotMessageSquare className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>Ask SVI</span>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('plans')}
              className="flex items-center gap-2.5 px-2 py-1 rounded-lg hover:bg-[var(--sv-nav-hover)] transition-colors"
              title="Manage plan & tier"
            >
              <TierLogo planId={profile.plan_id} plans={plans} size="sm" surface="nav" />
              <div className="hidden lg:block text-left">
                <div className="text-xs font-semibold text-[var(--sv-nav-text)] leading-tight">
                  {profile.full_name}
                </div>
                <div className="text-[11px] text-[var(--sv-nav-text-muted)] font-medium leading-tight">
                  {currentPlan?.name} Plan
                </div>
              </div>
            </button>
          </div>
        </header>

        {mode === 'demo' && (
          <div className="px-4 sm:px-6 py-2 bg-[var(--sv-surface)] border-b border-[var(--sv-border)] flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--sv-text)]">
            <span>
              <strong className="text-[var(--sv-heading)] font-semibold">Platform Mode:</strong>{' '}
              {demoNotice}
            </span>
            <button
              type="button"
              onClick={() => onNavigate('settings')}
              className="text-[var(--sv-accent-link)] font-semibold hover:underline whitespace-nowrap"
            >
              View Integration Matrix
            </button>
          </div>
        )}

        {legacyMigrationNotice && (
          <div
            role="status"
            className="px-4 sm:px-6 py-2.5 border-b border-[var(--sv-warning-fill)]/30 bg-[var(--sv-warning-bg)] text-[var(--sv-warning)] flex items-center justify-between gap-3 text-xs font-medium"
          >
            <div className="flex items-center gap-2 min-w-0">
              <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>{legacyMigrationNotice}</span>
            </div>
            {onDismissLegacyNotice && (
              <button
                type="button"
                onClick={onDismissLegacyNotice}
                aria-label="Dismiss legacy migration notice"
                className="shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        )}

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-[1400px] w-full mx-auto">
          {children}
        </main>
      </div>
    </div>
  );
}
