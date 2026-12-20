import { createClient, type RealtimeChannel, type SupabaseClient } from '@supabase/supabase-js';
import { isDemo } from './mode';
import type { SavedNovel, UrlBookmark } from './types';

const url = import.meta.env?.VITE_SUPABASE_URL;
const key = import.meta.env?.VITE_SUPABASE_ANON_KEY;
export const supabase = !isDemo && url && key ? createClient(url, key, {
  auth: { storageKey: 'novert-auth', flowType: 'pkce', detectSessionInUrl: true },
}) : null;

const novelTable = 'novert_novels';
const bookmarkTable = 'novert_url_bookmarks';

export type LoginProvider = 'google' | 'github';

// Google or GitHub sign-in; Supabase brings the person back to this page.
export async function signInWith(provider: LoginProvider, client: SupabaseClient) {
  const { error } = await client.auth.signInWithOAuth({
    provider,
    options: { redirectTo: location.origin + location.pathname },
  });
  if (error) throw error;
}

export function displayName(user: { email?: string | null; user_metadata?: Record<string, unknown> }) {
  const meta = user.user_metadata ?? {};
  const name = [meta.full_name, meta.name, meta.user_name].find(value => typeof value === 'string' && value.trim());
  return (name as string | undefined)?.trim() || user.email?.split('@')[0] || 'ログイン中';
}

export async function saveCloudNovel(userId: string | null, novel: SavedNovel, client = supabase) {
  if (!userId || !client) return null;
  const { error } = await client.from(novelTable).upsert({
    id: novel.id,
    user_id: userId,
    data: novel,
    bookmark_progress: novel.bookmarkProgress ?? null,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'user_id,id' });
  if (error) throw error;
}

export async function deleteCloudNovel(userId: string, id: string, client: SupabaseClient) {
  const { error } = await client.from(novelTable).delete().eq('user_id', userId).eq('id', id);
  if (error) throw error;
}

export async function updateCloudBookmark(userId: string, id: string, progress: number | null, client: SupabaseClient) {
  const { error } = await client.rpc('novert_update_bookmark', {
    novel_owner: userId, novel_id: id, progress,
  });
  if (error) throw error;
}

export async function saveCloudUrlBookmark(userId: string, bookmark: UrlBookmark, client: SupabaseClient) {
  const { error } = await client.from(bookmarkTable).upsert({
    id: bookmark.id, user_id: userId, data: bookmark,
  }, { onConflict: 'user_id,id' });
  if (error) throw error;
}

export async function deleteCloudUrlBookmark(userId: string, id: string, client: SupabaseClient) {
  const { error } = await client.from(bookmarkTable).delete().eq('user_id', userId).eq('id', id);
  if (error) throw error;
}

export type CloudWrite =
  | { kind: 'saveNovel'; novel: SavedNovel }
  | { kind: 'deleteNovel'; id: string }
  | { kind: 'readingPosition'; id: string; progress: number | null }
  | { kind: 'saveUrlBookmark'; bookmark: UrlBookmark }
  | { kind: 'deleteUrlBookmark'; id: string };

export function sendCloudWrite(userId: string, write: CloudWrite, client: SupabaseClient) {
  switch (write.kind) {
    case 'saveNovel': return saveCloudNovel(userId, write.novel, client);
    case 'deleteNovel': return deleteCloudNovel(userId, write.id, client);
    case 'readingPosition': return updateCloudBookmark(userId, write.id, write.progress, client);
    case 'saveUrlBookmark': return saveCloudUrlBookmark(userId, write.bookmark, client);
    case 'deleteUrlBookmark': return deleteCloudUrlBookmark(userId, write.id, client);
  }
}

type ShelfRow<T> = { id: string; user_id: string; data: T; bookmark_progress: number | null };
type Changes<T> = Map<string, T | null>;
type ReceiveChanges<T> = (changes: Changes<T>) => void;

export function watchCloudNovels(
  userId: string, client: SupabaseClient, onChanges: ReceiveChanges<SavedNovel>, onError: () => void,
) {
  return watchShelf(userId, client, novelTable, 'id,user_id,data,bookmark_progress', row => ({
    ...row.data, id: row.id, bookmarkProgress: row.data.bookmarkProgress ?? row.bookmark_progress,
  }), onChanges, onError);
}

export function watchCloudUrlBookmarks(
  userId: string, client: SupabaseClient, onChanges: ReceiveChanges<UrlBookmark>, onError: () => void,
) {
  return watchShelf(userId, client, bookmarkTable, 'id,user_id,data', row => ({
    ...row.data, id: row.id,
  }), onChanges, onError);
}

function watchShelf<T extends { id: string }>(
  userId: string, client: SupabaseClient, table: string, columns: string,
  toItem: (row: ShelfRow<T>) => T, onChanges: ReceiveChanges<T>, onError: () => void,
) {
  let active = true;
  let loading = false;
  let reload = false;
  const known = new Set<string>();
  const pending: Changes<T> = new Map();

  function apply(changes: Changes<T>) {
    for (const [id, novel] of changes) {
      if (novel) known.add(id);
      else known.delete(id);
    }
    onChanges(changes);
  }

  async function load() {
    if (loading) {
      reload = true;
      return;
    }
    loading = true;
    try {
      const changes: Changes<T> = new Map();
      const size = 100;
      for (let offset = 0; active; offset += size) {
        const { data, error } = await client.from(table)
          .select(columns).eq('user_id', userId)
          .order('id').range(offset, offset + size - 1);
        if (error) throw error;
        for (const row of data as unknown as ShelfRow<T>[]) {
          if (row.user_id === userId) changes.set(row.id, toItem(row));
        }
        if (data.length < size) break;
      }
      if (!active) return;
      for (const id of known) {
        if (!changes.has(id)) changes.set(id, null);
      }
      for (const [id, novel] of pending) changes.set(id, novel);
      apply(changes);
    } catch {
      if (active) {
        onError();
        if (pending.size) apply(new Map(pending));
      }
    } finally {
      pending.clear();
      loading = false;
      if (active && reload) {
        reload = false;
        void load();
      }
    }
  }

  void load();
  let channel: RealtimeChannel | undefined;
  try {
    channel = client.channel(`${table}:${userId}:${crypto.randomUUID()}`);
    channel.on<ShelfRow<T>>('postgres_changes', {
      event: '*', schema: 'public', table, filter: `user_id=eq.${userId}`,
    }, payload => {
      if (!active) return;
      const row = payload.eventType === 'DELETE' ? payload.old : payload.new;
      if (!row.id || (payload.eventType !== 'DELETE' && !payload.new.data)) {
        void load();
        return;
      }
      if (row.user_id !== userId) return;
      const novel = payload.eventType === 'DELETE' ? null : toItem(payload.new);
      if (loading) pending.set(row.id, novel);
      else apply(new Map([[row.id, novel]]));
    }).subscribe(status => {
      if (active && status === 'SUBSCRIBED') void load();
    });
  } catch {
    // The initial read also works without Realtime.
  }

  return () => {
    active = false;
    if (channel) void client.removeChannel(channel);
  };
}
