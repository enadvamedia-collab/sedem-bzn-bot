import { useCallback, useEffect, useRef, useState } from 'react';
export interface Me { name: string; username: string; role: 'viewer' | 'editor' | 'owner'; csrf: string }
let csrf = '';
export const setCsrf = (t: string) => { csrf = t; };
export const onLoggedOut = { fn: () => {} };
export async function api<T = any>(method: string, url: string, body?: unknown): Promise<T> {
  let res: Response;
  try { res = await fetch(url, { method, headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(method !== 'GET' ? { 'x-csrf-token': csrf } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }); }
  catch { throw new Error('Ni povezave s strežnikom. Preverite internet in poskusite znova.'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { if (res.status === 401 && url !== '/api/login') onLoggedOut.fn(); throw new Error(data.error ?? 'Prišlo je do napake.'); }
  return data;
}
/** Bere podatke in jih osvežuje; pozen odgovor starega naslova ne prepiše novega. */
export function useData<T = any>(url: string | null, everyMs = 0) {
  const [state, set] = useState<{ url: string | null; data: T | null; error: string }>({ url: null, data: null, error: '' });
  const cur = useRef(url); cur.current = url;
  const load = useCallback(async () => {
    if (!url) return;
    try { const data = await api<T>('GET', url); if (cur.current === url) set({ url, data, error: '' }); }
    catch (e) { if (cur.current === url) set((s) => ({ url, data: s.url === url ? s.data : null, error: (e as Error).message })); }
  }, [url]);
  useEffect(() => { void load(); if (!everyMs) return; const t = setInterval(() => { if (!document.hidden) void load(); }, everyMs); return () => clearInterval(t); }, [load, everyMs]);
  return { data: state.url === url ? state.data : null, error: state.url === url ? state.error : '', reload: load };
}
