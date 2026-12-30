import { AlertTriangle, ArrowLeft, Check, ExternalLink, FileText, MoreHorizontal, Paperclip, Pencil, Plus, RefreshCw, Search, Send, Sparkles, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, useData, type Me } from '../api';
import { ago, Avatar, Badge, Confirm, Empty, Loading, Modal, PlatformIcon, useAction, useToast, when, who } from '../ui';

const STATUS: Record<string, [string, any]> = { waiting: ['Čaka na odgovor', 'amber'], answered: ['Odgovorjeno', 'green'], closed: ['Zaključeno', 'gray'] };
const TABS = [['all', 'Vsa'], ['waiting', 'Za odgovor'], ['answered', 'Zaključena']] as const;

export function Inbox({ id, me, demo, changed }: { id?: string; me: Me; demo: boolean; changed: () => void }) {
  const [tab, setTab] = useState<string>('all'); const [text, setText] = useState(''); const [search, setSearch] = useState(''); const [sim, setSim] = useState(false); const { busy, run } = useAction(); const toast = useToast();
  useEffect(() => { const t = setTimeout(() => setSearch(text), 250); return () => clearTimeout(t); }, [text]);
  const list = useData<any[]>(`/api/conversations?status=${tab}&search=${encodeURIComponent(search)}`, 8000);
  const refresh = () => { void list.reload(); changed(); };
  return <>
    <div className="pagehead"><h1>Sporočila</h1><p>Predlog pripravi bot, pošljete ga vi.</p>{me.role !== 'viewer' && <button className="btn" disabled={busy} onClick={() => run(async () => { const r = await api('POST', '/api/comments/sync'); refresh(); toast(r.errors.length ? r.errors.join(' ') : r.added ? `Novih komentarjev: ${r.added}.` : 'Ni novih komentarjev.', r.errors.length > 0); })}><RefreshCw /> {busy ? 'Preverjam …' : 'Preveri komentarje'}</button>}{demo && me.role !== 'viewer' && <button className="btn" onClick={() => setSim(true)}><Plus /> Testno sporočilo</button>}</div>
    <div className={`inbox${id ? ' has' : ''}`}>
      <section className="list" aria-label="Pogovori">
        <div className="seg" role="group" aria-label="Prikaz">{TABS.map(([k, l]) => <button key={k} aria-pressed={tab === k} onClick={() => setTab(k)}>{l}</button>)}</div>
        <label className="search"><Search /><input type="search" placeholder="Išči po imenu ali besedilu" aria-label="Išči" value={text} onChange={(e) => setText(e.target.value)} /></label>
        {!list.data ? <Loading error={list.error} retry={list.reload} /> : !list.data.length ? <Empty title={search ? 'Ni zadetkov' : 'Ni sporočil'} text={search ? 'Poskusite z drugo besedo.' : tab === 'waiting' ? 'Vsa sporočila imajo odgovor.' : 'Novi komentarji in sporočila se pokažejo tukaj.'} />
          : <ul>{list.data.map((c) => <li key={c.id}><a href={`#/sporocila/${c.id}`} aria-current={c.id === id ? 'true' : undefined}><Avatar name={who(c)} url={c.avatar_url} platform={c.platform} /><div><span className="row"><strong>{who(c)}</strong><time>{ago(c.last_message_at)}</time></span><p>{c.last_direction === 'out' && 'Vi: '}{c.last_body || (c.last_attachment ? 'Priponka' : 'Izbrisano sporočilo')}</p><Badge tone={STATUS[c.status]![1]}>{STATUS[c.status]![0]}</Badge></div></a></li>)}</ul>}
      </section>
      {id ? <Thread key={id} id={id} me={me} changed={refresh} /> : <section className="thread none"><Empty title="Izberite pogovor" text="Na levi izberite komentar ali sporočilo." /></section>}
    </div>
    {sim && <Simulate onClose={() => setSim(false)} done={refresh} />}
  </>;
}

