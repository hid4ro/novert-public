import { isDemo, storage } from '../mode';
import { demoShelf, restoreDemoAuthor } from '../demoBooks';
import { useState, useEffect } from 'react';
import type { CloudWrite } from '../cloud';
import { Theme, InputMode, FontFamily, SavedNovel, UrlBookmark } from '../types';

// The original keys are the guest store, including data from older versions.
const contentKeys = [
  'saved_novels', 'url_bookmarks', 'novel_input_mode', 'novel_input', 'novel_url',
  'novel_output', 'novel_output_url', 'novel_title', 'novel_current_id', 'pending_writes',
];

function contentKey(key: string, userId?: string) {
  return userId ? `account:${encodeURIComponent(userId)}:${key}` : key;
}

export function clearAccountContent(userId: string) {
  for (const key of contentKeys) storage.removeItem(contentKey(key, userId));
}

function readList<T>(key: string, userId?: string): T[] | null {
  try {
    const saved = storage.getItem(contentKey(key, userId));
    const value: unknown = saved === null ? null : JSON.parse(saved);
    return Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

export function readPendingWrites(userId: string) {
  return readList<CloudWrite>('pending_writes', userId) ?? [];
}

export function savePendingWrites(userId: string, writes: CloudWrite[]) {
  const key = contentKey('pending_writes', userId);
  if (writes.length) storage.setItem(key, JSON.stringify(writes));
  else storage.removeItem(key);
}

export function readGuestShelf() {
  return {
    novels: readList<SavedNovel>('saved_novels') ?? [],
    bookmarks: readList<UrlBookmark>('url_bookmarks') ?? [],
  };
}

export function removeTransferredGuestItems(transferred: ReturnType<typeof readGuestShelf>) {
  const guest = readGuestShelf();
  function remaining<T extends { id: string }>(items: T[], moved: T[]) {
    const snapshots = new Map(moved.map(item => [item.id, JSON.stringify(item)]));
    return items.filter(item => snapshots.get(item.id) !== JSON.stringify(item));
  }
  const novels = remaining(guest.novels, transferred.novels);
  const bookmarks = remaining(guest.bookmarks, transferred.bookmarks);
  storage.setItem('saved_novels', JSON.stringify(novels));
  storage.setItem('url_bookmarks', JSON.stringify(bookmarks));
  const current = storage.getItem('novel_current_id');
  if (transferred.novels.some(novel => novel.id === current) && !novels.some(novel => novel.id === current)) {
    for (const key of ['novel_current_id', 'novel_output', 'novel_output_url', 'novel_title']) {
      storage.removeItem(key);
    }
  }
  return { novels, bookmarks };
}

export function useNovelStore(userId: string | undefined, owner: React.RefObject<string | undefined>) {
  const getContent = (key: string) => storage.getItem(contentKey(key, userId));
  const [inputMode, setInputMode] = useState<InputMode>(() => (getContent('novel_input_mode') as InputMode) || (isDemo ? 'url' : 'text'));
  const [inputText, setInputText] = useState(() => getContent('novel_input') || '');
  const [urlInput, setUrlInput] = useState(() => getContent('novel_url') || '');
  const [formattedText, setFormattedText] = useState(() => getContent('novel_output') || '');
  const [outputUrl, setOutputUrl] = useState(() => getContent('novel_output_url') ??
    (getContent('novel_output') && inputMode === 'url' ? urlInput : ''));
  const [currentTitle, setCurrentTitle] = useState(() => getContent('novel_title') || '無題');
  const [theme, setTheme] = useState<Theme>(() => (storage.getItem('novel_theme') as Theme) || 'system');
  const [fontSize, setFontSize] = useState(() => Number(storage.getItem('novel_fontsize')) || 18);
  const [fontFamily, setFontFamily] = useState<FontFamily>(() => {
    const saved = storage.getItem('novel_fontfamily');
    if (saved === 'serif') return 'noto-serif';
    if (saved === 'sans') return 'noto-sans';
    if (saved === 'rounded') return 'zen-maru';
    return (saved as FontFamily) || 'shippori';
  });
  const [isLoading, setIsLoading] = useState(false);
  const [loadingMessage, setLoadingMessage] = useState('');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [saveMessage, setSaveMessage] = useState('');
  
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [savedNovels, setSavedNovels] = useState<SavedNovel[]>(() => {
    const novels = readList<SavedNovel>('saved_novels', userId);
    if (!novels) return isDemo ? demoShelf() : [];
    return isDemo ? novels.map(restoreDemoAuthor) : novels;
  });
  const [currentNovelId, setCurrentNovelId] = useState<string | null>(() => getContent('novel_current_id'));

  const [urlBookmarks, setUrlBookmarks] = useState<UrlBookmark[]>(
    () => readList<UrlBookmark>('url_bookmarks', userId) ?? [],
  );
  const [editingBookmarkId, setEditingBookmarkId] = useState<string | null>(null);
  const [editingBookmarkTitle, setEditingBookmarkTitle] = useState('');
  
  const [showToolbar, setShowToolbar] = useState(true);
  const [bookmarkProgress, setBookmarkProgress] = useState<number | null>(null);
  const [outputReadingProgress, setOutputReadingProgress] = useState(0);
  const [scrollProgress, setScrollProgress] = useState(0);
  const [activeFootnote, setActiveFootnote] = useState<{ id: string, content: React.ReactNode, x: number, y: number } | null>(null);
  const [draggedNovelId, setDraggedNovelId] = useState<string | null>(null);

  // localStorageへの保存
  useEffect(() => {
    if (owner.current !== userId) return;
    storage.setItem(contentKey('novel_input_mode', userId), inputMode);
    storage.setItem(contentKey('novel_input', userId), inputText);
    storage.setItem(contentKey('novel_url', userId), urlInput);
    storage.setItem(contentKey('novel_output', userId), formattedText);
    storage.setItem(contentKey('novel_title', userId), currentTitle);
    storage.setItem(contentKey('novel_output_url', userId), outputUrl);
    storage.setItem('novel_theme', theme);
    storage.setItem('novel_fontsize', fontSize.toString());
  }, [owner, userId, inputMode, inputText, urlInput, formattedText, outputUrl, currentTitle, theme, fontSize]);

  useEffect(() => {
    if (owner.current !== userId) return;
    storage.setItem('novel_fontfamily', fontFamily);
    if (currentNovelId) {
      storage.setItem(contentKey('novel_current_id', userId), currentNovelId);
    } else {
      storage.removeItem(contentKey('novel_current_id', userId));
    }
  }, [owner, userId, fontFamily, currentNovelId]);

  useEffect(() => {
    if (owner.current !== userId) return;
    storage.setItem(contentKey('saved_novels', userId), JSON.stringify(savedNovels));
  }, [owner, userId, savedNovels]);

  useEffect(() => {
    if (owner.current !== userId) return;
    storage.setItem(contentKey('url_bookmarks', userId), JSON.stringify(urlBookmarks));
  }, [owner, userId, urlBookmarks]);

  // テーマ切り替え
  useEffect(() => {
    const root = window.document.documentElement;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const applyTheme = () => {
      root.classList.remove('light', 'dark');
      const resolved = theme === 'system'
        ? (media.matches ? 'dark' : 'light')
        : theme;
      root.classList.add(resolved);

      // PWA のステータスバー／ナビゲーションバーの色をアプリのテーマに合わせる
      const themeColor = getComputedStyle(root).getPropertyValue('--paper').trim();
      document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((m) => {
        m.content = themeColor;
      });
    };
    applyTheme();
    if (theme === 'system') {
      media.addEventListener('change', applyTheme);
      return () => media.removeEventListener('change', applyTheme);
    }
  }, [theme]);

  // Drag and Drop handlers
  const handleDragStart = (e: React.DragEvent, id: string) => {
    setDraggedNovelId(id);
    e.dataTransfer.effectAllowed = 'move';
    // ドラッグ中の透明度を下げるための少しの遅延
    setTimeout(() => {
      const el = document.getElementById(`novel-item-${id}`);
      if (el) el.style.opacity = '0.5';
    }, 0);
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
  };

  const handleDrop = (e: React.DragEvent, targetId: string) => {
    e.preventDefault();
    if (!draggedNovelId || draggedNovelId === targetId) return;

    setSavedNovels(prev => {
      const draggedIndex = prev.findIndex(n => n.id === draggedNovelId);
      const targetIndex = prev.findIndex(n => n.id === targetId);
      
      if (draggedIndex === -1 || targetIndex === -1) return prev;
      
      const newNovels = [...prev];
      const [draggedItem] = newNovels.splice(draggedIndex, 1);
      newNovels.splice(targetIndex, 0, draggedItem);
      
      return newNovels;
    });
    
    // ドラッグ終了時に透明度を元に戻す
    const el = document.getElementById(`novel-item-${draggedNovelId}`);
    if (el) el.style.opacity = '1';
    
    setDraggedNovelId(null);
  };

  return {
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
    scrollProgress, setScrollProgress,
    outputReadingProgress, setOutputReadingProgress,
    activeFootnote, setActiveFootnote,
    handleDragStart, handleDragOver, handleDrop
  };
}
