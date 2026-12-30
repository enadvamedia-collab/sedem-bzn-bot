import { CalendarClock, CalendarX, Check, ExternalLink, ImagePlus, Pencil, Plus, RefreshCw, Send, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, useData, type Me } from '../api';
import { Badge, Confirm, Empty, Loading, Modal, PlatformIcon, useAction, useToast, when } from '../ui';

const STATE: Record<string, [string, any]> = { draft: ['Čaka na potrditev', 'amber'], approved: ['Potrjeno', 'blue'], publishing: ['Objavljam', 'blue'], published: ['Objavljeno', 'green'], failed: ['Ni objavljeno', 'red'], unknown: ['Preverite izid', 'red'] };
const NET: Record<string, string> = { facebook: 'Facebook', instagram: 'Instagram' };
const METRIC: [string, string][] = [['reach', 'Doseg'], ['views', 'Ogledi'], ['reactions', 'Odzivi'], ['comments', 'Komentarji'], ['shares', 'Delitve']];

const local = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
const full = (d: string) => new Date(d).toLocaleString('sl-SI', { weekday: 'long', day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });

/** Meta sprejema JPEG; pretvorba v brskalniku odstrani tudi podatke o lokaciji v fotografiji. */
async function toJpeg(file: File): Promise<{ b64: string; ratio: number }> {
  const img = await createImageBitmap(file).catch(() => { throw new Error('Te slike ni mogoče odpreti. Uporabite JPG ali PNG.'); });
  const k = Math.min(1, 1440 / Math.max(img.width, img.height)), c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  const g = c.getContext('2d')!; g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
  return { b64: c.toDataURL('image/jpeg', 0.9).split(',')[1]!, ratio: img.width / img.height };
}

