import { Pencil, Plus, Sparkles, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { api, useData, type Me } from '../api';
import { Badge, Confirm, Empty, Loading, Modal, useAction } from '../ui';
export function Knowledge({ me }: { me: Me }) {
  const { data, error, reload } = useData<any>('/api/knowledge'); const [edit, setEdit] = useState<any>(null); const [del, setDel] = useState<any>(null); const [rule, setRule] = useState(''); const { busy, run } = useAction(); const can = me.role !== 'viewer';
  if (!data) return <Loading error={error} retry={reload} />;
  return <>
    <div className="pagehead"><h1>Pravila in znanje</h1><p>Bot odgovarja samo iz podatkov, ki so tukaj vklopljeni.</p>{can && <button className="btn primary" onClick={() => setEdit({ title: '', section: '', body: '', active: true })}><Plus /> Dodaj podatek</button>}</div>
    <div className="cols">
      <section className="card"><header><div><h2>Znanje</h2><p>{data.items.filter((x: any) => x.active).length} od {data.items.length} v uporabi</p></div></header>
        {data.items.length ? <ul className="know">{data.items.map((k: any) => <li key={k.id} className={k.active ? '' : 'off'}><div><h3>{k.title}{k.section && <span> › {k.section}</span>}{!k.active && <Badge>Umaknjeno</Badge>}</h3><p>{k.body}</p></div>{can && <span className="acts"><button className="btn sm" disabled={busy} onClick={() => run(() => api('PUT', `/api/knowledge/${k.id}`, { title: k.title, section: k.section, body: k.body, active: !k.active }).then(reload), k.active ? 'Podatek je umaknjen.' : 'Podatek je znova v uporabi.')}>{k.active ? 'Umakni' : 'Vrni'}</button><button className="icon" aria-label={`Uredi ${k.title}`} onClick={() => setEdit(k)}><Pencil /></button><button className="icon" aria-label={`Izbriši ${k.title}`} onClick={() => setDel(k)}><Trash2 /></button></span>}</li>)}</ul> : <Empty title="Znanje je prazno" text="Dodajte prvi podatek, iz katerega sme bot odgovarjati." />}
      </section>
      <div className="stack">
        <section className="card"><header><h2>Pravila</h2></header><ul className="rules">{data.rules.map((r: any) => <li key={r.id}><label className="switch"><input type="checkbox" checked={r.active} disabled={!can || busy} onChange={() => run(() => api('PUT', `/api/rules/${r.id}`, { active: !r.active }).then(reload))} /><i /><span>{r.body}</span></label>{can && <button className="icon" aria-label="Izbriši pravilo" disabled={busy} onClick={() => run(() => api('DELETE', `/api/rules/${r.id}`).then(reload), 'Pravilo je izbrisano.')}><Trash2 /></button>}</li>)}</ul>
          {can && <form className="inline" onSubmit={async (e) => { e.preventDefault(); if (await run(() => api('POST', '/api/rules', { body: rule }).then(reload), 'Pravilo je dodano.')) setRule(''); }}><input aria-label="Novo pravilo" placeholder="Novo pravilo" required minLength={3} maxLength={500} value={rule} onChange={(e) => setRule(e.target.value)} /><button className="btn" disabled={busy}>Dodaj</button></form>}</section>
        {can && <Lab />}
      </div>
    </div>
    {edit && <Edit item={edit} onClose={() => setEdit(null)} done={reload} />}
    {del && <Confirm title="Izbris podatka" text={`Podatek »${del.title}« bo trajno izbrisan. Če ga želite samo začasno izključiti, uporabite Umakni.`} action="Izbriši" onClose={() => setDel(null)} onYes={() => api('DELETE', `/api/knowledge/${del.id}`).then(reload)} />}
  </>;
}
function Edit({ item, onClose, done }: { item: any; onClose: () => void; done: () => void }) {
  const [f, set] = useState({ title: item.title, section: item.section, body: item.body, active: item.active }); const { busy, run } = useAction();
  return <Modal title={item.id ? 'Uredi podatek' : 'Nov podatek'} onClose={onClose}><form onSubmit={async (e) => { e.preventDefault(); if (await run(() => (item.id ? api('PUT', `/api/knowledge/${item.id}`, f) : api('POST', '/api/knowledge', f)), 'Shranjeno.')) { done(); onClose(); } }}>
    <div className="two"><label>Tema<input required maxLength={120} value={f.title} onChange={(e) => set({ ...f, title: e.target.value })} /></label><label>Razdelek (neobvezno)<input maxLength={120} value={f.section} onChange={(e) => set({ ...f, section: e.target.value })} /></label></div>
    <label>Besedilo<textarea required rows={6} maxLength={3000} value={f.body} onChange={(e) => set({ ...f, body: e.target.value })} /></label><footer><button type="button" className="btn" onClick={onClose}>Prekliči</button><button className="btn primary" disabled={busy}>Shrani</button></footer></form></Modal>;
}
function Lab() {
  const [text, setText] = useState(''); const [kind, setKind] = useState('comment'); const [r, setR] = useState<any>(null); const { busy, run } = useAction();
  return <section className="card"><header><div><h2>Preizkusi odgovor</h2><p>Nič se ne pošlje in ne shrani.</p></div></header><form className="lab" onSubmit={(e) => { e.preventDefault(); setR(null); void run(async () => setR(await api('POST', '/api/lab', { text, kind }))); }}>
    <select aria-label="Vrsta" value={kind} onChange={(e) => setKind(e.target.value)}><option value="comment">Javni komentar</option><option value="dm">Zasebno sporočilo</option></select><textarea aria-label="Vprašanje" rows={3} required minLength={2} maxLength={1000} placeholder="Vpišite vprašanje osebe" value={text} onChange={(e) => setText(e.target.value)} /><button className="btn" disabled={busy}><Sparkles /> {busy ? 'Pripravljam …' : 'Pripravi predlog'}</button></form>
    {r && <div className="result" aria-live="polite"><p>{r.body}</p><small>Zanesljivost {r.confidence} %{r.sources.length ? ` · ${r.sources.map((s: any) => s.title).join(', ')}` : ' · brez vira'}</small>{r.note && <small>{r.note}</small>}</div>}</section>;
}
