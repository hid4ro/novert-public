import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { useNovelStore } from './useNovelStore';
import { storage } from '../mode';
import { addMove, paceToday, parsePace, type PaceSample } from '../readingPace';

const paceKey = 'reading-pace';

type NovelStoreState = Pick<ReturnType<typeof useNovelStore>,
  'showToolbar' | 'setShowToolbar' | 'setScrollProgress' | 'currentNovelId' | 'setSavedNovels' |
  'activeFootnote' | 'setActiveFootnote' | 'isFullscreen' | 'theme' | 'formattedText' | 'fontSize' | 'fontFamily'
>;

export function useReaderControls(
  scrollContainerRef: React.RefObject<HTMLDivElement | null>,
  store: NovelStoreState,
  syncReadingPosition: (id: string, progress: number) => void
) {
  const progressRef = useRef(0);
  const layout = useRef({ width: 0, offset: 0 });
  const paceSample = useRef<PaceSample | null>(null);
  const [pace, setPace] = useState(() => paceToday(parsePace(storage.getItem(paceKey)), Date.now()));

  const notePosition = (progress: number) => {
    const next = { time: Date.now(), progress, text: store.formattedText };
    const stored = parsePace(storage.getItem(paceKey));
    const { record, sample } = addMove(stored, paceSample.current, next);
    paceSample.current = sample;
    if (record && record !== stored) storage.setItem(paceKey, JSON.stringify(record));
    setPace(paceToday(record, next.time));
  };

  // Opening a book (or a new text) starts the measurement from where the reader is.
  useEffect(() => {
    if (!store.isFullscreen) return;
    paceSample.current = null;
    notePosition(progressRef.current);
  }, [store.isFullscreen, store.formattedText]);

  const restoreLayout = (container: HTMLDivElement) => {
    const width = container.scrollWidth - container.clientWidth;
    container.scrollLeft = -(progressRef.current / 100) * width;
    layout.current = { width, offset: container.scrollLeft };
  };

  useLayoutEffect(() => {
    const container = scrollContainerRef.current;
    if (!container || !store.isFullscreen) return;
    restoreLayout(container);

    // Font loads, images and viewport changes can settle after the React layout.
    const observer = new ResizeObserver(() => {
      if (container.scrollWidth - container.clientWidth !== layout.current.width) {
        restoreLayout(container);
      }
    });
    observer.observe(container);
    if (container.firstElementChild) observer.observe(container.firstElementChild);
    return () => observer.disconnect();
  }, [store.isFullscreen, store.formattedText, store.fontSize, store.fontFamily, store.theme, scrollContainerRef]);

  const handleScroll = () => {
    const container = scrollContainerRef.current;
    if (!store.isFullscreen || !container) return;
    const width = container.scrollWidth - container.clientWidth;
    if (layout.current.width !== width) {
      restoreLayout(container);
      return;
    }
    if (width <= 0 || container.scrollLeft === layout.current.offset) return;

    layout.current.offset = container.scrollLeft;
    // scrollWidth is integral, while scrollLeft can be fractional.
    const distance = Math.max(0, -container.scrollLeft);
    const progress = distance > 0 && width - distance < 0.5 ? 100 : distance / width * 100;
    progressRef.current = progress;
    store.setScrollProgress(progress);
    notePosition(progress);
    const id = store.currentNovelId;
    if (id) {
      syncReadingPosition(id, progress);
      store.setSavedNovels(previous => previous.map(novel =>
        novel.id === id ? { ...novel, bookmarkProgress: progress } : novel
      ));
    }
  };

  const seek = (progress: number) => {
    const container = scrollContainerRef.current;
    if (!container) return;
    const width = container.scrollWidth - container.clientWidth;
    if (layout.current.width !== width) restoreLayout(container);
    container.scrollLeft = -(progress / 100) * width;
    handleScroll();
  };

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => seek(Number(e.target.value));

  const page = (direction: number) => {
    const container = scrollContainerRef.current;
    if (!container) return;
    const behavior = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth';
    container.scrollBy({ left: direction * container.clientWidth * 0.8, behavior });
  };

  const handleReaderKey = (event: KeyboardEvent) => {
    if (event.defaultPrevented) return;
    if (event.key === 'Escape' && store.activeFootnote) {
      event.preventDefault();
      store.setActiveFootnote(null);
      return;
    }
    if (store.activeFootnote || event.altKey || event.ctrlKey || event.metaKey ||
        (event.target instanceof Element && (event.target.closest('input, select, textarea, [contenteditable]') ||
          (event.key === ' ' && event.target.closest('button, a'))))) return;
    switch (event.key) {
      case 'PageDown': page(-1); break;
      case 'PageUp': page(1); break;
      case ' ': page(event.shiftKey ? 1 : -1); break;
      case 'Home': seek(0); break;
      case 'End': seek(100); break;
      default: return;
    }
    event.preventDefault();
  };

  const handleContentClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!scrollContainerRef.current || (e.target instanceof Element && e.target.closest('a'))) return;
    if (store.activeFootnote) {
      store.setActiveFootnote(null);
      return;
    }
    
    const { clientX } = e;
    const { innerWidth } = window;
    const clickXRatio = clientX / innerWidth;

    if (clickXRatio < 0.3) {
      page(-1);
    } else if (clickXRatio > 0.7) {
      page(1);
    } else {
      store.setShowToolbar(!store.showToolbar);
    }
  };

  const handleFootnoteClick = (e: React.MouseEvent<HTMLAnchorElement>, href: string) => {
    if (href.startsWith('#user-content-fn-')) {
      e.preventDefault();
      e.stopPropagation();
      
      const targetId = href.substring(1);
      const footnotes = scrollContainerRef.current?.querySelectorAll('.footnotes li[id]');
      const targetEl = footnotes && Array.from(footnotes).find(note => note.id === targetId);
      
      if (targetEl) {
        const contentClone = targetEl.cloneNode(true) as HTMLElement;
        const backref = contentClone.querySelector('.data-footnote-backref');
        if (backref) backref.remove();
        
        const rect = e.currentTarget.getBoundingClientRect();
        
        store.setActiveFootnote({
          id: targetId,
          content: React.createElement('div', { dangerouslySetInnerHTML: { __html: contentClone.innerHTML } }),
          x: rect.left,
          y: rect.top
        });
      }
    }
  };

  const restoreScrollPosition = (progress: number | null | undefined) => {
    progressRef.current = progress ?? 0;
    store.setScrollProgress(progressRef.current);
    if (scrollContainerRef.current) restoreLayout(scrollContainerRef.current);
  };

  return {
    handleScroll,
    handleSeek,
    handleReaderKey,
    handleContentClick,
    handleFootnoteClick,
    restoreScrollPosition,
    pace,
  };
}