function Thread({ id, me, changed }: { id: string; me: Me; changed: () => void }) {
  const { data: c, error, reload } = useData<any>(`/api/conversations/${id}`, 6000);
  const [text, setText] = useState(''); const [menu, setMenu] = useState(false); const [erase, setErase] = useState<any>(null);
  const reqId = useRef(crypto.randomUUID()); const end = useRef<HTMLDivElement>(null); const box = useRef<HTMLTextAreaElement>(null); const { busy, run } = useAction();
  const count = c?.messages.length ?? 0;
  useEffect(() => { end.current?.scrollIntoView({ block: 'nearest' }); }, [count]);
  useEffect(() => { if (box.current) { box.current.style.height = 'auto'; box.current.style.height = `${Math.min(box.current.scrollHeight + 2, 200)}px`; } }, [text]);
  if (!c) return <section className="thread none"><Loading error={error} retry={reload} /></section>;
  const can = me.role !== 'viewer', person = [...c.messages].reverse().find((m: any) => m.contact_id), name = who({ ...person, platform: c.platform });
  const expired = c.windowEnds && new Date(c.windowEnds) < new Date(), unknown = c.messages.find((m: any) => m.state === 'unknown'), answerable = c.messages.some((m: any) => m.direction === 'in' && !m.deleted);
  const after = async () => { await reload(); changed(); };
  const post = (body: string) => run(async () => {
    const { state } = await api('POST', `/api/conversations/${id}/send`, { text: body, requestId: reqId.current });
    // Nov ključ šele po jasnem odgovoru strežnika: ponovljen klik ob prekinitvi ne pošlje dvakrat.
    reqId.current = crypto.randomUUID(); await after();
    if (state === 'failed') throw new Error('Odgovor ni bil poslan. Razlog je zapisan pri sporočilu.');
    setText(''); if (state === 'unknown') throw new Error('Ne vemo, ali je bil odgovor poslan. Preverite ga na omrežju.');
  }, 'Odgovor je poslan.');
  const people = [...new Map(c.messages.filter((m: any) => m.contact_id).map((m: any) => [m.contact_id, m])).values()] as any[];
  return <section className="thread" aria-label={`Pogovor: ${name}`}>
    <header><a className="icon back" href="#/sporocila" aria-label="Nazaj na seznam"><ArrowLeft /></a><Avatar name={name} url={person?.avatar_url} platform={c.platform} /><div><h2>{name}</h2><p>{c.kind === 'dm' ? 'Zasebno sporočilo' : 'Javni komentar'} · {c.platform === 'facebook' ? 'Facebook' : 'Instagram'}</p></div>
      {c.post_url && /^https:\/\//.test(c.post_url) && <a className="btn sm" href={c.post_url} target="_blank" rel="noreferrer"><ExternalLink /> Odpri objavo</a>}
      {can && <div className="menuwrap" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setMenu(false); }}><button className="icon" aria-label="Več možnosti" aria-expanded={menu} onClick={() => setMenu(!menu)}><MoreHorizontal /></button>
        {menu && <div className="menu">{c.status === 'waiting' ? <button onClick={() => { setMenu(false); void run(() => api('POST', `/api/conversations/${id}/status`, { status: 'closed' }).then(after), 'Pogovor je zaključen.'); }}>Zaključi brez odgovora</button> : <button onClick={() => { setMenu(false); void run(() => api('POST', `/api/conversations/${id}/status`, { status: 'waiting' }).then(after), 'Pogovor je znova odprt.'); }}>Znova odpri</button>}
          {me.role === 'owner' && people.map((p) => <button key={p.contact_id} className="red" onClick={() => { setMenu(false); setErase(p); }}>Izbriši podatke: {who({ ...p, platform: c.platform })}</button>)}</div>}</div>}
    </header>
    <div className="scroll">
      {c.kind === 'comment' && c.post_text && <div className="postref"><PlatformIcon p={c.platform} /><div><small>Objava · {c.page_name}</small><p>{c.post_text}</p></div></div>}
      {c.messages.map((m: any) => <article key={m.id} className={`msg ${m.direction}`}>
        <small>{m.direction === 'in' ? who({ ...m, platform: c.platform }) : m.sent_by ?? c.page_name} · {when(m.created_at)}</small>
        <div className="bubble">{m.deleted ? <i>Sporočilo je bilo izbrisano.</i> : m.body}{m.has_attachment && <span className="att"><Paperclip /> Priponka je vidna na omrežju</span>}</div>
        {m.state === 'sending' && <small>Pošiljam …</small>}{m.state === 'sent' && m.sent_by && <small className="ok"><Check /> Poslano</small>}
        {m.state === 'failed' && <small className="err"><AlertTriangle /> Ni poslano. {m.error}</small>}
        {m.state === 'unknown' && <div className="warn"><strong>Ne vemo, ali je bil odgovor poslan.</strong><p>Odprite pogovor na omrežju in preverite, preden pošljete znova.</p>{can && <span><button className="btn sm" disabled={busy} onClick={() => run(() => api('POST', `/api/messages/${m.id}/resolve`, { sent: true }).then(after))}>Je poslano</button><button className="btn sm" disabled={busy} onClick={() => run(() => api('POST', `/api/messages/${m.id}/resolve`, { sent: false }).then(after))}>Ni poslano</button></span>}</div>}
      </article>)}
      {c.suggestion && c.status === 'waiting' && !unknown && <div className="suggest">
        <header><Sparkles /><strong>Predlog odgovora čaka na vas</strong><span className={`conf ${c.suggestion.confidence >= 70 ? 'hi' : c.suggestion.confidence >= 45 ? 'mid' : 'lo'}`} title="Ocena, kako dobro znanje pokriva vprašanje">Zanesljivost <i><b style={{ width: `${c.suggestion.confidence}%` }} /></i> {c.suggestion.confidence} %</span></header>
        {c.suggestion.note && <p className="note">{c.suggestion.note}</p>}
        <div className="draft">{c.suggestion.body}</div>
        {c.suggestion.sources.length > 0 && <div className="sources"><small><FileText /> Viri odgovora</small>{c.suggestion.sources.map((s: any) => <p key={s.id}><strong>{s.title}{s.section && ` › ${s.section}`}</strong><span>{s.excerpt}</span></p>)}</div>}
        {can && <footer><button className="btn primary" disabled={busy || expired} onClick={() => post(c.suggestion.body)}><Send /> Odobri in pošlji</button><button className="btn" onClick={() => { setText(c.suggestion.body); setTimeout(() => box.current?.focus()); }}><Pencil /> Uredi</button><button className="btn ghost" disabled={busy} onClick={() => run(() => api('POST', `/api/conversations/${id}/suggest`).then(reload), 'Nov predlog je pripravljen.')}><RefreshCw /> Nov predlog</button><button className="btn ghost end" disabled={busy} onClick={() => run(() => api('POST', `/api/conversations/${id}/dismiss`).then(reload))}><X /> Zavrni</button></footer>}
      </div>}
      {!c.suggestion && c.status === 'waiting' && can && !unknown && <button className="btn sm mid" disabled={busy} onClick={() => run(() => api('POST', `/api/conversations/${id}/suggest`).then(reload), 'Predlog je pripravljen.')}><Sparkles /> Pripravi predlog</button>}
      <div ref={end} />
    </div>
    {can && answerable && (expired ? <p className="closed">Od zadnjega sporočila je minilo več kot 24 ur, zato Meta odgovora ne dovoli.</p> : unknown ? <p className="closed">Najprej preverite prejšnji odgovor.</p>
      : <form className="compose" onSubmit={(e) => { e.preventDefault(); void post(text); }}><textarea ref={box} rows={1} aria-label="Odgovor" placeholder="Napišite odgovor …" maxLength={c.maxLength} value={text} onChange={(e) => setText(e.target.value)} /><button className="btn primary" disabled={busy || !text.trim()}><Send /> Pošlji</button></form>)}
    {erase && <Confirm title="Izbris podatkov osebe" text={`Trajno bodo izbrisana vsa sporočila, ki jih je poslala oseba ${who({ ...erase, platform: c.platform })}, odgovori nanje in njen profil. Tega ni mogoče razveljaviti. Vsebina na Facebooku in Instagramu ostane.`} action="Trajno izbriši" onClose={() => setErase(null)} onYes={async () => { await api('DELETE', `/api/contacts/${erase.contact_id}`); location.hash = '#/sporocila'; changed(); }} />}
  </section>;
}