export function Content({ me, changed }: { me: Me; changed: () => void }) {
  const { data, error, reload } = useData<any>('/api/posts', 10_000); const [edit, setEdit] = useState<any>(null); const [pub, setPub] = useState<any>(null); const [del, setDel] = useState<any>(null); const { busy, run } = useAction(); const toast = useToast(); const can = me.role !== 'viewer';
  if (!data) return <Loading error={error} retry={reload} />;
  const after = async () => { await reload(); changed(); };
  const live = data.posts.some((p: any) => p.targets.some((t: any) => t.state === 'published'));
  return <><div className="pagehead"><h1>Content Bot</h1><p>Osnutek mora nekdo potrditi, nato ga objavite takoj ali ob izbranem času.</p>{can && live && <button className="btn" disabled={busy} onClick={() => run(() => api('POST', '/api/posts/metrics').then(after), 'Statistika je osvežena.')}><RefreshCw /> Osveži statistiko</button>}{can && <button className="btn primary" disabled={!data.connected} onClick={() => setEdit({ body: '', networks: ['facebook'] })}><Plus /> Nova objava</button>}</div>
    {!data.connected ? <section className="card"><Empty title="Stran še ni povezana" text="Za objavljanje najprej povežite stran na Facebooku.">{me.role === 'owner' && <a className="btn" href="#/nastavitve">Odpri nastavitve</a>}</Empty></section>
      : !data.posts.length ? <section className="card"><Empty title="Ni še objav" text="Ustvarite prvi osnutek za Facebook ali Instagram." /></section>
      : <div className="posts">{data.posts.map((p: any) => {
        const started = p.targets.filter((t: any) => t.state !== 'failed'), left = p.networks.filter((n: string) => !started.some((t: any) => t.platform === n)), locked = started.length > 0, waits = p.publish_at && !p.targets.length, plan = waits && p.status === 'approved' && !p.late;
        return <article className="card post" key={p.id}>
          {p.has_image && <img src={`/api/posts/${p.id}/image?${p.image_key}`} alt="Slika objave" />}
          <div className="postbody"><header><span className="nets">{p.networks.map((n: string) => <PlatformIcon key={n} p={n} />)}</span>{!p.targets.length && <Badge tone={plan ? 'blue' : STATE[p.status]![1]}>{plan ? 'Zakazano' : STATE[p.status]![0]}</Badge>}<small>{p.created_by} · {when(p.created_at)}</small></header>
            <p className="posttext">{p.body || <i>Brez besedila</i>}</p>
            {waits && <p className={`plan${p.late ? ' late' : ''}`}><CalendarClock /> {p.late ? `Termin ${full(p.publish_at)} je zamujen. Izberite nov čas ali objavite zdaj.` : plan ? `Objavi se samodejno: ${full(p.publish_at)}` : `Predviden čas: ${full(p.publish_at)}. Objavi se šele po potrditvi.`}</p>}
            {p.targets.map((t: any) => <div className="target" key={t.platform}><div><strong>{NET[t.platform]}</strong> <Badge tone={STATE[t.state]![1]}>{STATE[t.state]![0]}</Badge>{t.published_at && <small> {when(t.published_at)}</small>}{t.url && /^https:\/\//.test(t.url) && <a href={t.url} target="_blank" rel="noreferrer"><ExternalLink /> Odpri</a>}</div>
              {t.error && <small className="err">{t.error}</small>}
              {t.state === 'unknown' && <div className="warn"><p>Preverite na omrežju, ali je objava vidna, preden poskusite znova.</p>{can && <span>{[true, false].map((v) => <button key={String(v)} className="btn sm" disabled={busy} onClick={() => run(() => api('POST', `/api/posts/${p.id}/resolve`, { platform: t.platform, published: v }).then(after))}>{v ? 'Je objavljeno' : 'Ni objavljeno'}</button>)}</span>}</div>}
              {t.state === 'published' && (t.metrics ? <dl className="metrics">{METRIC.map(([k, l]) => <div key={k}><dt>{l}</dt><dd title={t.metrics[k] === null ? 'Meta podatka ni vrnila' : undefined}>{t.metrics[k]?.toLocaleString('sl-SI') ?? '–'}</dd></div>)}</dl> : <small>Statistike še ni. Prve številke so na voljo nekaj časa po objavi.</small>)}
            </div>)}
            {can && <footer>{!locked && p.status === 'draft' && <button className="btn primary" disabled={busy} onClick={() => run(() => api('POST', `/api/posts/${p.id}/approve`).then(after), p.publish_at ? `Objava je zakazana za ${when(p.publish_at)}.` : 'Objava je potrjena.')}>{p.publish_at ? <CalendarClock /> : <Check />} {p.publish_at ? 'Potrdi in zakaži' : 'Potrdi'}</button>}
              {p.status === 'approved' && left.length > 0 && <button className={plan ? 'btn' : 'btn primary'} disabled={busy} onClick={() => setPub({ ...p, left })}><Send /> {p.targets.length ? 'Poskusi znova' : 'Objavi zdaj'}</button>}
              {plan && <button className="btn" disabled={busy} onClick={() => run(() => api('POST', `/api/posts/${p.id}/unschedule`).then(after), 'Termin je preklican. Objava je spet osnutek.')}><CalendarX /> Prekliči termin</button>}
              {!locked && <button className="btn" onClick={() => setEdit(p)}><Pencil /> Uredi</button>}<button className="btn ghost" onClick={() => setDel(p)}><Trash2 /> Odstrani</button></footer>}
          </div></article>;
      })}</div>}
    {edit && <Editor post={edit} ig={data.ig} onClose={() => setEdit(null)} done={after} />}
    {pub && <Modal title="Objavi zdaj" onClose={() => setPub(null)}><p>Objava bo takoj javno vidna: <strong>{pub.left.map((n: string) => (n === 'facebook' ? `Facebook (${pub.page_name})` : `Instagram (@${pub.ig_username})`)).join(' in ')}</strong>.</p><div className="draft">{pub.body || 'Slika brez besedila'}</div><footer><button className="btn" disabled={busy} onClick={() => setPub(null)}>Prekliči</button><button className="btn primary" disabled={busy} onClick={async () => { await run(async () => { const r = await api('POST', `/api/posts/${pub.id}/publish`); await after(); setPub(null); if (Object.values(r).every((s) => s === 'published')) toast('Objavljeno.'); else throw new Error('Objava ni povsod uspela. Podrobnosti so pri objavi.'); }); }}><Send /> {busy ? 'Objavljam …' : 'Objavi'}</button></footer></Modal>}
    {del && <Confirm title="Odstrani objavo" text={del.targets.some((t: any) => t.state === 'published') ? 'Objava bo odstranjena samo iz aplikacije. Na Facebooku in Instagramu ostane.' : 'Osnutek bo trajno izbrisan.'} action="Odstrani" onClose={() => setDel(null)} onYes={() => api('DELETE', `/api/posts/${del.id}`).then(after)} />}
  </>;
}

function Editor({ post, ig, onClose, done }: { post: any; ig: boolean; onClose: () => void; done: () => void }) {
  const [body, setBody] = useState(post.body); const [nets, setNets] = useState<string[]>(post.networks); const [img, setImg] = useState<{ b64: string; ratio: number } | null | undefined>(undefined); const file = useRef<HTMLInputElement>(null); const { busy, run } = useAction();
  const [later, setLater] = useState(!!post.publish_at); const [at, setAt] = useState(local(post.publish_at && !post.late ? new Date(post.publish_at) : new Date(Date.now() + 86_400_000)));
  const [ratio, setRatio] = useState<number | null>(null);
  useEffect(() => { if (!post.has_image) return; const i = new Image(); i.onload = () => setRatio(i.naturalWidth / i.naturalHeight); i.src = `/api/posts/${post.id}/image?${post.image_key}`; }, [post]);
  const src = img ? `data:image/jpeg;base64,${img.b64}` : img === undefined && post.has_image ? `/api/posts/${post.id}/image?${post.image_key}` : null, r = img ? img.ratio : src ? ratio : null;
  const igOn = nets.includes('instagram'), problem = !nets.length ? 'Izberite vsaj eno omrežje.' : igOn && !src ? 'Instagram zahteva sliko.' : igOn && r !== null && (r < 0.795 || r > 1.92) ? 'Za Instagram mora biti slika med pokončnim 4:5 in ležečim 1,91:1.' : igOn && body.length > 2200 ? 'Za Instagram je besedilo predolgo.' : !body.trim() && !src ? 'Napišite besedilo ali dodajte sliko.' : later && !(new Date(at).getTime() > Date.now() + 60_000) ? 'Izberite čas v prihodnosti.' : '';
  return <Modal title={post.id ? 'Uredi objavo' : 'Nova objava'} onClose={onClose}><form onSubmit={async (e) => { e.preventDefault(); const data = { body, networks: nets, publishAt: later ? new Date(at).toISOString() : null, ...(img !== undefined ? { image: img?.b64 ?? null } : {}) }; if (await run(() => (post.id ? api('PUT', `/api/posts/${post.id}`, data) : api('POST', '/api/posts', data)), 'Osnutek je shranjen.')) { done(); onClose(); } }}>
    <fieldset><legend>Kje objavimo</legend>{['facebook', 'instagram'].map((n) => <label key={n} className="chk"><input type="checkbox" checked={nets.includes(n)} disabled={n === 'instagram' && !ig} onChange={() => setNets(nets.includes(n) ? nets.filter((x) => x !== n) : [...nets, n])} /> {NET[n]}{n === 'instagram' && !ig && <small> ni povezan</small>}</label>)}</fieldset>
    <label>Besedilo<textarea rows={6} maxLength={8000} value={body} onChange={(e) => setBody(e.target.value)} /></label><small className="counter">{body.length.toLocaleString('sl-SI')} znakov</small>
    {src && <img className="preview" src={src} alt="Predogled slike" />}
    <div className="acts"><button type="button" className="btn sm" onClick={() => file.current?.click()}><ImagePlus /> {src ? 'Zamenjaj sliko' : 'Dodaj sliko'}</button>{src && <button type="button" className="btn sm ghost" onClick={() => setImg(null)}>Odstrani sliko</button>}<input ref={file} type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void run(async () => setImg(await toJpeg(f))); }} /></div>
    <fieldset><legend>Kdaj objavimo</legend><label className="chk"><input type="radio" name="kdaj" checked={!later} onChange={() => setLater(false)} /> Ročno po potrditvi</label><label className="chk"><input type="radio" name="kdaj" checked={later} onChange={() => setLater(true)} /> Samodejno ob izbranem času</label></fieldset>
    {later && <label>Datum in ura<input type="datetime-local" required value={at} onChange={(e) => setAt(e.target.value)} /></label>}
    {problem && <p className="hint">{problem}</p>}
    <footer><button type="button" className="btn" onClick={onClose}>Prekliči</button><button className="btn primary" disabled={busy || !!problem}>Shrani osnutek</button></footer></form></Modal>;
}
