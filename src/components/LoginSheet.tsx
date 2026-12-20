import { useEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { signInWith, type LoginProvider } from '../cloud';

const providers: [LoginProvider, string][] = [['google', 'Google でログイン'], ['github', 'GitHub でログイン']];

export function LoginSheet({ client, onClose }: { client: SupabaseClient; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState<LoginProvider | ''>('');
  const [error, setError] = useState('');

  useEffect(() => {
    const sheet = dialog.current;
    sheet?.showModal();
    return () => sheet?.close();
  }, []);

  useEffect(() => {
    // Going back from the sign-in page can bring this page back as it was left. The sheet should not be waiting there.
    const returned = (event: PageTransitionEvent) => { if (event.persisted) onClose(); };
    window.addEventListener('pageshow', returned);
    return () => window.removeEventListener('pageshow', returned);
  }, [onClose]);

  async function start(provider: LoginProvider) {
    if (busy) return;
    setBusy(provider);
    setError('');
    try {
      await signInWith(provider, client);
    } catch {
      setError('ログインを始められませんでした。少し時間をおいてもう一度お試しください。');
      setBusy('');
    }
  }

  return <dialog ref={dialog} className="consent-dialog login-sheet" aria-labelledby="login-title"
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <h2 id="login-title">ログインして同期</h2>
    <p>本棚と読みかけの位置を、ほかの端末と合わせられます。</p>
    <div className="login-providers">
      {providers.map(([provider, label]) => <button key={provider} type="button" className="login-provider"
        disabled={Boolean(busy)} onClick={() => void start(provider)}>
        {busy === provider ? '移動しています…' : label}
      </button>)}
    </div>
    {error && <p role="alert">{error}</p>}
    <button type="button" className="outline-button login-cancel" disabled={Boolean(busy)} onClick={onClose}>キャンセル</button>
  </dialog>;
}
