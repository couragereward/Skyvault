import { BotMessageSquare, Check, ExternalLink, RotateCcw, Send, ShieldAlert, X } from 'lucide-react';
import { useState } from 'react';
import type { CloudProvider, PendingSviAction, SviMessage } from '../../types/skyvault';

interface SviAssistantViewProps {
  onSendMessage: (payload: {
    message: string;
    history: Array<{ role: 'user' | 'assistant'; content: string }>;
  }) => Promise<{
    reply: string;
    tools_used?: string[];
    pending_action?: PendingSviAction | null;
  }>;
  onConfirmAction: (payload: {
    action_id: string;
    decision: 'confirm' | 'cancel';
  }) => Promise<{
    confirmed?: boolean;
    cancelled?: boolean;
    navigate_to?: string;
    open_provider_id?: CloudProvider;
    open_registration_url?: string;
  }>;
  onWorkspaceChanged: () => void;
  onActionNavigation?: (handoff: {
    navigate_to?: string;
    open_provider_id?: CloudProvider;
    open_registration_url?: string;
  }) => void;
}

const SUGGESTED_PROMPTS = [
  'Which free credential-based storage providers can I pool inside Sky Vault?',
  'Check my connected account limit and compare Pooled External Storage vs My Sky Vault Storage.',
  'How do I create and connect a Cloudflare R2 or Backblaze B2 bucket?',
  'Diagnose any full or error storage accounts and failed backups.',
];

