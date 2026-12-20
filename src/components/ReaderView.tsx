import React, { useState } from 'react';
import { motion, AnimatePresence, useIsPresent } from 'framer-motion';
import Markdown, { defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeRaw from 'rehype-raw';
import { ChevronLeft, ChevronRight, Share, Save, FileText, X, Maximize, Bookmark } from 'lucide-react';
import { FontFamily, Theme } from '../types';
import { minutesToChapterEnd } from '../readingPace';

const fontClassMap: Record<FontFamily, string> = {
  'system-mincho': 'font-system-mincho',
  'yu-mincho': 'font-yu-mincho',
  'hiragino-mincho': 'font-hiragino-mincho',
  'ms-mincho': 'font-ms-mincho',
  'noto-serif': 'font-noto-serif',
  'shippori': 'font-shippori',
  'shippori-b1': 'font-shippori-b1',
  'biz-mincho': 'font-biz-mincho',
  'biz-pmincho': 'font-biz-pmincho',
  'zen-old': 'font-zen-old',
  'zen-murena': 'font-zen-murena',
  'zen-antique': 'font-zen-antique',
  'zen-antique-soft': 'font-zen-antique-soft',
  'sawarabi': 'font-sawarabi',
  'hina': 'font-hina',
  'kaisei-decol': 'font-kaisei-decol',
  'kaisei-opti': 'font-kaisei-opti',
  'kaisei-tokumin': 'font-kaisei-tokumin',
  'klee': 'font-klee',
  'yuji': 'font-yuji',
  'yuji-boku': 'font-yuji-boku',
  'yuji-mai': 'font-yuji-mai',
  'noto-sans': 'font-noto-sans',
  'zen-kaku': 'font-zen-kaku',
  'biz-gothic': 'font-biz-gothic',
  'zen-maru': 'font-zen-maru',
  'mplus-rounded': 'font-mplus-rounded',
  'yusei': 'font-yusei',
  'hachi-maru': 'font-hachi-maru',
  'dot': 'font-dot',
  'train': 'font-train',
  'reggae': 'font-reggae',
  'stick': 'font-stick',
};

export const processNovelText = (text: string, font: FontFamily) => {
  let processed = text.replace(/[|｜]([^\s|《》<>]+)《([^》<>\n]+)》/g, '<ruby>$1<rt>$2</rt></ruby>');
  
  if (font === 'hina') {
    processed = processed.replace(/[—―]/g, '<span style="font-family: var(--font-shippori);">$&</span>');
  } else if (font === 'shippori' || font === 'shippori-b1') {
    processed = processed.replace(/[「」『』（）【】〈〉〔〕]/g, '<span style="font-family: var(--font-noto-serif);">$&</span>');
  }
  
  return processed;
};

const NovelImage = (props: any) => {
  const [error, setError] = useState(false);
  if (error) {
    return <a href={props.src} target="_blank" rel="noreferrer" className="text-type underline text-sm">[{props.alt || '画像リンク'}]</a>;
  }
  return (
    <span className="inline-block my-[1em] mx-auto h-[80vh] max-w-full">
      <img 
        className="h-full w-auto object-contain shadow-paper"
        referrerPolicy="no-referrer" 
        alt={props.alt || '挿絵'}
        onError={() => setError(true)}
        {...props} 
      />
    </span>
  );
};

interface ReaderViewProps {
  showToolbar: boolean;
  handleReaderKey: (event: KeyboardEvent) => void;
  onBack: () => void;
  typeOpen: boolean;
  setTypeOpen: (open: boolean) => void;
  theme: Theme;
  setTheme: (theme: Theme) => void;
  bookmarkProgress: number | null;
  onBookmark: () => void;
  currentTitle: string;
  urlInput: string;
  setToastMessage: (msg: string | null) => void;
  handleSaveNovel: () => void;
  saveMessage: string | null;
  fontFamily: FontFamily;
  setFontFamily: (font: FontFamily) => void;
  fontSize: number;
  setFontSize: React.Dispatch<React.SetStateAction<number>>;
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  handleScroll: (e: React.UIEvent<HTMLDivElement>) => void;
  handleContentClick: (e: React.MouseEvent) => void;
  formattedText: string;
  handleFootnoteClick: (e: React.MouseEvent, href: string) => void;
  activeFootnote: { id: string; content: React.ReactNode; x: number; y: number } | null;
  setActiveFootnote: (footnote: { id: string; content: React.ReactNode; x: number; y: number } | null) => void;
  scrollProgress: number;
  handleSeek: (e: React.ChangeEvent<HTMLInputElement>) => void;
  pace: number | null;
}

export const ReaderView: React.FC<ReaderViewProps> = ({
  showToolbar,
  handleReaderKey,
  onBack, typeOpen, setTypeOpen, theme, setTheme, bookmarkProgress, onBookmark,
  currentTitle,
  urlInput,
  setToastMessage,
  handleSaveNovel,
  saveMessage,
  fontFamily,
  setFontFamily,
  fontSize,
  setFontSize,
  scrollContainerRef,
  handleScroll,
  handleContentClick,
  formattedText,
  handleFootnoteClick,
  activeFootnote,
  setActiveFootnote,
  scrollProgress,
  handleSeek,
  pace
}) => {
  const isPresent = useIsPresent();
  React.useEffect(() => {
    scrollContainerRef.current?.focus({ preventScroll: true });
  }, [scrollContainerRef]);
  React.useEffect(() => {
    if (!isPresent) return;
    window.addEventListener('keydown', handleReaderKey);
    return () => window.removeEventListener('keydown', handleReaderKey);
  }, [isPresent, handleReaderKey]);

  const isMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
  
  const availableFonts: FontFamily[] = [
    ...(isMobile ? [] : ['system-mincho', 'yu-mincho', 'hiragino-mincho', 'ms-mincho'] as FontFamily[]),
    'noto-serif', 'shippori', 'shippori-b1', 'biz-mincho', 'biz-pmincho',
    'zen-old', 'zen-murena', 'zen-antique', 'zen-antique-soft', 'sawarabi', 'hina',
    'kaisei-decol', 'kaisei-opti', 'kaisei-tokumin',
    'klee', 'yuji', 'yuji-boku', 'yuji-mai', 'yusei', 'hachi-maru',
    'noto-sans', 'zen-kaku', 'biz-gothic', 'zen-maru', 'mplus-rounded',
    'dot', 'train', 'reggae', 'stick'
  ];

  const handlePrevFont = (e: React.MouseEvent) => {
    e.stopPropagation();
    const currentIndex = availableFonts.indexOf(fontFamily);
    const prevIndex = currentIndex > 0 ? currentIndex - 1 : availableFonts.length - 1;
    setFontFamily(availableFonts[prevIndex]);
  };

  const handleNextFont = (e: React.MouseEvent) => {
    e.stopPropagation();
    const currentIndex = availableFonts.indexOf(fontFamily);
    const nextIndex = currentIndex < availableFonts.length - 1 ? currentIndex + 1 : 0;
    setFontFamily(availableFonts[nextIndex]);
  };

  const chapterMinutes = React.useMemo(() => minutesToChapterEnd(formattedText, scrollProgress, pace),
    [formattedText, scrollProgress, pace]);
  const dark = theme === 'dark' || (theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  const copyLink = async () => {
    const shareUrl = new URL(location.pathname, location.origin);
    shareUrl.searchParams.set('url', urlInput);
    try {
      await navigator.clipboard.writeText(shareUrl.href);
      setToastMessage('リンクをコピーしました。');
    } catch {
      setToastMessage('リンクをコピーできませんでした。');
    }
  };
  const fullscreen = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else if (document.documentElement.requestFullscreen) await document.documentElement.requestFullscreen();
      else setToastMessage('この端末では全画面表示を使えません。');
    } catch {
      setToastMessage('全画面表示を使えませんでした。');
    }
  };

  return (
    <motion.div
      key="preview"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.2 }}
      className={`reader ${showToolbar ? '' : 'chrome-hidden'}`}
      aria-label="読む"
    >
      <header className="reader-top">
        <div className="reader-bar">
          <button className="reader-back" onClick={() => { if (document.fullscreenElement) void document.exitFullscreen(); onBack(); }}>‹ 本棚</button>
          <h2 className="reader-title">{currentTitle}</h2>
          <div className="reader-tools">
            <button aria-expanded={typeOpen} onClick={() => setTypeOpen(!typeOpen)}>文字</button>
            <div className="segments" role="group" aria-label="地の色">
              <button aria-pressed={!dark} onClick={() => setTheme('light')}>紙</button>
              <button aria-pressed={dark} onClick={() => setTheme('dark')}>夜</button>
            </div>
          </div>
        </div>
        {typeOpen && <div className="reader-type">
          <div className="type-row">
          <button onClick={handlePrevFont} aria-label="前の書体"><ChevronLeft size={16} /></button>
          <select 
            aria-label="書体"
            value={fontFamily} 
            onChange={(e) => setFontFamily(e.target.value as FontFamily)}
            className="bg-transparent border-none text-sm focus:ring-0 outline-none cursor-pointer w-full min-w-0 text-ellipsis px-1"
          >
            {!/Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent) && (
              <optgroup label="端末内蔵の明朝体（PC限定）">
                <option value="system-mincho">ブラウザ標準明朝</option>
                <option value="yu-mincho">游明朝</option>
                <option value="hiragino-mincho">ヒラギノ明朝</option>
                <option value="ms-mincho">MS明朝</option>
              </optgroup>
            )}
            <optgroup label="スタンダード明朝（全端末対応）">
              <option value="noto-serif">Noto Serif JP</option>
              <option value="shippori">しっぽり明朝</option>
              <option value="shippori-b1">しっぽり明朝B1</option>
              <option value="biz-mincho">BIZ UD明朝</option>
              <option value="biz-pmincho">BIZ UDP明朝</option>
            </optgroup>
            <optgroup label="デザイン明朝">
              <option value="zen-old">Zen オールド明朝</option>
              <option value="zen-murena">Zen 呉竹</option>
              <option value="zen-antique">Zen アンティーク</option>
              <option value="zen-antique-soft">Zen アンティーク S</option>
              <option value="sawarabi">さわらび明朝</option>
              <option value="hina">ひな明朝</option>
              <option value="kaisei-decol">解星デコール</option>
              <option value="kaisei-opti">解星オプティ</option>
              <option value="kaisei-tokumin">解星特ミン</option>
            </optgroup>
            <optgroup label="毛筆・手書き風">
              <option value="klee">クレー One</option>
              <option value="yuji">悠木シク</option>
              <option value="yuji-boku">悠木ボク</option>
              <option value="yuji-mai">悠木マイ</option>
              <option value="yusei">油性マジック</option>
              <option value="hachi-maru">八丸ポップ</option>
            </optgroup>
            <optgroup label="ゴシック・丸ゴシック">
              <option value="noto-sans">Noto Sans JP</option>
              <option value="zen-kaku">Zen 角ゴシック</option>
              <option value="biz-gothic">BIZ UDゴシック</option>
              <option value="zen-maru">Zen 丸ゴシック</option>
              <option value="mplus-rounded">M PLUS Rounded 1c</option>
            </optgroup>
            <optgroup label="デザイン・その他">
              <option value="dot">ドットゴシック16</option>
              <option value="train">Train One</option>
              <option value="reggae">Reggae One</option>
              <option value="stick">Stick</option>
            </optgroup>
          </select>
          <button onClick={handleNextFont} aria-label="次の書体"><ChevronRight size={16} /></button>
          </div>
          <label className="type-row">文字の大きさ
            <input type="range" min="12" max="48" value={fontSize}
              onChange={event => setFontSize(Number(event.target.value))} />
            <output>{fontSize}px</output>
          </label>
        </div>}
      </header>

    {/* テキスト表示エリア */}
    <div 
      className="reader-pages" aria-label="本文" tabIndex={0}
      dir="rtl"
      ref={scrollContainerRef}
      onScroll={handleScroll}
      onClick={handleContentClick}
    >
      <div 
        className="reader-measure"
        dir="ltr"
      >
        <div 
          className={`tategaki text-type h-full ${fontClassMap[fontFamily]}`}
          style={{ 
            fontSize: `${fontSize}px`,
            lineHeight: '2.0'
          }}
        >
          <Markdown
            remarkPlugins={[remarkGfm]}
            rehypePlugins={[rehypeRaw, safeNovelHtml]}
            urlTransform={novelUrl}
            components={{
              p: ({node, ...props}) => <p className="min-h-[1em] mb-0 whitespace-pre-wrap" {...props} />,
              h1: ({node, ...props}) => <h1 className="text-[1.5em] font-bold mt-[2em] mb-[1em] whitespace-pre-wrap [text-orientation:upright]" {...props} />,
              h2: ({node, ...props}) => <h2 className="text-[1.3em] font-bold mt-[1.5em] mb-[1em] whitespace-pre-wrap [text-orientation:upright]" {...props} />,
              h3: ({node, ...props}) => <h3 className="text-[1.1em] font-bold mt-[1.2em] mb-[0.8em] whitespace-pre-wrap [text-orientation:upright]" {...props} />,
              h4: ({node, ...props}) => <h4 className="text-[1em] font-bold mt-[1em] mb-[0.5em] whitespace-pre-wrap [text-orientation:upright]" {...props} />,
              img: NovelImage,
              a: ({node, href, ...props}) => {
                if (href && href.startsWith('#user-content-fn-')) {
                  return <a href={href} onClick={(e) => handleFootnoteClick(e, href)} {...props} />;
                }
                return <a href={href} {...props} />;
              }
            }}
          >
            {processNovelText(formattedText, fontFamily)}
          </Markdown>
        </div>
      </div>
    </div>

    {/* 脚注ポップアップ */}
    <AnimatePresence>
    {activeFootnote && (
      <motion.div 
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6"
        onClick={() => setActiveFootnote(null)}
      >
        <div className="absolute inset-0 bg-ink/20" />
        <motion.div 
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="relative bg-sheet border border-line shadow-sheet p-5 w-full max-w-md max-h-[80vh] flex flex-col"
          style={{ writingMode: 'horizontal-tb' }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex justify-between items-center mb-3 border-b border-line pb-3 shrink-0">
            <h4 className="font-bold text-type flex items-center gap-2">
              <FileText className="w-4 h-4 text-type" />
              脚注
            </h4>
            <button onClick={() => setActiveFootnote(null)} className="p-1 text-caption hover:text-caption hover:bg-wash transition-colors">
              <X className="w-5 h-5" />
            </button>
          </div>
          <div className="text-caption text-base leading-relaxed overflow-y-auto overscroll-contain pr-2">
            {activeFootnote.content}
          </div>
        </motion.div>
      </motion.div>
    )}
    </AnimatePresence>

      <footer className="reader-bottom">
        <input type="range" min="0" max="100" step="0.1" value={scrollProgress} onChange={handleSeek}
          aria-label="読書の進み具合" className="reader-progress" />
        <div className="reader-details">
          <span className="reader-position">
            {Math.round(scrollProgress)}%
            {chapterMinutes !== null && <small className="chapter-left">章末まであと約{chapterMinutes}分</small>}
          </span>
          <div className="reader-tools">
            {urlInput && <button aria-label="作品へのリンクをコピー" onClick={copyLink}><Share size={16} /></button>}
            <button aria-label="全画面" onClick={fullscreen}><Maximize size={16} /></button>
            <button aria-label={bookmarkProgress === null ? 'この位置にしおりを挟む' : 'しおりを外す'} aria-pressed={bookmarkProgress !== null} onClick={onBookmark}>
              <Bookmark size={18} fill={bookmarkProgress !== null ? 'currentColor' : 'none'} />
            </button>
            <button onClick={handleSaveNovel}><Save size={16} /> {saveMessage || '保存'}</button>
          </div>
        </div>
      </footer>
    </motion.div>
  );
};

