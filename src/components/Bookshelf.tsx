import { useState, type ChangeEvent, type DragEvent } from 'react';
import { Download, Edit2, RefreshCw, Trash2, Upload } from 'lucide-react';
import type { SavedNovel } from '../types';
import { demoAuthors, demoCovers } from '../demoBooks';
import { isDemo } from '../mode';

interface ShelfProps {
  savedNovels: SavedNovel[];
  exportNovels: () => void;
  importNovels: (event: ChangeEvent<HTMLInputElement>) => void;
  handleDragStart: (event: DragEvent, id: string) => void;
  handleDragOver: (event: DragEvent) => void;
  handleDrop: (event: DragEvent, id: string) => void;
  loadNovel: (novel: SavedNovel) => void;
  renameNovel: (novel: SavedNovel, title: string) => void;
  reformatNovel: (novel: SavedNovel) => void;
  deleteNovel: (id: string) => void;
  isLoading: boolean;
  onConvert: () => void;
}

export function Bookshelf({
  savedNovels, exportNovels, importNovels, handleDragStart, handleDragOver, handleDrop,
  loadNovel, renameNovel, reformatNovel, deleteNovel, isLoading, onConvert,
}: ShelfProps) {
  const [editing, setEditing] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  return (
    <section id="guide-shelf" aria-label="本棚">
      <div id="shelf" className="bookshelf">
        {savedNovels.map((novel, index) => {
          const color = (isDemo && demoCovers[novel.id]) || ['#3f4a6b', '#425a4b', '#87565c'][index % 3];
          const progress = novel.bookmarkProgress;
          const author = isDemo && Object.hasOwn(demoAuthors, novel.id) ? demoAuthors[novel.id] : undefined;
          return (
            <article key={novel.id} id={`novel-item-${novel.id}`} className="shelf-book"
              draggable onDragStart={event => handleDragStart(event, novel.id)}
              onDragOver={handleDragOver} onDrop={event => handleDrop(event, novel.id)}
              onDragEnd={event => { event.currentTarget.style.opacity = ''; }}>
              <button className="book" onClick={() => loadNovel(novel)} aria-label={novel.title + ' を読む'} aria-describedby={author ? `book-author-${novel.id}` : undefined}>
                <span className="book-cover" style={{ backgroundColor: color }}>
                  <span className="cover-title">{novel.title}</span>
                  {isDemo && demoCovers[novel.id] && <span className="cover-author">{author ?? 'サンプル'}</span>}
                  {novel.explicitBookmarkProgress != null && <span className="ribbon" />}
                </span>
                <span className="book-title">{novel.title}</span>
                {author && <span className="book-status" id={`book-author-${novel.id}`}>{author}</span>}
                <span className="book-status">{progress === 100 ? '読了' : progress ? `読書中 ${Math.round(progress)}%` : '未読'}</span>
              </button>
              {editing === novel.id ? (
                <form className="rename" onSubmit={event => {
                  event.preventDefault();
                  renameNovel(novel, title);
                  setEditing(null);
                }}>
                  <input value={title} onChange={event => setTitle(event.target.value)} aria-label="小説の題名" autoFocus
                    onKeyDown={event => { if (event.key === 'Escape') setEditing(null); }} />
                  <button type="submit">保存</button>
                </form>
              ) : <div className="book-tools">
                <button aria-label="名前を変更" title="名前を変更" onClick={() => { setTitle(novel.title); setEditing(novel.id); }}>
                  <Edit2 size={16} />
                </button>
                <button aria-label="再整形" title="再整形" disabled={isLoading} onClick={() => reformatNovel(novel)}>
                  <RefreshCw size={16} />
                </button>
                <button aria-label="削除" title="削除" disabled={isLoading} onClick={() => deleteNovel(novel.id)}>
                  <Trash2 size={16} />
                </button>
              </div>}
            </article>
          );
        })}
      </div>
      {!savedNovels.length && <div className="empty-shelf">
        <p>本棚は空です。文章を縦書きに変換して、最初の一冊を入れましょう。</p>
        <button className="primary" onClick={onConvert}>最初の一冊をつくる</button>
      </div>}
      <div className="shelf-actions" id="guide-library-tools">
        <button className="outline-button" onClick={exportNovels} disabled={isLoading || !savedNovels.length}>
          <Download size={16} /> ZIP 書き出し
        </button>
        <label className="outline-button import-button">
          <Upload size={16} /> ZIP 読み込み
          <input type="file" accept=".json,.zip,application/json,application/zip" className="sr-only"
            aria-label="ZIP 読み込み" onChange={importNovels} disabled={isLoading} />
        </label>
      </div>
    </section>
  );
}
