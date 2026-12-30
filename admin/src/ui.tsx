import { Facebook, Instagram, X } from 'lucide-react';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

export const Toast = createContext<(text: string, bad?: boolean) => void>(() => {});
export const useToast = () => useContext(Toast);
export function useAction() {
  const [busy, setBusy] = useState(false); const toast = useToast();
  const run = async (fn: () => Promise<unknown>, ok?: string) => { setBusy(true); try { await fn(); if (ok) toast(ok); return true; } catch (e) { toast((e as Error).message, true); return false; } finally { setBusy(false); } };
  return { busy, run };
}
export function Logo({ brand, light }: { brand: string; light?: boolean }) {
  const name = brand.replace(/\s*bot$/i, '');
  return <span className={`logo${light ? ' light' : ''}`}><i aria-hidden><b /><b /><b /></i><span>{name}</span>{name !== brand && <em>Bot</em>}</span>;
}
export const Badge = ({ tone = 'gray', children }: { tone?: 'gray' | 'amber' | 'green' | 'red' | 'blue'; children: ReactNode }) => <span className={`badge ${tone}`}>{children}</span>;
export const PlatformIcon = ({ p }: { p: string }) => (p === 'facebook' ? <Facebook aria-label="Facebook" className="pf fb" /> : <Instagram aria-label="Instagram" className="pf ig" />);
const TONES = ['#dfe3fb', '#dcf0dc', '#fbe6e0', '#fdf0d3', '#e3eef8'];
export function Avatar({ name, url, platform }: { name: string; url?: string | null; platform?: string }) {
  const [bad, setBad] = useState(false);
  const ini = name.split(/[\s._]+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';
  const tone = TONES[[...name].reduce((n, c) => n + c.charCodeAt(0), 0) % TONES.length];
  return <span className="avatar" style={{ background: tone }}>{url && !bad ? <img src={url} alt="" referrerPolicy="no-referrer" onError={() => setBad(true)} /> : ini}{platform && <PlatformIcon p={platform} />}</span>;
}
export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current!; d.showModal(); return () => d.close(); }, []);
  return <dialog ref={ref} aria-label={title} onCancel={(e) => { e.preventDefault(); onClose(); }} onMouseDown={(e) => { if (e.target === ref.current) onClose(); }}><div className="modal"><header><h2>{title}</h2><button className="icon" aria-label="Zapri" onClick={onClose}><X /></button></header>{children}</div></dialog>;
}
export function Confirm({ title, text, action, onYes, onClose }: { title: string; text: string; action: string; onYes: () => Promise<unknown>; onClose: () => void }) {
  const { busy, run } = useAction();
  return <Modal title={title} onClose={onClose}><p>{text}</p><footer><button className="btn" onClick={onClose}>Prekliči</button><button className="btn danger" disabled={busy} onClick={async () => { if (await run(onYes)) onClose(); }}>{action}</button></footer></Modal>;
}
export const Empty = ({ title, text, children }: { title: string; text: string; children?: ReactNode }) => <div className="empty"><strong>{title}</strong><p>{text}</p>{children}</div>;
export const Loading = ({ error, retry }: { error: string; retry: () => void }) => (error ? <Empty title="Podatkov ni bilo mogoče naložiti" text={error}><button className="btn" onClick={retry}>Poskusi znova</button></Empty> : <div className="empty" aria-busy="true">Nalagam …</div>);
export function ago(d: string) {
  const m = Math.floor((Date.now() - new Date(d).getTime()) / 60000);
  return m < 1 ? 'zdaj' : m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h` : new Date(d).toLocaleDateString('sl-SI', { day: 'numeric', month: 'numeric', ...(m > 300 * 1440 ? { year: 'numeric' } : {}) });
}
export const when = (d: string) => new Date(d).toLocaleString('sl-SI', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });
export const who = (c: { name?: string | null; username?: string | null; platform?: string }) => c.name || c.username || (c.platform === 'instagram' ? 'Uporabnik Instagrama' : 'Uporabnik Facebooka');
