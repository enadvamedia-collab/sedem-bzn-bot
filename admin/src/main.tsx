import '@fontsource-variable/manrope';
import { BarChart3, BookOpen, ChevronRight, Home as HomeIcon, ListChecks, LogOut, Menu, MessageCircle, PenLine, Radar, Settings as Cog } from 'lucide-react';
import { StrictMode, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { api, onLoggedOut, setCsrf, useData, type Me } from './api';
import { Ads } from './pages/Ads';
import { Content } from './pages/Content';
import { Home } from './pages/Home';
import { Inbox } from './pages/Inbox';
import { Knowledge } from './pages/Knowledge';
import { Log } from './pages/Log';
import { Login } from './pages/Login';
import { Mentions } from './pages/Mentions';
import { Settings } from './pages/Settings';
import './styles.css';
import { Avatar, Logo, Toast } from './ui';

const NAV = [
  { key: 'domov', label: 'Domov', icon: HomeIcon },
  { key: 'sporocila', label: 'Comment Bot', icon: MessageCircle },
  { key: 'znanje', label: 'Pravila in znanje', icon: BookOpen, sub: true },
  { key: 'objave', label: 'Content Bot', icon: PenLine },
  { key: 'oglasi', label: 'Ads Bot', icon: BarChart3 },
  { key: 'omembe', label: 'Javne omembe', icon: Radar },
  { key: 'dnevnik', label: 'Dnevnik aktivnosti', icon: ListChecks },
  { key: 'nastavitve', label: 'Nastavitve', icon: Cog, owner: true }
];
export const ROLE = { owner: 'Lastnik', editor: 'Urednik', viewer: 'Bralec' };
const readRoute = () => location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);

function Shell({ me, brand, mode, logout }: { me: Me; brand: string; mode: string; logout: () => void }) {
  const [route, setRoute] = useState(readRoute); const [open, setOpen] = useState(false);
  const { data: sum, error, reload } = useData('/api/summary', 15_000);
  useEffect(() => { const f = () => { setRoute(readRoute()); setOpen(false); }; addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); }, []);
  const page = NAV.find((n) => n.key === route[0] && (!n.owner || me.role === 'owner')) ?? NAV[0]!;
  useEffect(() => { document.title = `${page.label} · ${brand}`; }, [page.label, brand]);
  return <div className="shell">
    <aside className={open ? 'open' : ''}>
      <a className="brand" href="#/domov" aria-label="Domov"><Logo brand={brand} /></a>
      <nav aria-label="Glavni meni">{NAV.filter((n) => !n.owner || me.role === 'owner').map((n) => <a key={n.key} href={`#/${n.key}`} className={n.sub ? 'sub' : undefined} aria-current={n.key === page.key ? 'page' : undefined}><n.icon />{n.label}{n.key === 'sporocila' && sum?.waiting > 0 && <span className="count" aria-label={`${sum.waiting} čaka na odgovor`}>{sum.waiting}</span>}</a>)}</nav>
      <div className="me"><Avatar name={me.name} /><div><strong>{me.name}</strong><small>{ROLE[me.role]}</small></div><button className="icon" aria-label="Odjava" title="Odjava" onClick={logout}><LogOut /></button></div>
    </aside>
    {open && <button className="scrim" aria-label="Zapri meni" onClick={() => setOpen(false)} />}
    <div className="body">
      <header className="top"><button className="icon burger" aria-label="Odpri meni" aria-expanded={open} onClick={() => setOpen(true)}><Menu /></button><div className="crumbs"><span>{brand}</span><ChevronRight /><strong>{page.label}</strong></div>{mode === 'demo' && <span className="demo">Demo · izmišljeni podatki</span>}</header>
      <main className={page.key === 'sporocila' ? 'wide' : ''}>
        {page.key === 'domov' && <Home sum={sum} error={error} reload={reload} brand={brand} />}
        {page.key === 'sporocila' && <Inbox id={route[1]} me={me} demo={mode === 'demo'} changed={reload} />}
        {page.key === 'znanje' && <Knowledge me={me} />}
        {page.key === 'objave' && <Content me={me} changed={reload} />}
        {page.key === 'oglasi' && <Ads me={me} />}
        {page.key === 'omembe' && <Mentions me={me} changed={reload} />}
        {page.key === 'dnevnik' && <Log />}
        {page.key === 'nastavitve' && <Settings step={route[1]} me={me} changed={reload} />}
      </main>
    </div>
  </div>;
}

function App() {
  const [s, setS] = useState<{ brand: string; mode: string; user: Me | null } | null>(null); const [fail, setFail] = useState('');
  const [toast, setToast] = useState<{ text: string; bad: boolean; n: number } | null>(null);
  const load = useCallback(() => { setFail(''); api('GET', '/api/me').then((r) => { setCsrf(r.user?.csrf ?? ''); setS(r); }).catch((e) => setFail(e.message)); }, []);
  useEffect(() => { load(); onLoggedOut.fn = () => setS((x) => (x ? { ...x, user: null } : x)); }, [load]);
  const show = useCallback((text: string, bad = false) => setToast({ text, bad, n: Date.now() }), []);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), toast.bad ? 7000 : 3500); return () => clearTimeout(t); }, [toast]);
  if (!s) return <div className="empty full">{fail ? <><p>{fail}</p><button className="btn" onClick={load}>Poskusi znova</button></> : 'Nalagam …'}</div>;
  return <Toast.Provider value={show}>
    {s.user ? <Shell me={s.user} brand={s.brand} mode={s.mode} logout={() => { api('POST', '/api/logout').catch(() => {}).finally(() => setS({ ...s, user: null })); }} />
      : <Login brand={s.brand} demo={s.mode === 'demo'} done={(user) => { setCsrf(user.csrf); setS({ ...s, user }); }} />}
    <div className="toasts" role="status" aria-live="polite">{toast && <div key={toast.n} className={toast.bad ? 'bad' : ''}>{toast.text}</div>}</div>
  </Toast.Provider>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
