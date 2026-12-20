import { useState, useEffect, useRef } from 'react';
import { Link as LinkIcon, FileText, Loader2, Sparkles, Bookmark, Trash2, X, Edit2, ExternalLink, ClipboardPaste } from 'lucide-react';
import Markdown from 'react-markdown';
import rehypeRaw from 'rehype-raw';
import remarkGfm from 'remark-gfm';
import { motion, AnimatePresence, MotionConfig } from 'framer-motion';
import { SavedNovel, UrlBookmark } from './types';
import {
  clearAccountContent, readGuestShelf, removeTransferredGuestItems, readPendingWrites, savePendingWrites, useNovelStore,
} from './hooks/useNovelStore';
import { useReaderControls } from './hooks/useReaderControls';
import { useBackNavigation } from './hooks/useBackNavigation';
import { useFormat, extractUrl, consentText } from './hooks/useFormat';
import { Bookshelf } from './components/Bookshelf';
import { ReaderView, safeNovelHtml, novelUrl, processNovelText } from './components/ReaderView';
import JSZip from 'jszip';
import { saveAs } from 'file-saver';
import type { User } from '@supabase/supabase-js';
import {
  supabase, displayName, watchCloudNovels, saveCloudNovel, watchCloudUrlBookmarks, saveCloudUrlBookmark,
  sendCloudWrite, type CloudWrite,
} from './cloud';
import { LoginSheet } from './components/LoginSheet';
import { isDemo, storage, realAppUrl, demoMessage } from './mode';
import { demoSample, demoShelf } from './demoBooks';
import { runDemoConversion } from './demoConversion';
import { Tutorial } from './components/Tutorial';
import { addToHomeScreen } from './pwa';

const legacyConsentKey = 'ai-consent';
const workersConsent = 'workers-v2-allow';
const workersDenial = 'workers-v2-deny';
// A guest may be someone else on the same browser next time, so a guest's
// answer lasts only for this browser session. Signed-in answers are kept.
const sessionConsent = {
  getItem(key: string) { try { return sessionStorage.getItem(key); } catch { return null; } },
  setItem(key: string, value: string) { try { sessionStorage.setItem(key, value); } catch { /* Ask again next time. */ } },
  removeItem(key: string) { try { sessionStorage.removeItem(key); } catch { /* Nothing kept. */ } },
};

export default function App() {
  const [session, setSession] = useState<{ user: User | null | undefined; controller: AbortController }>(() => ({
    user: supabase ? undefined : null,
    controller: new AbortController(),
  }));
  const accountController = useRef(session.controller);
  const owner = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (!isDemo) {
      storage.removeItem(legacyConsentKey);
      storage.removeItem(legacyConsentKey + ':guest');
    }
  }, []);

  useEffect(() => {
    if (!supabase) return;
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      const next = session?.user ?? null;
      if (owner.current !== next?.id) {
        accountController.current.abort();
        accountController.current = new AbortController();
      }
      if (owner.current && owner.current !== next?.id) clearAccountContent(owner.current);
      owner.current = next?.id;
      setSession({ user: next, controller: accountController.current });
    });
    return () => subscription.unsubscribe();
  }, []);

  const { user, controller } = session;
  if (user === undefined) return null;
  return <SessionApp key={user ? `account:${user.id}` : 'guest'} user={user} owner={owner} accountSignal={controller.signal} />;
}

function mergeShelf<T extends { id: string; createdAt: number }>(previous: T[], changes: Map<string, T | null>) {
  const existing = previous.flatMap(item => {
    const next = changes.get(item.id);
    return next === null ? [] : [next ?? item];
  });
  const previousIds = new Set(previous.map(item => item.id));
  const additions = [...changes.values()].filter(item => item !== null && !previousIds.has(item.id));
  return [...additions.sort((a, b) => b.createdAt - a.createdAt), ...existing];
}

