export type Theme = 'light' | 'dark' | 'system';
export type InputMode = 'text' | 'url';
export type FontFamily = 
  | 'system-mincho' | 'yu-mincho' | 'hiragino-mincho' | 'ms-mincho'
  | 'noto-serif' | 'shippori' | 'shippori-b1' | 'biz-mincho' | 'biz-pmincho'
  | 'zen-old' | 'zen-murena' | 'zen-antique' | 'zen-antique-soft' | 'sawarabi' | 'hina'
  | 'kaisei-decol' | 'kaisei-opti' | 'kaisei-tokumin'
  | 'klee' | 'yuji' | 'yuji-boku' | 'yuji-mai'
  | 'noto-sans' | 'zen-kaku' | 'biz-gothic' 
  | 'zen-maru' | 'mplus-rounded' | 'yusei' | 'hachi-maru'
  | 'dot' | 'train' | 'reggae' | 'stick';

export interface SavedNovel {
  id: string;
  title: string;
  content: string;
  url: string;
  createdAt: number;
  /** Auto-saved reading position, using the legacy storage key. */
  bookmarkProgress: number | null;
  explicitBookmarkProgress?: number | null;
  status?: 'processing' | 'completed' | 'error';
  errorMessage?: string;
}

export interface UrlBookmark {
  id: string;
  title: string;
  url: string;
  createdAt: number;
}
