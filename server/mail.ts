const RESEND_TIMEOUT_MS = 10_000;

export function isEmailDeliveryConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY?.trim());
}

export async function sendPasswordResetEmail(params: {
  to: string;
  code: string;
  scope: 'user' | 'admin';
}): Promise<{ sent: boolean; configured: boolean }> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) {
    return { sent: false, configured: false };
  }

  const from = process.env.EMAIL_FROM?.trim() || 'Sky Vault Security <onboarding@resend.dev>';
  const subject =
    params.scope === 'admin'
      ? 'Sky Vault Administrator Password Reset Code'
      : 'Sky Vault Password Reset Code';

  const heading =
    params.scope === 'admin'
      ? 'Sky Vault Administrator Recovery'
      : 'Sky Vault Account Recovery';

  const html = `
    <div style="font-family:Inter,Arial,sans-serif;max-width:520px;margin:0 auto;padding:24px;background:#f8faf7;color:#0f261f;border-radius:12px;border:1px solid #d1e0d7;">
      <h2 style="margin:0 0 12px;color:#064e3b;">${heading}</h2>
      <p style="margin:0 0 16px;font-size:14px;line-height:1.5;">
        A password reset was requested for your Sky Vault ${params.scope === 'admin' ? 'Administrator Console' : 'account'}.
        Use the single-use verification code below within 15 minutes:
      </p>
      <div style="font-family:monospace;font-size:22px;font-weight:700;letter-spacing:3px;padding:14px 18px;background:#ffffff;border:1px solid #cbd5e1;border-radius:8px;text-align:center;color:#065f46;">
        ${params.code}
      </div>
      <p style="margin:16px 0 0;font-size:12px;color:#526b62;">
        If you did not request this reset, you can safely ignore this message.
      </p>
    </div>
  `;

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        to: [params.to],
        subject,
        html,
        text: `${heading}\n\nYour single-use verification code (valid for 15 minutes): ${params.code}\n\nIf you did not request this reset, ignore this email.`,
      }),
      signal: AbortSignal.timeout(RESEND_TIMEOUT_MS),
    });
    if (!res.ok) {
      console.warn(`[Mail] Resend returned HTTP ${res.status} for ${params.scope} password reset.`);
      return { sent: false, configured: true };
    }
    return { sent: true, configured: true };
  } catch (err) {
    console.warn(
      `[Mail] Failed to send ${params.scope} reset email:`,
      err instanceof Error ? err.message : 'network error',
    );
    return { sent: false, configured: true };
  }
}
