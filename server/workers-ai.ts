type Reason = 'no-key' | 'quota' | 'busy' | 'refused' | 'failed';
type Message = { role: 'system' | 'user'; content: string };

export class WorkersAiError extends Error {
  constructor(readonly reason: Reason) {
    super(reason);
  }
}

export function hasWorkersAiCredentials() {
  return Boolean(process.env.CLOUDFLARE_ACCOUNT_ID && process.env.CLOUDFLARE_AI_TOKEN);
}

export async function runWorkersAi(
  messages: Message[],
  { maxTokens, signal }: { maxTokens: number; signal?: AbortSignal },
  fetchImpl = fetch,
): Promise<string> {
  const { CLOUDFLARE_ACCOUNT_ID: accountId, CLOUDFLARE_AI_TOKEN: token } = process.env;
  if (!accountId || !token) throw new WorkersAiError('no-key');
  if (!/^[0-9a-f]{32}$/.test(accountId)) throw new WorkersAiError('failed');

  const timeout = AbortSignal.timeout(40_000);
  try {
    const response = await fetchImpl(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/@cf/google/gemma-4-26b-a4b-it`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages,
          max_tokens: maxTokens,
          chat_template_kwargs: { enable_thinking: false },
          options: { rejectIfBusy: true },
        }),
        redirect: 'error',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      },
    );
    const payload = await response.json().catch(() => null);
    if (timeout.aborted) throw new WorkersAiError('busy');
    const errors = Array.isArray(payload?.errors) ? payload.errors : [];
    if (errors.some(error => error?.code === 3036)) throw new WorkersAiError('quota');
    if (errors.some(error => error?.code === 3040)) throw new WorkersAiError('busy');
    if (errors.some(error => error?.code === 5035)) throw new WorkersAiError('refused');
    if (response.status === 429) throw new WorkersAiError('busy');
    if (response.status >= 400 && response.status < 500) throw new WorkersAiError('refused');

    const result = payload?.result;
    const content = result?.choices?.[0]?.message?.content;
    let output = result?.response;
    if (typeof content === 'string') {
      output = content;
    } else if (Array.isArray(content)) {
      output = content.flatMap(part =>
        part?.type === 'text' && typeof part.text === 'string' ? [part.text] : [],
      ).join('');
    }
    if (!response.ok || payload?.success !== true || typeof output !== 'string' ||
        !output.trim() || output.includes(token) || output.includes(accountId)) {
      throw new WorkersAiError('failed');
    }
    return output;
  } catch (error) {
    if (error instanceof WorkersAiError) throw error;
    throw new WorkersAiError(timeout.aborted ? 'busy' : 'failed');
  }
}