function Simulate({ onClose, done }: { onClose: () => void; done: () => void }) {
  const [f, set] = useState({ platform: 'facebook', kind: 'comment', name: 'Sara Mlakar', text: 'Ali moram za oddajo vloge imeti gradbeno dovoljenje?' }); const { busy, run } = useAction();
  return <Modal title="Testno sporočilo" onClose={onClose}><form onSubmit={async (e) => { e.preventDefault(); if (await run(() => api('POST', '/api/demo/incoming', f), 'Testno sporočilo je prispelo.')) { done(); onClose(); } }}>
    <p>Izmišljeno sporočilo gre po isti poti kot pravo. Meti se nič ne pošlje.</p>
    <div className="two"><label>Omrežje<select value={f.platform} onChange={(e) => set({ ...f, platform: e.target.value })}><option value="facebook">Facebook</option><option value="instagram">Instagram</option></select></label><label>Vrsta<select value={f.kind} onChange={(e) => set({ ...f, kind: e.target.value })}><option value="comment">Komentar</option><option value="dm">Zasebno sporočilo</option></select></label></div>
    <label>Ime osebe<input required maxLength={60} value={f.name} onChange={(e) => set({ ...f, name: e.target.value })} /></label><label>Besedilo<textarea required rows={3} maxLength={1000} value={f.text} onChange={(e) => set({ ...f, text: e.target.value })} /></label>
    <footer><button type="button" className="btn" onClick={onClose}>Prekliči</button><button className="btn primary" disabled={busy}>Pošlji v bota</button></footer></form></Modal>;
}
