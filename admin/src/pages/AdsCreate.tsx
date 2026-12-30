import { CalendarClock, ImagePlus, Pause, Pencil, Play, Plus, RefreshCw, Send, Trash2, Wallet } from 'lucide-react';
import { useRef, useState } from 'react';
import { api, useData, type Me } from '../api';
import { Badge, Confirm, Empty, Loading, Modal, useAction, useToast, when } from '../ui';
import { toJpeg } from './Content';

const LAND: [string, string][] = [['SI', 'Slovenija'], ['HR', 'Hrvaška'], ['AT', 'Avstrija'], ['IT', 'Italija'], ['HU', 'Madžarska']];
const land = (c: string) => LAND.find(([k]) => k === c)?.[1] ?? c;
const local = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
const full = (d: string) => new Date(d).toLocaleString('sl-SI', { weekday: 'short', day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
function stateOf(a: any): [string, any] {
  if (a.state === 'draft') return ['Čaka na potrditev', 'amber'];
  if (a.state === 'publishing') return ['Objavljam', 'blue'];
  if (a.state === 'failed') return ['Ni objavljeno', 'red'];
  if (a.state === 'unknown') return ['Preverite izid', 'red'];
  if (new Date(a.end_at) < new Date()) return ['Končano', 'gray'];
  if (a.paused) return ['Ustavljeno', 'gray'];
  return a.start_at && new Date(a.start_at) > new Date() ? ['Zakazano', 'blue'] : ['Objavljeno', 'green'];
}
export function CreatedAds({ me, changed }: { me: Me; changed: () => void }) {
  const { data, error, reload } = useData<any>('/api/ads/created', 15_000); const [edit, setEdit] = useState<any>(null); const [pub, setPub] = useState<any>(null); const [del, setDel] = useState<any>(null); const [bud, setBud] = useState<any>(null); const { busy, run } = useAction(); const own = me.role === 'owner', can = me.role !== 'viewer';
  const after = async () => { await reload(); changed(); };
  return <section className="card gap"><header><div><h2>Oglasi iz aplikacije</h2><p>Osnutek pripravi urednik, objavo in znesek potrdi lastnik.</p></div>{can && data && <button className="btn primary" disabled={!data.page || !data.currency} onClick={() => setEdit({})}><Plus /> Nov oglas</button>}</header>
    {!data ? <Loading error={error} retry={reload} /> : !data.ads.length ? <Empty title="Ni še oglasov" text={data.page ? 'Pripravite prvega. Do potrditve se ne porabi nič.' : 'Za oglaševanje najprej povežite stran v Nastavitvah.'} />
      : <ul className="ads">{data.ads.map((a: any) => { const [label, tone] = stateOf(a), m = (v: number) => v.toLocaleString('sl-SI', { style: 'currency', currency: a.currency }), openAd = a.state === 'published' && new Date(a.end_at) > new Date(), isDraft = a.state === 'draft' || a.state === 'failed';
        return <li key={a.id}>{a.has_image && <img src={`/api/ads/created/${a.id}/image?${a.version}`} alt="Slika oglasa" />}<div>
          <h3>{a.name} <Badge tone={tone}>{label}</Badge></h3>
          <p>{a.kind === 'post' ? `Objava: ${a.source_post_text || 'brez besedila'}` : a.body}</p>
          <dl><div><dt>Skupaj največ</dt><dd>{m(a.budget)}</dd></div><div><dt>Začetek</dt><dd>{a.start_at ? full(a.start_at) : a.published_at ? full(a.published_at) : 'takoj po potrditvi'}</dd></div><div><dt>Konec</dt><dd>{full(a.end_at)}</dd></div><div><dt>Občinstvo</dt><dd>{a.countries.map(land).join(', ')}, {a.age_min}–{a.age_max === 65 ? '65+' : a.age_max}</dd></div></dl>
          <small>Pripravil: {a.created_by}{a.confirmed_by && ` · potrdil: ${a.confirmed_by}`}</small>
          {a.error && <p className="err">{a.error}</p>}
          {can && <footer>
            {isDraft && own && <button className="btn primary" disabled={busy} onClick={() => setPub(a)}>{a.start_at ? <CalendarClock /> : <Send />} {a.start_at ? 'Potrdi in zakaži' : 'Potrdi in objavi'}</button>}
            {isDraft && <button className="btn" onClick={() => setEdit(a)}><Pencil /> Uredi</button>}
            {isDraft && <button className="btn ghost" onClick={() => setDel(a)}><Trash2 /> Odstrani</button>}
            {a.state === 'unknown' && <button className="btn" disabled={busy} onClick={() => run(() => api('POST', `/api/ads/created/${a.id}/check`).then(after), 'Stanje je preverjeno.')}><RefreshCw /> Preveri pri Meti</button>}
            {openAd && !a.paused && <button className="btn" disabled={busy} onClick={() => run(() => api('POST', `/api/ads/created/${a.id}/pause`).then(after), 'Oglas je ustavljen.')}><Pause /> Ustavi</button>}
            {openAd && a.paused && own && <button className="btn" disabled={busy} onClick={() => run(() => api('POST', `/api/ads/created/${a.id}/resume`).then(after), 'Oglas je znova vključen.')}><Play /> Nadaljuj</button>}
            {openAd && own && <button className="btn" onClick={() => setBud(a)}><Wallet /> Spremeni proračun</button>}
          </footer>}</div></li>; })}</ul>}
    {edit && data && <AdForm ad={edit} data={data} currency={data.currency} onClose={() => setEdit(null)} done={after} />}
    {pub && <Publish ad={pub} onClose={() => setPub(null)} done={after} />}
    {bud && <Budget ad={bud} max={data.max} onClose={() => setBud(null)} done={after} />}
    {del && <Confirm title="Odstrani oglas" text="Osnutek bo trajno izbrisan." action="Odstrani" onClose={() => setDel(null)} onYes={() => api('DELETE', `/api/ads/created/${del.id}`).then(after)} />}
  </section>;
}

function Publish({ ad, onClose, done }: { ad: any; onClose: () => void; done: () => Promise<void> }) {
  const [ok, setOk] = useState(false); const { busy, run } = useAction(); const toast = useToast(); const sum = ad.budget.toLocaleString('sl-SI', { style: 'currency', currency: ad.currency });
  return <Modal title={ad.start_at ? 'Potrdi in zakaži oglas' : 'Potrdi in objavi oglas'} onClose={onClose}>
    <p>Porabljeno bo <strong>največ {sum}</strong> z oglasnega računa.</p>
    <ul className="plain"><li>Začetek: <strong>{ad.start_at ? full(ad.start_at) : 'takoj, ko ga Meta pregleda'}</strong></li><li>Konec: <strong>{full(ad.end_at)}</strong></li><li>Stran: <strong>{ad.page_name}</strong></li><li>Kje: <strong>Facebook{ad.instagram && ' in Instagram'}</strong></li></ul>
    <label className="chk top"><input type="checkbox" checked={ok} onChange={() => setOk(!ok)} /><span>Oglas ni s področja zaposlovanja, nepremičnin, financ, politike ali družbenih vprašanj<small>Za ta področja veljajo pri Meti posebna pravila. Takšen oglas pripravite v Ads Managerju.</small></span></label>
    <footer><button className="btn" disabled={busy} onClick={onClose}>Prekliči</button><button className="btn primary" disabled={!ok || busy} onClick={() => run(async () => { const r = await api('POST', `/api/ads/created/${ad.id}/publish`, { version: ad.version, notSpecial: true }).finally(done); onClose(); if (r.state === 'published') toast(ad.start_at ? `Oglas je zakazan za ${when(ad.start_at)}.` : 'Oglas je objavljen.'); else throw new Error('Objava ni potrjena. Podrobnosti so pri oglasu.'); })}><Send /> {busy ? 'Pošiljam …' : ad.start_at ? 'Zakaži' : 'Objavi'}</button></footer></Modal>;
}
function Budget({ ad, max, onClose, done }: { ad: any; max: number; onClose: () => void; done: () => Promise<void> }) {
  const [v, setV] = useState(String(ad.budget)); const { busy, run } = useAction();
  return <Modal title="Spremeni proračun" onClose={onClose}><form onSubmit={async (e) => { e.preventDefault(); if (await run(() => api('POST', `/api/ads/created/${ad.id}/budget`, { amount: Number(v) }).then(done), 'Proračun je spremenjen.')) onClose(); }}>
    <label>Skupaj največ ({ad.currency})<input type="number" min={1} max={max} step="0.01" required value={v} onChange={(e) => setV(e.target.value)} /></label><p className="hint">Znesek velja za celoten oglas, vključno z že porabljenim.</p>
    <footer><button type="button" className="btn" onClick={onClose}>Prekliči</button><button className="btn primary" disabled={busy}>Potrdi</button></footer></form></Modal>;
}
function AdForm({ ad, data, currency, onClose, done }: { ad: any; data: any; currency: string; onClose: () => void; done: () => Promise<void> }) {
  const last = data.ads[0];
  const [f, setF] = useState({ name: ad.name ?? '', kind: ad.kind ?? 'new', body: ad.body ?? '', headline: ad.headline ?? '', link: ad.link ?? '', postId: ad.source_post_id ?? '', countries: ad.countries ?? ['SI'], ageMin: ad.age_min ?? 25, ageMax: ad.age_max ?? 65, instagram: ad.instagram ?? false, payor: ad.payor ?? last?.payor ?? '', beneficiary: ad.beneficiary ?? last?.beneficiary ?? '', budget: String(ad.budget ?? ''), later: !!ad.start_at, start: local(ad.start_at ? new Date(ad.start_at) : new Date(Date.now() + 86_400_000)), end: local(ad.end_at ? new Date(ad.end_at) : new Date(Date.now() + 8 * 86_400_000)) });
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const [img, setImg] = useState<string | null>(null); const file = useRef<HTMLInputElement>(null); const { busy, run } = useAction(); const posts = useData<any[]>(f.kind === 'post' ? '/api/ads/page-posts' : null);
  const src = img ? `data:image/jpeg;base64,${img}` : ad.has_image ? `/api/ads/created/${ad.id}/image?${ad.version}` : null;
  const from = f.later ? new Date(f.start) : new Date(), end = new Date(f.end), days = Math.round((end.getTime() - from.getTime()) / 86_400_000), b = Number(f.budget);
  const problem = f.kind === 'new' && !src ? 'Dodajte sliko.' : f.kind === 'post' && !f.postId ? 'Izberite objavo.' : !f.countries.length ? 'Izberite vsaj eno državo.' : f.later && from.getTime() < Date.now() + 300_000 ? 'Začetek mora biti v prihodnosti.' : !(end.getTime() - from.getTime() >= 86_400_000 - 120_000) ? 'Oglas mora trajati vsaj 24 ur.' : b > data.max ? `Največ ${data.max} ${currency} na oglas.` : '';
  return <Modal title={ad.id ? 'Uredi oglas' : 'Nov oglas'} onClose={onClose}><form onSubmit={async (e) => { e.preventDefault();
    const body = { name: f.name, kind: f.kind, body: f.body, headline: f.headline, link: f.kind === 'new' ? f.link : null, postId: f.kind === 'post' ? f.postId : null, ...(img ? { image: img } : {}), countries: f.countries, ageMin: Number(f.ageMin), ageMax: Number(f.ageMax), instagram: f.instagram, payor: f.payor, beneficiary: f.beneficiary, budget: b, startAt: f.later ? from.toISOString() : null, endAt: end.toISOString() };
    if (await run(() => (ad.id ? api('PUT', `/api/ads/created/${ad.id}`, body) : api('POST', '/api/ads/created', body)), 'Osnutek oglasa je shranjen.')) { await done(); onClose(); } }}>
    <div className="seg wide" role="group" aria-label="Vrsta oglasa">{[['new', 'Nova vsebina'], ['post', 'Obstoječa objava']].map(([k, l]) => <button type="button" key={k} aria-pressed={f.kind === k} onClick={() => setF({ ...f, kind: k })}>{l}</button>)}</div>
    <label>Ime oglasa (vidite ga samo vi)<input required minLength={2} maxLength={80} value={f.name} onChange={set('name')} /></label>
    {f.kind === 'post' ? <label>Objava{!posts.data ? <Loading error={posts.error} retry={posts.reload} /> : <select required value={f.postId} onChange={set('postId')}><option value="">Izberite …</option>{posts.data.map((p) => <option key={p.id} value={p.id}>{when(p.at)} · {(p.text || 'brez besedila').slice(0, 60)}</option>)}</select>}</label> : <>
      <label>Besedilo<textarea rows={4} required maxLength={2000} value={f.body} onChange={set('body')} /></label>
      <label>Naslov<input required maxLength={100} value={f.headline} onChange={set('headline')} /></label>
      <label>Povezava<input type="url" required pattern="https://.*" placeholder="https://" value={f.link} onChange={set('link')} /></label>
      {src && <img className="preview" src={src} alt="Predogled slike" />}
      <div className="acts"><button type="button" className="btn sm" onClick={() => file.current?.click()}><ImagePlus /> {src ? 'Zamenjaj sliko' : 'Dodaj sliko'}</button><input ref={file} type="file" accept="image/*" hidden onChange={(e) => { const x = e.target.files?.[0]; e.target.value = ''; if (x) void run(async () => setImg((await toJpeg(x)).b64)); }} /></div></>}
    <fieldset><legend>Države</legend>{LAND.map(([k, l]) => <label key={k} className="chk"><input type="checkbox" checked={f.countries.includes(k)} onChange={() => setF({ ...f, countries: f.countries.includes(k) ? f.countries.filter((x: string) => x !== k) : [...f.countries, k] })} /> {l}</label>)}</fieldset>
    <div className="two"><label>Starost od<input type="number" min={18} max={65} required value={f.ageMin} onChange={set('ageMin')} /></label><label>do (65 = 65+)<input type="number" min={18} max={65} required value={f.ageMax} onChange={set('ageMax')} /></label></div>
    {data.ig && <label className="chk"><input type="checkbox" checked={f.instagram} onChange={set('instagram')} /> Prikaži tudi na Instagramu</label>}
    <label>Skupni proračun ({currency})<input type="number" min={1} max={data.max} step="0.01" required value={f.budget} onChange={set('budget')} /></label>{b > 0 && days > 0 && <small className="counter">približno {(b / days).toLocaleString('sl-SI', { style: 'currency', currency })} na dan, {days} dni</small>}
    <fieldset><legend>Začetek</legend><label className="chk"><input type="radio" name="start" checked={!f.later} onChange={() => setF({ ...f, later: false })} /> Takoj po potrditvi</label><label className="chk"><input type="radio" name="start" checked={f.later} onChange={() => setF({ ...f, later: true })} /> Ob izbranem času</label></fieldset>
    <div className="two">{f.later && <label>Začetek<input type="datetime-local" required value={f.start} onChange={set('start')} /></label>}<label>Konec<input type="datetime-local" required value={f.end} onChange={set('end')} /></label></div>
    <div className="two"><label>Oglas plača<input required minLength={2} maxLength={200} value={f.payor} onChange={set('payor')} /></label><label>Oglašuje se za<input required minLength={2} maxLength={200} value={f.beneficiary} onChange={set('beneficiary')} /></label></div><p className="foot0">Plačnika in naročnika zahteva EU in sta javno vidna pri oglasu.</p>
    {problem && <p className="hint">{problem}</p>}
    <footer><button type="button" className="btn" onClick={onClose}>Prekliči</button><button className="btn primary" disabled={busy || !!problem}>Shrani osnutek</button></footer></form></Modal>;
}