function SessionApp({ user, owner, accountSignal }: {
  user: User | null; owner: React.RefObject<string | undefined>; accountSignal: AbortSignal;
}) {
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const [showLogin, setShowLogin] = useState(false);
  const userId = user?.id;
  const [guestShelf, setGuestShelf] = useState(() => userId ? readGuestShelf() : null);
  const [transferring, setTransferring] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const logoutInProgress = useRef(false);
  const writes = useRef<CloudWrite[] | null>(null);
  const pendingWrites = writes.current ??= userId ? readPendingWrites(userId) : [];
  const sending = useRef<Promise<void> | null>(null);
  const readingPosition = useRef<{ id: string; progress: number; timer: number } | null>(null);
  const [page, setPage] = useState<'shelf' | 'convert'>('shelf');
  const [settings, setSettings] = useState(false);
  const [online, setOnline] = useState(navigator.onLine);
  const sharedEntry = useRef(false);
  const [tutorial, setTutorial] = useState(!isDemo && !storage.getItem('tutorial-seen'));
  const consentKey = legacyConsentKey + (userId === undefined ? ':guest' : ':user:' + userId);
  const consentStore = userId === undefined ? sessionConsent : storage;
  const [consent, setConsent] = useState(() => {
    const saved = isDemo ? null : consentStore.getItem(consentKey);
    return saved === workersConsent || saved === workersDenial ? saved : null;
  });
  const consentDialog = useRef<HTMLDialogElement>(null);
  const consentChoice = useRef<((allowed: boolean) => void) | null>(null);
  const [consentOpen, setConsentOpen] = useState(false);
  const [demoConverted, setDemoConverted] = useState(storage.getItem('sample-converted') === 'yes');
  const [demoBusy, setDemoBusy] = useState(false);
  const demoRun = useRef(0);
  const [urlPreview, setUrlPreview] = useState<{ url: string; content: string } | null>(null);

  const [readerNovelId, setReaderNovelId] = useState<string | null>(null);
  const [typeOpen, setTypeOpen] = useState(false);
  const store = useNovelStore(userId, owner);
  const {
    inputMode, setInputMode,
    inputText, setInputText,
    urlInput, setUrlInput,
    formattedText, setFormattedText,
    outputUrl, setOutputUrl,
    currentTitle, setCurrentTitle,
    theme, setTheme,
    fontSize, setFontSize,
    fontFamily, setFontFamily,
    isLoading, setIsLoading,
    loadingMessage, setLoadingMessage,
    isFullscreen, setIsFullscreen,
    saveMessage, setSaveMessage,
    showResetConfirm, setShowResetConfirm,
    toastMessage, setToastMessage,
    savedNovels, setSavedNovels,
    currentNovelId, setCurrentNovelId,
    urlBookmarks, setUrlBookmarks,
    editingBookmarkId, setEditingBookmarkId,
    editingBookmarkTitle, setEditingBookmarkTitle,
    showToolbar, setShowToolbar,
    bookmarkProgress, setBookmarkProgress,
    scrollProgress,
    activeFootnote, setActiveFootnote,
    handleDragStart, handleDragOver, handleDrop
  } = store;
  const readerNovel = savedNovels.find(novel => novel.id === readerNovelId);
  const outputNovel = savedNovels.find(novel => novel.id === currentNovelId);
  const activeNovel = readerNovelId ? readerNovel : outputNovel;
  const readerContent = readerNovel?.content ?? formattedText;
  const explicitBookmark = activeNovel ? activeNovel.explicitBookmarkProgress ?? null : bookmarkProgress;
  const latestUrlBookmarks = useRef(urlBookmarks);
  latestUrlBookmarks.current = urlBookmarks;

  const {
    handleScroll,
    handleReaderKey,
    handleSeek,
    handleContentClick,
    handleFootnoteClick,
    restoreScrollPosition,
    pace,
  } = useReaderControls(scrollContainerRef, { ...store, currentNovelId: activeNovel?.id ?? null, formattedText: readerContent }, syncReadingPosition);
  const updateConsent = (allowed: boolean) => {
    if (accountSignal.aborted) return;
    const value = allowed ? workersConsent : workersDenial;
    consentStore.setItem(consentKey, value);
    setConsent(value);
    consentChoice.current?.(allowed);
    consentChoice.current = null;
    consentDialog.current?.close();
    setConsentOpen(false);
  };
  const { handleFormat, convert, cancelFormat } = useFormat(store, accountSignal, signal => {
    if (consent) return Promise.resolve(consent === workersConsent);
    return new Promise(resolve => {
      const cancel = () => {
        consentChoice.current = null;
        consentDialog.current?.close();
        setConsentOpen(false);
        resolve(false);
      };
      signal.addEventListener('abort', cancel, { once: true });
      consentChoice.current = allowed => {
        signal.removeEventListener('abort', cancel);
        resolve(allowed);
      };
      consentDialog.current?.showModal();
      setConsentOpen(true);
    });
  });

  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    const storageUnavailable = () => setToastMessage('端末に保存できませんでした。ブラウザの保存設定と空き容量を確認してください。');
    window.addEventListener('novert-storage-unavailable', storageUnavailable);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('novert-storage-unavailable', storageUnavailable);
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, [setToastMessage]);

  useEffect(() => {
    if (!userId || !supabase) return;
    const stopNovels = watchCloudNovels(userId, supabase, changes => {
      if (owner.current === userId) setSavedNovels(previous => mergeShelf(previous, changes));
    }, () => setToastMessage('本棚を同期できませんでした。'));
    const stopBookmarks = watchCloudUrlBookmarks(userId, supabase, changes => {
      if (owner.current === userId) setUrlBookmarks(previous => mergeShelf(previous, changes));
    }, () => setToastMessage('ブックマークを同期できませんでした。'));
    return () => {
      stopNovels();
      stopBookmarks();
      if (readingPosition.current) window.clearTimeout(readingPosition.current.timer);
    };
  }, [userId, owner, setSavedNovels, setUrlBookmarks, setToastMessage]);

  function flushWrites() {
    const client = supabase;
    if (!client || !userId || !pendingWrites.length) return Promise.resolve();
    sending.current ??= (async () => {
      while (pendingWrites.length && owner.current === userId) {
        await sendCloudWrite(userId, pendingWrites[0], client);
        if (owner.current !== userId) return;
        pendingWrites.shift();
        savePendingWrites(userId, pendingWrites);
      }
    })().finally(() => { sending.current = null; });
    return sending.current;
  }

  function sendWrites() {
    void flushWrites().catch(() => setToastMessage('変更を同期できませんでした。'));
  }

  useEffect(() => {
    if (online) sendWrites();
  }, [online]);

  useEffect(() => {
    if (!userId) return;
    window.addEventListener('pagehide', queueReadingPosition);
    return () => window.removeEventListener('pagehide', queueReadingPosition);
  }, [userId]);

  function queueWrite(write: CloudWrite) {
    if (!userId || owner.current !== userId || logoutInProgress.current) return;
    queueReadingPosition();
    pendingWrites.push(write);
    savePendingWrites(userId, pendingWrites);
    sendWrites();
  }

  function queueReadingPosition() {
    const position = readingPosition.current;
    if (!position || !userId || owner.current !== userId) return;
    window.clearTimeout(position.timer);
    readingPosition.current = null;
    pendingWrites.push({ kind: 'readingPosition', id: position.id, progress: position.progress });
    savePendingWrites(userId, pendingWrites);
  }

  function syncReadingPosition(id: string, progress: number) {
    if (!userId || !supabase || owner.current !== userId || logoutInProgress.current) return;
    const previous = readingPosition.current;
    if (previous?.id === id) window.clearTimeout(previous.timer);
    else if (previous) {
      queueReadingPosition();
      sendWrites();
    }
    const timer = window.setTimeout(() => {
      queueReadingPosition();
      sendWrites();
    }, 1000);
    readingPosition.current = { id, progress, timer };
  }

  const syncNovel = (novel: SavedNovel) => queueWrite({ kind: 'saveNovel', novel });
  const removeSyncedNovel = (id: string) => queueWrite({ kind: 'deleteNovel', id });
  const syncUrlBookmark = (bookmark: UrlBookmark) => queueWrite({ kind: 'saveUrlBookmark', bookmark });
  const removeSyncedUrlBookmark = (id: string) => queueWrite({ kind: 'deleteUrlBookmark', id });

  const transferGuestShelf = async () => {
    const client = supabase;
    if (!guestShelf || !userId || !client || transferring || owner.current !== userId) return;
    const transferred = readGuestShelf();
    setTransferring(true);
    // Keep the same destination IDs when an import must be retried.
    const novels = transferred.novels.map(novel => ({ ...novel, id: `guest:${novel.id}` }));
    const bookmarks = transferred.bookmarks.map(bookmark => ({ ...bookmark, id: `guest:${bookmark.id}` }));
    try {
      queueReadingPosition();
      await flushWrites();
      for (const novel of novels) {
        if (owner.current !== userId) return;
        await saveCloudNovel(userId, novel, client);
      }
      for (const bookmark of bookmarks) {
        if (owner.current !== userId) return;
        await saveCloudUrlBookmark(userId, bookmark, client);
      }
      if (owner.current !== userId) return;
      setSavedNovels(previous => mergeShelf(previous, new Map(novels.map(novel => [novel.id, novel]))));
      setUrlBookmarks(previous => mergeShelf(previous, new Map(bookmarks.map(bookmark => [bookmark.id, bookmark]))));
      setGuestShelf(removeTransferredGuestItems(transferred));
    } catch {
      setToastMessage('この端末のデータを取り込めませんでした。');
    } finally {
      setTransferring(false);
    }
  };

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const text = params.get('text');
    const url = params.get('url') || text?.match(/https?:\/\/[^\s]+/)?.[0];
    if (url) {
      setUrlInput(url);
      setInputMode('url');
      setPage('convert');
    } else if (text) {
      setInputText(text);
      setInputMode('text');
      setPage('convert');
    }
    if (url || text) {
      sharedEntry.current = true;
      for (const key of ['url', 'text', 'title']) params.delete(key);
      history.replaceState(history.state, '', location.pathname + (params.size ? '?' + params : ''));
    }
  }, []);

  useEffect(() => {
    if (isFullscreen) return;
    setActiveFootnote(null);
  }, [isFullscreen, setActiveFootnote]);

  useEffect(() => {
    if (!toastMessage) return;
    const timer = window.setTimeout(() => setToastMessage(null), 4000);
    return () => clearTimeout(timer);
  }, [toastMessage, setToastMessage]);

  const readOutput = () => {
    setReaderNovelId(null);
    restoreScrollPosition(outputNovel?.bookmarkProgress ?? store.outputReadingProgress);
    setIsFullscreen(true);
    setShowToolbar(true);
    setTypeOpen(false);
  };

  const leaveReader = () => {
    if (!readerNovelId) store.setOutputReadingProgress(scrollProgress);
    setIsFullscreen(false);
  };

  const [previewing, setPreviewing] = useState(false);
  const previewUrl = async () => {
    if (previewing) return;
    setPreviewing(true);
    try {
      const result = await extractUrl(urlInput);
      setUrlPreview({ url: urlInput, content: result.content });
    } catch (error) {
      setToastMessage((error as Error).message);
    } finally {
      setPreviewing(false);
    }
  };

  const handleReset = async (clearAll: boolean = false) => {
    setInputText('');
    setUrlInput('');
    cancelFormat();
    setFormattedText('');
    setOutputUrl('');
    setCurrentTitle('無題');
    setCurrentNovelId(null);
    setBookmarkProgress(null);
    setUrlPreview(null);
    if (clearAll) {
      savedNovels.forEach(novel => removeSyncedNovel(novel.id));
      setSavedNovels([]);
      urlBookmarks.forEach(bookmark => removeSyncedUrlBookmark(bookmark.id));
      setUrlBookmarks([]);
    }
    setShowResetConfirm(false);
    
    // トースト表示
    setToastMessage(clearAll ? 'すべてのデータをリセットしました' : '現在の編集内容をリセットしました');
    store.setOutputReadingProgress(0);
  };

  const handleSaveNovel = (fromReader = false) => {
    if (fromReader && readerNovel) {
      syncNovel(readerNovel);
      setSaveMessage('保存しました');
      setTimeout(() => setSaveMessage(''), 2000);
      return;
    }
    if (!formattedText.trim()) return;
    const existing = savedNovels.find(novel => novel.id === currentNovelId);
    const novel: SavedNovel = {
      id: existing?.id ?? crypto.randomUUID(),
      title: currentTitle || '無題',
      content: formattedText,
      url: existing?.url ?? outputUrl,
      createdAt: existing?.createdAt ?? Date.now(),
      bookmarkProgress: fromReader ? scrollProgress : existing?.bookmarkProgress ?? store.outputReadingProgress,
      explicitBookmarkProgress: existing ? existing.explicitBookmarkProgress : bookmarkProgress,
    };
    setSavedNovels(previous => existing
      ? previous.map(book => book.id === novel.id ? novel : book)
      : [novel, ...previous]);
    syncNovel(novel);
    setCurrentNovelId(novel.id);
    setSaveMessage('保存しました');
    setTimeout(() => setSaveMessage(''), 2000);
  };

  const exportNovels = async () => {
    setIsLoading(true);
    setLoadingMessage('ZIPファイルを作成中...');
    try {
      const zip = new JSZip();
      const imagesFolder = zip.folder("images");
      let imageCounter = 0;

      const titleCounts = new Map<string, number>();
      const novelsToExport = await Promise.all(savedNovels.map(async (novel) => {
        let content = novel.content;
        const imgRegex = /!\[([^\]]*)\]\(([^)]+)\)/g;
        const matches = [...content.matchAll(imgRegex)];
        
        for (const match of matches) {
          const alt = match[1];
          const url = match[2];
          
          let blob: Blob | null = null;
          let extension = 'png';
          if (url.startsWith('data:image/') || url.startsWith('./') || webUrl(url)) {
            try {
              const response = await fetch(url, { signal: AbortSignal.timeout(5000), referrerPolicy: 'no-referrer' });
              const image = await response.blob();
              const extensions: Record<string, string> = {
                'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/png': 'png',
              };
              if (response.ok && extensions[image.type]) {
                blob = image;
                extension = extensions[image.type];
              }
            } catch { /* Keep the image link when the file is unavailable. */ }
          }

          if (blob && imagesFolder) {
            const filename = `img_${imageCounter++}.${extension}`;
            imagesFolder.file(filename, blob);
            content = content.replace(match[0], `![${alt}](images/${filename})`);
          }
        }
        
        // Add markdown file to ZIP
        const safeTitle = novel.title.replace(/[\\/:*?"<>|]/g, '_');
        const titleCount = (titleCounts.get(safeTitle) ?? 0) + 1;
        titleCounts.set(safeTitle, titleCount);
        zip.file(titleCount > 1 ? `${safeTitle}_${titleCount}.md` : `${safeTitle}.md`, content);

        return { ...novel, content };
      }));

      // Add novels.json for importing back
      zip.file("novels.json", JSON.stringify(novelsToExport, null, 2));

      const zipBlob = await zip.generateAsync({ type: "blob" });
      saveAs(zipBlob, "novert-export.zip");
      setToastMessage('本棚をエクスポートしました。');

    } catch (e) {
      console.error(e);
      setToastMessage('エクスポートに失敗しました。');
    } finally {
      setIsLoading(false);
    }
  };

  const importNovels = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    setIsLoading(true);
    setLoadingMessage('インポート中...');

    try {
      let imported: any[] = [];

      if (file.name.endsWith('.zip')) {
        const zip = new JSZip();
        const loadedZip = await zip.loadAsync(file);
        
        const jsonFile = loadedZip.file("novels.json");
        if (!jsonFile) {
          throw new Error("ZIPファイル内に novels.json が見つかりません。");
        }
        
        const jsonContent = await jsonFile.async("string");
        imported = JSON.parse(jsonContent);

        // Restore images from ZIP
        if (!Array.isArray(imported)) throw new Error('小説データの形式を確認してください。');
        for (const novel of imported) {
          if (typeof novel?.content !== 'string') continue;
          
          const imgRegex = /!\[([^\]]*)\]\((images\/[^)]+)\)/g;
          const matches = [...novel.content.matchAll(imgRegex)];
          
          for (const match of matches) {
            const alt = match[1];
            const imagePath = match[2];
            
            const imageFile = loadedZip.file(imagePath);
            if (imageFile) {
              const base64 = await imageFile.async("base64");
              // Determine mime type from extension
              let mimeType = "image/png";
              if (imagePath.endsWith('.jpg') || imagePath.endsWith('.jpeg')) mimeType = "image/jpeg";
              else if (imagePath.endsWith('.gif')) mimeType = "image/gif";
              else if (imagePath.endsWith('.webp')) mimeType = "image/webp";
              
              const dataUrl = `data:${mimeType};base64,${base64}`;
              novel.content = novel.content.replace(match[0], `![${alt}](${dataUrl})`);
            }
          }
        }
      } else {
        // Fallback for old JSON imports
        const text = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = (e) => resolve(e.target?.result as string);
          reader.onerror = reject;
          reader.readAsText(file);
        });
        imported = JSON.parse(text);
      }

      const validNovels: SavedNovel[] = (Array.isArray(imported) ? imported : []).filter(n =>
        n && typeof n.id === 'string' && n.id && !n.id.includes('/') &&
        typeof n.title === 'string' && typeof n.content === 'string' && n.content.trim()
      ).map(n => ({
        id: n.id, title: n.title, content: n.content,
        url: typeof n.url === 'string' ? n.url : '',
        createdAt: Number.isFinite(n.createdAt) ? n.createdAt : Date.now(),
        bookmarkProgress: Number.isFinite(n.bookmarkProgress) ? Math.min(100, Math.max(0, n.bookmarkProgress)) : null,
        explicitBookmarkProgress: Number.isFinite(n.explicitBookmarkProgress) ? Math.min(100, Math.max(0, n.explicitBookmarkProgress)) : null,
      }));
      if (validNovels.length > 0) {
        setSavedNovels(previous => [...new Map([...previous, ...validNovels].map(book => [book.id, book])).values()]);
        validNovels.forEach(syncNovel);
        setToastMessage(`${validNovels.length}件の小説をインポートしました。`);
      } else {
        setToastMessage("有効な小説データが見つかりませんでした。");
      }
    } catch (err) {
      console.error(err);
      setToastMessage("ファイルの読み込みに失敗しました。");
    } finally {
      setIsLoading(false);
      event.target.value = '';
    }
  };



  const reformatNovel = async (novel: SavedNovel) => {
    if (!confirm(`「${novel.title}」を再整形しますか？現在の本文を上書きします。`)) return;
    const output = await convert(novel.content, novel.title);
    if (!output) return;
    const updated = { ...novel, ...output, status: 'completed' as const };
    setSavedNovels(previous => previous.map(book => book.id === updated.id ? updated : book));
    syncNovel(updated);
    loadNovel(updated);
  };

  const loadNovel = (novel: SavedNovel) => {
    setReaderNovelId(novel.id);
    setIsFullscreen(true);
    setShowToolbar(true);
    setTypeOpen(false);
    restoreScrollPosition(novel.bookmarkProgress);
  };

  const deleteNovel = (id: string) => {
    if (!confirm('この小説を本棚から削除しますか？')) return;
    setSavedNovels(previous => previous.filter(book => book.id !== id));
    if (currentNovelId === id) setCurrentNovelId(null);
    removeSyncedNovel(id);
  };

  const renameNovel = (novel: SavedNovel, title: string) => {
    const updated = { ...novel, title: title.trim() || novel.title };
    setSavedNovels(previous => previous.map(book => book.id === novel.id ? updated : book));
    syncNovel(updated);
    if (currentNovelId === novel.id) setCurrentTitle(updated.title);
  };

  const addUrlBookmark = async () => {
    if (!webUrl(urlInput)) return;
    const bookmark: UrlBookmark = {
      id: crypto.randomUUID(),
      title: urlInput,
      url: urlInput,
      createdAt: Date.now(),
    };
    setUrlBookmarks(previous => [bookmark, ...previous]);
    syncUrlBookmark(bookmark);
    setToastMessage('ブックマークに追加しました。');
    try {
      const { title } = await extractUrl(bookmark.url);
      if (owner.current !== userId || logoutInProgress.current) return;
      const current = latestUrlBookmarks.current.find(item => item.id === bookmark.id);
      if (!current || current.title !== bookmark.title) return;
      const updated = { ...current, title };
      setUrlBookmarks(previous => previous.map(item => item.id === updated.id ? updated : item));
      syncUrlBookmark(updated);
    } catch { /* Keep the URL as the title. */ }
  };

  const deleteUrlBookmark = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    setUrlBookmarks(previous => previous.filter(b => b.id !== id));
    removeSyncedUrlBookmark(id);
  };

  const saveEditedBookmarkTitle = (id: string) => {
    if (!editingBookmarkTitle.trim()) return;
    const bookmark = urlBookmarks.find(item => item.id === id);
    if (!bookmark) return;
    const updated = { ...bookmark, title: editingBookmarkTitle };
    setUrlBookmarks(previous => previous.map(item => item.id === id ? updated : item));
    syncUrlBookmark(updated);
    setEditingBookmarkId(null);
  };

  const handleLogin = async () => {
    if (!supabase) return;
    if (!navigator.onLine) {
      setToastMessage('同期はオフラインでは使えません。');
      return;
    }
    if (!userId) {
      setShowLogin(true);
      return;
    }
    if (logoutInProgress.current || transferring || isLoading) return;
    logoutInProgress.current = true;
    setSigningOut(true);
    try {
      queueReadingPosition();
      await flushWrites();
      if (owner.current !== userId) return;
      const { error } = await supabase.auth.signOut({ scope: 'local' });
      if (error) throw error;
    } catch {
      setToastMessage('変更を同期するかログアウトする操作に失敗しました。もう一度お試しください。');
    } finally {
      logoutInProgress.current = false;
      setSigningOut(false);
    }
  };

  const resetDemo = () => {
    if (!confirm('デモを最初の状態に戻しますか？')) return;
    demoRun.current++;
    setDemoBusy(false);
    setDemoConverted(false);
    storage.removeItem('sample-converted');
    void handleReset();
    setSavedNovels(demoShelf());
    setUrlBookmarks([]);
    setInputMode('url');
    setUrlInput('');
    setTheme('light');
    setFontSize(18);
    setFontFamily('shippori');
    setIsFullscreen(false);
    setPage('shelf');
  };

  const convertSample = async () => {
    const run = ++demoRun.current;
    setDemoBusy(true);
    cancelFormat();
    setFormattedText('');
    setCurrentNovelId(null);
    setBookmarkProgress(null);
    store.setOutputReadingProgress(0);
    const content = await runDemoConversion();
    if (run !== demoRun.current) return;
    const book = { ...demoSample, content, url: '', createdAt: 0, bookmarkProgress: null };
    setSavedNovels(previous => previous.some(novel => novel.id === book.id)
      ? previous.map(novel => novel.id === book.id ? { ...novel, content } : novel)
      : [...previous, book]);
    setDemoConverted(true);
    storage.setItem('sample-converted', 'yes');
    setDemoBusy(false);
  };

  const navigate = (next: 'shelf' | 'convert') => {
    setIsFullscreen(false);
    setPage(next);
  };
  // The demo's sample page appears once its URL is in the URL field, as with a real page.
  const sampleUrl = new URL('./kazemachi.html', location.href).href.split(/[?#]/)[0];
  const demoPageShown = isDemo && inputMode === 'url' && urlInput.trim() === sampleUrl;
  const sampleNovel = isDemo && demoConverted ? savedNovels.find(book => book.id === demoSample.id) : undefined;
  const validUrl = webUrl(urlInput);
  const guidePage = (index: number) => navigate(index === 0 || index === 5 ? 'shelf' : 'convert');
  const endTutorial = () => {
    storage.setItem('tutorial-seen', 'yes');
    setTutorial(false);
    navigate(sharedEntry.current ? 'convert' : 'shelf');
    sharedEntry.current = false;
    requestAnimationFrame(() => document.getElementById('guide-menu')?.focus());
  };

  // The open screens, base first. The back button closes the last one.
  const readerScreen = isFullscreen ? (readerNovelId ? `reader:${readerNovelId}` : 'reader') : undefined;
  const screens = ['shelf'];
  if (tutorial) screens.push('guide');
  else {
    if (page === 'convert') screens.push('convert');
    if (settings) screens.push('menu');
    if (readerScreen) {
      screens.push(readerScreen);
      if (typeOpen) screens.push('type');
      if (activeFootnote) screens.push('footnote');
    }
    if (showResetConfirm) screens.push('reset');
    if (consentOpen) screens.push('consent');
    if (showLogin) screens.push('login');
  }
  // The demo sits in a frame on another site, whose back button it must leave alone.
  useBackNavigation(screens, trail => {
    if (tutorial) {
      if (!trail.includes('guide')) endTutorial();
      return;
    }
    // Dialogs only close this way. Going forward does not ask again.
    if (consentOpen && !trail.includes('consent')) updateConsent(false);
    if (!trail.includes('login')) setShowLogin(false);
    if (!trail.includes('reset')) setShowResetConfirm(false);
    if (!trail.includes('footnote')) setActiveFootnote(null);
    setSettings(trail.includes('menu'));
    setPage(trail.includes('convert') ? 'convert' : 'shelf');
    const reader = trail.find(name => name === 'reader' || name.startsWith('reader:'));
    const book = savedNovels.find(novel => reader === `reader:${novel.id}`);
    if (reader !== readerScreen) {
      if (book) loadNovel(book);
      else if (reader === 'reader' && formattedText) readOutput();
      else if (isFullscreen) {
        if (document.fullscreenElement) void document.exitFullscreen();
        leaveReader();
      }
    }
    setTypeOpen(Boolean(reader) && trail.includes('type'));
  }, !isDemo);

  return (
    <MotionConfig reducedMotion="user">
    <div className={`studio ${isDemo ? 'demo-mode' : ''}`} inert={signingOut}>
      {isDemo && <aside className="demo-strip" aria-label="デモの案内">
        <span>サンプルのデータで動くデモです</span>
        <div className="demo-actions">
          <button id="demo-reset" onClick={resetDemo}>最初の状態に戻す</button>
          <a href={import.meta.env.VITE_PROJECT_URL || 'https://hiromu-works.vercel.app/P10.html'} target="_top">作品の説明へ</a>
        </div>
      </aside>}
      <main className="shell">
        <header className="top">
          <h1>Novert</h1>
          <div className="segments" role="group" aria-label="画面の切り替え">
            <button aria-pressed={page === 'shelf'} onClick={() => navigate('shelf')}>本棚</button>
            <button id="guide-convert" aria-pressed={page === 'convert'} onClick={() => navigate('convert')}>変換</button>
          </div>
          <button id="guide-menu" aria-expanded={settings} onClick={() => setSettings(!settings)}>メニュー</button>
        </header>
        {settings && <section className="settings" aria-label="メニュー">
          {isDemo && <p>デモ用アカウント</p>}
          {user && <p>{displayName(user)}</p>}
          <div className="settings-actions">
            <button disabled={!supabase || signingOut || transferring || (!!userId && isLoading)} onClick={handleLogin}>
              {!supabase ? 'ログインは準備中' : user ? 'ログアウト' : 'ログインして同期'}
            </button>
            {isDemo && <a href={realAppUrl.href} target="_blank" rel="noreferrer">アプリを開く</a>}
            {!isDemo && !online && <span role="status">同期はオフラインでは使えません。</span>}
            <button onClick={() => { setSettings(false); setTutorial(true); navigate('shelf'); }}>使い方</button>
            {isDemo && <a href={realAppUrl.href} target="_blank" rel="noreferrer">ホーム画面に追加（アプリで設定）</a>}
            {!isDemo && <button onClick={async () => {
              const message = await addToHomeScreen();
              if (message) setToastMessage(message);
            }}>ホーム画面に追加</button>}
            <button onClick={() => setShowResetConfirm(true)}>リセット</button>
          </div>
          <div className="segments" role="group" aria-label="アプリのテーマ">
            <button aria-pressed={theme === 'light'} onClick={() => setTheme('light')}>ライト</button>
            <button aria-pressed={theme === 'dark'} onClick={() => setTheme('dark')}>ダーク</button>
            <button aria-pressed={theme === 'system'} onClick={() => setTheme('system')}>端末に合わせる</button>
          </div>
          {isDemo ? <div>
            <button onClick={() => setToastMessage(demoMessage)}>同期</button>
            <button onClick={() => setToastMessage('AI 設定はアプリを開くと使えます。')}>AI 設定</button>
          </div> : <label className="ai-setting">
            AI 設定
            <select disabled={accountSignal.aborted} value={consent ?? ''} onChange={event => {
              if (accountSignal.aborted) return;
              if (event.target.value === workersDenial) updateConsent(false);
              else if (event.target.value === '') {
                consentStore.removeItem(consentKey);
                setConsent(null);
              }
              else {
                consentDialog.current?.showModal();
                setConsentOpen(true);
              }
            }}>
              <option value="">変換のたびにたずねる</option>
              <option value={workersConsent}>AI 整形を使う</option>
              <option value={workersDenial}>端末で整形する</option>
            </select>
          </label>}
          <p className="app-version">版 {__APP_COMMIT__}</p>
        </section>}
        {guestShelf && (guestShelf.novels.length > 0 || guestShelf.bookmarks.length > 0) &&
          <aside className="settings" aria-label="この端末のデータ">
            <p>この端末に保存した{[
              guestShelf.novels.length > 0 && `小説（${guestShelf.novels.length}件）`,
              guestShelf.bookmarks.length > 0 && `ブックマーク（${guestShelf.bookmarks.length}件）`,
            ].filter(Boolean).join('と')}があります</p>
            <div className="settings-actions">
              <button className="primary" disabled={!online || transferring} onClick={transferGuestShelf}>このアカウントに入れる</button>
              <button className="outline-button" disabled={transferring} onClick={() => setGuestShelf(null)}>そのままにする</button>
            </div>
          </aside>}
        {page === 'shelf' ? (
          <Bookshelf savedNovels={savedNovels} exportNovels={exportNovels} importNovels={importNovels}
            handleDragStart={handleDragStart} handleDragOver={handleDragOver} handleDrop={handleDrop}
            loadNovel={loadNovel} renameNovel={renameNovel} reformatNovel={reformatNovel}
            deleteNovel={deleteNovel} isLoading={isLoading} onConvert={() => navigate('convert')} />
        ) : (
          <section className="conversion" aria-label="変換">
            <div className="conversion-column">
              <h2 id="guide-source">変換前　{inputMode === 'url' ? 'Web のページ' : '入力'}</h2>
              <div id="guide-input" className="segments" role="group" aria-label="入力方法">
                <button aria-pressed={inputMode === 'text'} onClick={() => setInputMode('text')}>テキスト</button>
                <button aria-pressed={inputMode === 'url'} onClick={() => setInputMode('url')}>URL</button>
              </div>
              {inputMode === 'text' ? (
                <textarea id="guide-draft" className="conversion-frame draft" aria-label="変換する本文"
                  value={inputText} onChange={event => setInputText(event.target.value)}
                  placeholder="ここに文章または HTML を貼り付けてください。" />
              ) : (
                <div className="flex-1 flex flex-col gap-3 overflow-hidden">
                  <div className="flex items-center bg-sheet border border-line px-4 py-3 shrink-0 focus-within:ring-2 focus-within:ring-inset focus-within:ring-line focus-within:border-line transition-colors shadow-paper">
                    <LinkIcon className="w-5 h-5 text-caption mr-3 shrink-0" />
                    <input
                      type="url"
                      value={urlInput}
                      onChange={(e) => setUrlInput(e.target.value)}
                      placeholder="https://…" aria-label="小説の URL"
                      className="flex-1 bg-transparent border-none outline-none text-base min-w-0"
                    />
                    <button
                      disabled={!validUrl}
                      onClick={addUrlBookmark}
                      className="url-icon ml-1 p-2 text-caption hover:text-type transition-colors shrink-0"
                      title="このURLをブックマーク" aria-label="このURLをブックマーク"
                    >
                      <Bookmark className="w-5 h-5" />
                    </button>
                    <button
                      onClick={async () => {
                        try {
                          const text = await navigator.clipboard.readText();
                          if (text) setUrlInput(text);
                        } catch {
                          setToastMessage('貼り付けを許可されませんでした。長押しして貼り付けてください。');
                        }
                      }}
                      className="url-icon ml-1 p-2 text-caption hover:text-type transition-colors shrink-0"
                      title="クリップボードから貼り付け" aria-label="クリップボードから貼り付け"
                    >
                      <ClipboardPaste className="w-5 h-5" />
                    </button>
                    {validUrl && (
                      <a 
                        href={validUrl}
                        target="_blank" 
                        rel="noopener noreferrer"
                        className="url-icon ml-1 p-2 text-caption hover:text-type transition-colors shrink-0"
                        title="ブラウザの別タブで開く（URLをコピーしやすくするため）"
                      >
                        <ExternalLink className="w-5 h-5" />
                      </a>
                    )}
                  </div>
                  
                  {/* URLブックマーク一覧 */}
                  {urlBookmarks.length > 0 && (
                    <div className="shrink-0 flex items-center gap-2 overflow-x-auto pb-2 pt-1 [&::-webkit-scrollbar]:hidden [-ms-overflow-style:none] [scrollbar-width:none]">
                      <div className="flex items-center gap-1 text-xs font-bold text-caption shrink-0 pl-1">
                        <Bookmark className="w-4 h-4" />
                      </div>
                      {urlBookmarks.map(bookmark => (
                        <div 
                          key={bookmark.id}
                          onClick={() => setUrlInput(bookmark.url)}
                          className="url-bookmark group flex items-center gap-1 pl-3 pr-1 py-1.5 bg-sheet border border-line hover:border-line cursor-pointer transition-colors shrink-0 max-w-[240px] shadow-paper"
                          title={bookmark.url}
                        >
                          {editingBookmarkId === bookmark.id ? (
                            <input
                              type="text"
                              value={editingBookmarkTitle}
                              onChange={(e) => setEditingBookmarkTitle(e.target.value)}
                              onBlur={() => saveEditedBookmarkTitle(bookmark.id)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') saveEditedBookmarkTitle(bookmark.id);
                                if (e.key === 'Escape') setEditingBookmarkId(null);
                              }}
                              onClick={(e) => e.stopPropagation()}
                              className="w-full bg-transparent border-none p-0 text-sm outline-none focus:ring-0 min-w-[120px]"
                              autoFocus
                            />
                          ) : (
                            <div className="text-sm font-medium text-type truncate">
                              {bookmark.title}
                            </div>
                          )}
                          <div className="flex items-center opacity-100 md:opacity-0 md:group-focus-within:opacity-100 md:group-hover:opacity-100 transition-opacity shrink-0 ml-1">
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                setEditingBookmarkId(bookmark.id);
                                setEditingBookmarkTitle(bookmark.title);
                              }}
                              className="p-1.5 text-caption hover:text-type active:bg-wash md:hover:bg-wash transition-colors"
                              title="名前を変更"
                            >
                              <Edit2 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              onClick={(e) => deleteUrlBookmark(e, bookmark.id)}
                              className="p-1.5 text-caption hover:text-danger active:bg-wash md:hover:bg-wash transition-colors"
                              title="削除"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {isDemo ? (demoPageShown ? <section aria-label="変換の見本" className="sample-source">
                    <iframe className="conversion-frame" src="./kazemachi.html" title="サンプルの Web 小説" sandbox="" />
                  </section> : <div className="conversion-frame url-preview demo-url-empty">
                    <p>見本の Web のページの URL を貼ると、ここにページが出ます。</p>
                    <button className="outline-button" onClick={() => setUrlInput(sampleUrl)}>見本の URL を入れる</button>
                  </div>) : <div className="conversion-frame url-preview">
                    <button className="outline-button" onClick={previewUrl} disabled={!validUrl || previewing} aria-busy={previewing}>{previewing ? 'ページを読み込んでいます…' : 'ページを下見する'}</button>
                    {urlPreview?.url === urlInput && <pre>{urlPreview.content}</pre>}
                  </div>}
                </div>
              )}
            </div>
            <div className="conversion-column" id="guide-output">
              <h2 id="guide-output-title">変換後　縦書き</h2>
              <div className="conversion-frame result-frame">
                {isDemo && <button className="primary" onClick={convertSample} disabled={demoBusy || isLoading || !demoPageShown}>
                  {demoBusy ? '見出し・ルビ・段落を読み取っています…' : '見本を縦書き小説に変換する'}
                </button>}
                {formattedText && !isLoading && inputMode === 'url' && outputUrl !== urlInput && <p className="result-note">前回の変換結果です。「縦書き小説に変換する」で、このページの結果に置き換わります。</p>}
                {formattedText || sampleNovel ? <div className="tategaki conversion-preview">
                  <Markdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeRaw, safeNovelHtml]} urlTransform={novelUrl}>{processNovelText(formattedText || sampleNovel?.content || '', fontFamily)}</Markdown>
                </div> : !isDemo && <p>変換した本文がここに表示されます。</p>}
              </div>
              <div className="conversion-actions" id="guide-actions">
                <button className="primary" onClick={isLoading ? cancelFormat : handleFormat}
                  disabled={demoBusy || (!isLoading && (inputMode === 'text' ? !inputText.trim() : !validUrl))}>
                  {isLoading ? `${loadingMessage} キャンセル` : '縦書き小説に変換する'}
                </button>
                {formattedText && <>
                  <button className="outline-button" onClick={readOutput} disabled={isLoading}>読む</button>
                  <button className="outline-button" onClick={() => handleSaveNovel()} disabled={isLoading}>{saveMessage || '本棚に保存'}</button>
                </>}
                {!formattedText && sampleNovel && <button className="outline-button" onClick={() => loadNovel(sampleNovel)} disabled={isLoading}>見本を読む</button>}
              </div>
            </div>
          </section>
        )}
      </main>
      <AnimatePresence>
        {isFullscreen && (
            <ReaderView
              showToolbar={showToolbar}
              currentTitle={readerNovel?.title ?? currentTitle}
              urlInput={webUrl(readerNovel?.url ?? outputUrl) || ''}
              bookmarkProgress={explicitBookmark}
              onBookmark={() => {
                const progress = explicitBookmark === null ? scrollProgress : null;
                if (activeNovel) {
                  const updated = { ...activeNovel, explicitBookmarkProgress: progress };
                  setSavedNovels(previous => previous.map(novel => novel.id === updated.id
                    ? { ...novel, explicitBookmarkProgress: progress } : novel));
                  syncNovel(updated);
                } else {
                  setBookmarkProgress(progress);
                }
              }}
              theme={theme}
              setTheme={setTheme}
              onBack={() => {
                leaveReader();
                setPage('shelf');
              }}
              typeOpen={typeOpen}
              setTypeOpen={setTypeOpen}
              setToastMessage={setToastMessage}
              handleSaveNovel={() => handleSaveNovel(true)}
              saveMessage={saveMessage}
              fontFamily={fontFamily}
              setFontFamily={setFontFamily}
              fontSize={fontSize}
              setFontSize={setFontSize}
              scrollContainerRef={scrollContainerRef}
              handleScroll={handleScroll}
              handleReaderKey={handleReaderKey}
              handleContentClick={handleContentClick}
              formattedText={readerContent}
              handleFootnoteClick={handleFootnoteClick}
              activeFootnote={activeFootnote}
              setActiveFootnote={setActiveFootnote}
              scrollProgress={scrollProgress}
              handleSeek={handleSeek}
              pace={pace}
            />
        )}
      </AnimatePresence>
      {!isDemo && <dialog ref={consentDialog} className="consent-dialog" aria-labelledby="consent-title"
        onCancel={event => { event.preventDefault(); updateConsent(false); }}>
        <h2 id="consent-title">AI で整形しますか？</h2>
        <p>{consentText}</p>
        <p>設定からいつでも変更できます。</p>
        <div className="conversion-actions">
          <button className="outline-button" onClick={() => updateConsent(false)}>端末で整形する</button>
          <button className="primary" onClick={() => updateConsent(true)}>同意して使う</button>
        </div>
      </dialog>}
      {showLogin && !user && supabase && <LoginSheet client={supabase} onClose={() => setShowLogin(false)} />}
      {tutorial && <Tutorial onStep={guidePage} onClose={endTutorial} />}
      {/* リセット確認モーダル */}
      <AnimatePresence>
      {showResetConfirm && (
        <motion.div 
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-[60] bg-ink/50 flex items-center justify-center p-4"
        >
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="bg-sheet shadow-sheet w-full max-w-md overflow-hidden border border-line"
          >
            <div className="p-6">
              <h2 className="text-xl font-bold text-type mb-4 flex items-center gap-2">
                <Trash2 className="w-6 h-6 text-danger" />
                リセットの確認
              </h2>
              <p className="text-caption mb-6">
                どのようにリセットしますか？<br/>
                「完全リセット」を選ぶと、保存した小説もすべて削除されます。
              </p>
              <div className="flex flex-col gap-3">
                <button 
                  onClick={() => handleReset(false)}
                  className="w-full py-3 px-4 bg-sheet hover:bg-wash text-type font-medium transition-colors text-left flex items-center justify-between"
                >
                  <span>現在の編集内容のみクリア</span>
                  <span className="text-xs opacity-70">保存データは残ります</span>
                </button>
                <button 
                  onClick={() => handleReset(true)}
                  className="w-full py-3 px-4 bg-sheet hover:bg-wash text-danger font-medium transition-colors text-left flex items-center justify-between"
                >
                  <span>完全リセット（全データ削除）</span>
                  <span className="text-xs opacity-70">取り消せません</span>
                </button>
                <button 
                  onClick={() => setShowResetConfirm(false)}
                  className="w-full mt-2 py-3 px-4 bg-wash hover:bg-wash text-type font-medium transition-colors text-center"
                >
                  キャンセル
                </button>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
      </AnimatePresence>

      {/* トースト通知 */}
      {toastMessage && (
        <div role="status" className={`app-toast ${isFullscreen ? 'reader-toast' : ''}`}>
          <span>{toastMessage}</span>
          <button aria-label="通知を閉じる" onClick={() => setToastMessage(null)}><X size={16} /></button>
        </div>
      )}
      
    </div>
    </MotionConfig>
  );
}

function webUrl(value: string) {
  try {
    const url = new URL(value);
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch { /* The URL field can be incomplete. */ }
  return null;
}