export function novelUrl(value: string, key: string, node: { tagName: string }) {
  if (key === 'src' && node.tagName === 'img' && /^data:image\/(?:png|jpeg|gif|webp);base64,[a-z\d+/=]+$/i.test(value)) return value;
  return defaultUrlTransform(value);
}

// Retain literary markup while dropping active elements and arbitrary attributes.
export function safeNovelHtml() {
  const elements = new Set(['a', 'b', 'blockquote', 'br', 'code', 'del', 'div', 'em', 'h1', 'h2', 'h3', 'h4',
    'h5', 'h6', 'hr', 'i', 'img', 'li', 'ol', 'p', 'pre', 'rp', 'rt', 'ruby', 's', 'section', 'span',
    'strong', 'sup', 'sub', 'table', 'tbody', 'td', 'th', 'thead', 'tr', 'ul']);
  const attributes = new Set(['alt', 'href', 'src', 'title', 'id', 'className', 'dataFootnoteBackref',
    'dataFootnoteRef', 'dataFootnotes', 'ariaDescribedBy', 'ariaLabel', 'ariaHidden', 'start']);
  return (tree: import('hast').Root) => {
    const clean = (node: import('hast').Root | import('hast').Element) => {
      node.children = node.children.filter(child => child.type === 'text' || child.type === 'element' && elements.has(child.tagName));
      for (const child of node.children) {
        if (child.type !== 'element') continue;
        const style = child.properties.style;
        child.properties = Object.fromEntries(Object.entries(child.properties).filter(([key]) => attributes.has(key)));
        if (child.properties.id && !String(child.properties.id).startsWith('user-content-')) delete child.properties.id;
        if (child.properties.className) {
          const allowedClasses = new Set(['footnotes', 'data-footnote-backref', 'sr-only', 'contains-task-list', 'task-list-item']);
          const classes = Array.isArray(child.properties.className) ? child.properties.className : [];
          child.properties.className = classes.filter(value => allowedClasses.has(String(value)));
        }
        if (child.tagName === 'span' && (style === 'font-family: var(--font-shippori);' || style === 'font-family: var(--font-noto-serif);')) {
          child.properties.style = style;
        }
        clean(child);
      }
    };
    clean(tree);
  };
}