export function SviAssistantView({
  onSendMessage,
  onConfirmAction,
  onWorkspaceChanged,
  onActionNavigation,
}: SviAssistantViewProps) {
  const [messages, setMessages] = useState<SviMessage[]>([
    {
      id: 'svi-welcome',
      role: 'assistant',
      content:
        'I am Sky Vault Intelligence (SVI). Ask me to discover credential-based storage providers (Cloudflare R2, Backblaze B2, Storj, Tigris, MEGA, WebDAV, SFTP), guide account setup, inspect your pooled storage vs My Sky Vault Storage, detect duplicates, or diagnose backups. Any state-changing action requires your confirmation.',
      tools_used: [],
      created_at: new Date().toISOString(),
    },
  ]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [failedPrompt, setFailedPrompt] = useState<string | null>(null);
  const [resolvedActions, setResolvedActions] = useState<
    Record<string, { state: 'confirmed' | 'cancelled'; registrationUrl?: string }>
  >({});

  async function sendPrompt(promptText: string, isRetry = false) {
    const trimmed = promptText.trim();
    if (!trimmed || loading) return;

    setErrorText(null);
    setFailedPrompt(null);

    let historyForApi: Array<{ role: 'user' | 'assistant'; content: string }>;
    if (isRetry) {
      historyForApi = messages
        .filter((m) => m.id !== 'svi-welcome')
        .slice(0, -1)
        .map((m) => ({ role: m.role, content: m.content }));
    } else {
      const userMsg: SviMessage = {
        id: `user-${Date.now()}`,
        role: 'user',
        content: trimmed,
        tools_used: [],
        created_at: new Date().toISOString(),
      };
      const nextHistory = [...messages, userMsg];
      setMessages(nextHistory);
      setInput('');
      historyForApi = nextHistory
        .filter((m) => m.id !== 'svi-welcome')
        .slice(0, -1)
        .map((m) => ({ role: m.role, content: m.content }));
    }

    setLoading(true);

    try {
      const data = await onSendMessage({
        message: trimmed,
        history: historyForApi,
      });
      const assistantMsg: SviMessage = {
        id: `svi-${Date.now()}`,
        role: 'assistant',
        content: data.reply,
        tools_used: Array.isArray(data.tools_used) ? data.tools_used : [],
        pending_action: data.pending_action ?? null,
        created_at: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, assistantMsg]);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : 'Unable to reach SVI');
      setFailedPrompt(trimmed);
    } finally {
      setLoading(false);
    }
  }

  async function handleActionDecision(
    pending: PendingSviAction,
    decision: 'confirm' | 'cancel',
  ) {
    setErrorText(null);
    try {
      const data = await onConfirmAction({ action_id: pending.action_id, decision });
      setResolvedActions((prev) => ({
        ...prev,
        [pending.action_id]: {
          state: decision === 'confirm' ? 'confirmed' : 'cancelled',
          registrationUrl: data.open_registration_url,
        },
      }));
      if (decision === 'confirm') {
        onWorkspaceChanged();
        if (data.navigate_to || data.open_provider_id) {
          onActionNavigation?.({
            navigate_to: data.navigate_to,
            open_provider_id: data.open_provider_id,
            open_registration_url: data.open_registration_url,
          });
        }
      }
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : 'Unable to execute action');
    }
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      <div className="lg:col-span-8 sv-card rounded-xl flex flex-col min-h-[560px]">
        <div className="px-5 py-4 border-b border-[var(--sv-border)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <BotMessageSquare className="w-5 h-5 text-[var(--sv-accent-link)]" aria-hidden="true" />
            <div>
              <h2 className="text-base font-semibold font-display text-[var(--sv-heading)]">
                Sky Vault Intelligence (SVI)
              </h2>
              <p className="text-xs text-[var(--sv-text-secondary)]">
                Provider discovery · Account limit checks · Zero raw credentials exposed · Confirmation-gated actions
              </p>
            </div>
          </div>
        </div>

        {/* Message Stream */}
        <div className="flex-1 p-5 space-y-4 overflow-y-auto max-h-[540px]">
          {messages.map((msg) => {
            const resolved = msg.pending_action
              ? resolvedActions[msg.pending_action.action_id]
              : undefined;
            return (
              <div
                key={msg.id}
                className={`flex flex-col ${
                  msg.role === 'user' ? 'items-end' : 'items-start'
                } space-y-2`}
              >
                <div
                  className={`max-w-[85%] rounded-xl px-4 py-3 text-sm whitespace-pre-wrap leading-relaxed ${
                    msg.role === 'user'
                      ? 'bg-[var(--sv-accent)] text-[var(--sv-accent-text)] font-medium'
                      : 'border border-[var(--sv-border)] bg-[var(--sv-input-bg)] text-[var(--sv-text)]'
                  }`}
                >
                  {msg.content}
                </div>

                {msg.tools_used.length > 0 && (
                  <div className="text-[11px] text-[var(--sv-text-secondary)] font-mono">
                    Verified with tools: {msg.tools_used.join(' · ')}
                  </div>
                )}

                {msg.pending_action && (
                  <div className="w-full max-w-md rounded-xl border border-[var(--sv-accent)] bg-[var(--sv-selected-bg)] p-4 space-y-3">
                    <div className="flex items-start gap-2">
                      <ShieldAlert
                        className="w-4 h-4 text-[var(--sv-accent-link)] shrink-0 mt-0.5"
                        aria-hidden="true"
                      />
                      <div className="space-y-1">
                        <div className="text-xs font-semibold text-[var(--sv-heading)]">
                          Confirmation Required
                        </div>
                        <p className="text-xs text-[var(--sv-text)]">
                          {msg.pending_action.summary}
                        </p>
                        {msg.pending_action.blocked_reason && (
                          <p className="text-xs font-medium text-[var(--sv-error)]">
                            {msg.pending_action.blocked_reason}
                          </p>
                        )}
                      </div>
                    </div>

                    {resolved ? (
                      <div className="space-y-2 text-xs font-medium text-[var(--sv-text-secondary)]">
                        <div>Action {resolved.state}.</div>
                        {resolved.registrationUrl && (
                          <a
                            href={resolved.registrationUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="sv-primary-btn inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold"
                          >
                            <span>Open Official Signup Page</span>
                            <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                          </a>
                        )}
                      </div>
                    ) : (
                      <div className="flex items-center gap-2">
                        {!msg.pending_action.blocked_reason && (
                          <button
                            type="button"
                            onClick={() => void handleActionDecision(msg.pending_action!, 'confirm')}
                            className="sv-primary-btn inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold"
                          >
                            <Check className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Confirm & Continue</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleActionDecision(msg.pending_action!, 'cancel')}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-[var(--sv-border)] bg-[var(--sv-input-bg)] hover:bg-[var(--sv-surface-muted)]"
                        >
                          <X className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Cancel</span>
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}

          {loading && (
            <div className="text-xs text-[var(--sv-text-secondary)]">
              SVI is inspecting your Sky Vault workspace...
            </div>
          )}
        </div>

        {errorText && (
          <div
            role="alert"
            className="mx-5 mb-3 rounded-lg border border-[var(--sv-error-fill)]/30 bg-[var(--sv-error-bg)] px-3 py-2.5 text-xs text-[var(--sv-error)] flex flex-wrap items-center justify-between gap-2"
          >
            <span>{errorText}</span>
            {failedPrompt && (
              <button
                type="button"
                onClick={() => void sendPrompt(failedPrompt, true)}
                disabled={loading}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[var(--sv-error)]/40 bg-[var(--sv-input-bg)] text-[var(--sv-text)] font-semibold hover:bg-[var(--sv-surface-muted)] whitespace-nowrap"
              >
                <RotateCcw className="w-3 h-3" aria-hidden="true" />
                <span>Retry</span>
              </button>
            )}
          </div>
        )}

        {/* Composer */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void sendPrompt(input);
          }}
          className="p-4 border-t border-[var(--sv-border)] flex gap-2"
        >
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask SVI about providers, limits, native storage, duplicates, or connection diagnostics..."
            aria-label="Message Sky Vault Intelligence"
            className="flex-1 px-3.5 py-2.5 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-input-bg)] text-sm text-[var(--sv-text)]"
          />
          <button
            type="submit"
            disabled={loading || !input.trim()}
            className="sv-primary-btn inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg text-xs font-semibold disabled:opacity-50"
          >
            <Send className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Send</span>
          </button>
        </form>
      </div>

      {/* Right Rail: Prompts & Safeguards */}
      <aside className="lg:col-span-4 space-y-4">
        <div className="sv-card rounded-xl p-5 space-y-3">
          <h3 className="text-sm font-semibold font-display text-[var(--sv-heading)]">
            Suggested Queries
          </h3>
          <div className="space-y-2">
            {SUGGESTED_PROMPTS.map((prompt) => (
              <button
                key={prompt}
                type="button"
                onClick={() => void sendPrompt(prompt)}
                className="w-full text-left p-3 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-input-bg)] hover:bg-[var(--sv-surface-muted)] text-xs text-[var(--sv-text)] transition-colors"
              >
                {prompt}
              </button>
            ))}
          </div>
        </div>

        <div className="sv-card rounded-xl p-5 space-y-2 text-xs text-[var(--sv-text-secondary)]">
          <h3 className="text-sm font-semibold font-display text-[var(--sv-heading)]">
            SVI Security Boundaries
          </h3>
          <p>• Gemini runs exclusively server-side; storage access keys, passwords, and SSH keys never reach SVI or the browser.</p>
          <p>• Pooled External Storage and Native Sky Vault Storage are strictly separated in every tool response.</p>
          <p>• Connecting, disconnecting, upgrading, renaming, moving, and trashing always require confirmation.</p>
          <p>• Single-copy files cannot be deleted by SVI without backup safeguards.</p>
        </div>
      </aside>
    </div>
  );
}
