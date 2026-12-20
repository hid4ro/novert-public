import { isDemo } from './mode';

interface InstallEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let installPrompt: InstallEvent | undefined;
if (!isDemo) {
  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    installPrompt = event as InstallEvent;
  });
  window.addEventListener('appinstalled', () => { installPrompt = undefined; });
  const manifest = document.createElement('link');
  manifest.rel = 'manifest';
  manifest.href = './manifest.webmanifest';
  document.head.append(manifest);
  if (import.meta.env.PROD && 'serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      void navigator.serviceWorker.register('./sw.js').catch(error => console.warn('Service worker registration failed', error));
    });
  }
}

export async function addToHomeScreen() {
  if (matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone) {
    return 'ホーム画面から開いています。';
  }
  const menuHelp = 'ブラウザのメニューから「アプリをインストール」または「ホーム画面に追加」を選んでください。';
  if (!installPrompt) {
    const { userAgent, platform, maxTouchPoints } = navigator;
    const ios = /iPhone|iPad|iPod/.test(userAgent) || (platform === 'MacIntel' && maxTouchPoints > 1);
    const safari = /Version\/[\d.]+.*Safari\//.test(userAgent) && !/CriOS|FxiOS|EdgiOS|OPiOS/.test(userAgent);
    return ios && safari ? 'Safari の「共有」→「ホーム画面に追加」を選んでください。' : menuHelp;
  }
  const prompt = installPrompt;
  installPrompt = undefined;
  try {
    await prompt.prompt();
    return (await prompt.userChoice).outcome === 'accepted' ? 'ホーム画面に追加しました。' : '';
  } catch {
    return menuHelp;
  }
}
