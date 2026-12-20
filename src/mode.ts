const search = new URLSearchParams(location.search);
let rememberedDemo = false;
try {
  rememberedDemo = sessionStorage.getItem('app-mode') === 'demo';
} catch { /* The URL still selects demo mode when storage is blocked. */ }

export const isDemo = search.get('mode') === 'demo' || rememberedDemo;
if (window.parent !== window) document.documentElement.classList.add('is-embedded');
if (isDemo) {
  try {
    sessionStorage.setItem('app-mode', 'demo');
  } catch { /* The app can still run in a restricted iframe. */ }
}

const storageKey = (key: string) => isDemo ? `demo:${key}` : key;
const memory = new Map<string, string | null>();
export const storage = {
  getItem(key: string) {
    const name = storageKey(key);
    if (memory.has(name)) return memory.get(name) ?? null;
    try {
      return localStorage.getItem(name);
    } catch {
      return null;
    }
  },
  setItem(key: string, value: string) {
    const name = storageKey(key);
    try {
      localStorage.setItem(name, value);
      memory.delete(name);
    } catch {
      memory.set(name, value);
      if (!isDemo) window.dispatchEvent(new Event('novert-storage-unavailable'));
    }
  },
  removeItem(key: string) {
    const name = storageKey(key);
    try {
      localStorage.removeItem(name);
      memory.delete(name);
    } catch {
      memory.set(name, null);
    }
  },
};

export const realAppUrl = new URL('./', import.meta.env?.VITE_APP_URL || location.href);
export const demoMessage = 'デモではログインしません。アプリを開くと使えます。';
