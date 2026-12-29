import { useCallback, useEffect, useState } from 'react';
import { api, type Page } from './api.ts';

/** Lista paginada por cursor. Trocar o caminho reinicia a lista e descarta respostas antigas. */
export function usePages<T>(path: string) {
  const [state, setState] = useState<{ path: string; items: T[]; next: number | null; loading: boolean; error: unknown }>({
    path, items: [], next: null, loading: true, error: null,
  });
  const [attempt, setAttempt] = useState(0);
  const load = useCallback(
    async (cursor: number | null, signal?: AbortSignal) => {
      setState((s) => ({ ...s, path, items: cursor ? s.items : [], loading: true, error: null }));
      try {
        const url = cursor ? `${path}${path.includes('?') ? '&' : '?'}cursor=${cursor}` : path;
        const page = await api<Page<T>>(url, signal ? { signal } : {});
        setState((s) => (s.path === path ? { path, items: cursor ? [...s.items, ...page.items] : page.items, next: page.nextCursor, loading: false, error: null } : s));
      } catch (error) {
        if (!signal?.aborted) setState((s) => (s.path === path ? { ...s, loading: false, error } : s));
      }
    },
    [path],
  );
  useEffect(() => {
    const ctrl = new AbortController();
    void load(null, ctrl.signal);
    return () => ctrl.abort();
  }, [load, attempt]);
  return { ...state, more: () => load(state.next), reload: () => setAttempt((n) => n + 1) };
}
