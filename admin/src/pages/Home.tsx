import { AlertTriangle, ArrowRight, Link2, MessageCircle } from 'lucide-react';
import { ago, Loading } from '../ui';
import { Bars } from './Login';
const plural = (n: number) => { const r = n % 100; return r === 1 ? `${n} sporočilo čaka` : r === 2 ? `${n} sporočili čakata` : r === 3 || r === 4 ? `${n} sporočila čakajo` : `${n} sporočil čaka`; };
export function Home({ sum, error, reload, brand }: { sum: any; error: string; reload: () => void; brand: string }) {
  if (!sum) return <Loading error={error} retry={reload} />;
  const todo = [
    sum.unknown > 0 && { icon: AlertTriangle, tone: 'red', text: 'Preverite odgovore z neznanim izidom', n: sum.unknown, href: '#/sporocila' },
    sum.waiting > 0 && { icon: MessageCircle, tone: 'amber', text: 'Sporočila, ki čakajo na odgovor', n: sum.waiting, href: '#/sporocila' },
    !sum.connection && { icon: Link2, tone: 'blue', text: 'Povežite stran na Facebooku', n: null, href: '#/nastavitve' }
  ].filter(Boolean) as any[];
  return <>
    <section className="banner"><div><h1>Dober dan</h1><p>{sum.waiting ? `${plural(sum.waiting)} na vaš odgovor. Predlogi so pripravljeni za pregled.` : 'Vsa sporočila imajo odgovor.'}</p><a className="btn mint" href="#/sporocila">Odpri sporočila <ArrowRight /></a></div><Bars /></section>
    <div className="cols">
      <section className="card"><header><div><h2>Komentarji in sporočila</h2><p>{sum.connection ? `${sum.connection.page_name}${sum.connection.ig_username ? ` · @${sum.connection.ig_username}` : ''}` : `${brand} še ni povezan s stranjo.`}</p></div></header>
        <dl className="stats">
          <div><dt>Čaka na odgovor</dt><dd className={sum.waiting ? 'amber' : ''}>{sum.waiting}</dd></div>
          <div><dt>Prejeto</dt><dd>{sum.received}</dd><small>zadnjih 7 dni</small></div>
          <div><dt>Poslani odgovori</dt><dd>{sum.sent}</dd><small>zadnjih 7 dni</small></div>
          <div><dt>Običajen čas odziva</dt><dd>{sum.median_minutes === null ? '–' : sum.median_minutes < 60 ? `${sum.median_minutes} min` : `${Math.round(sum.median_minutes / 60)} h`}</dd><small>{sum.median_minutes === null ? 'ni še podatkov' : 'mediana, 7 dni'}</small></div>
        </dl>
        <p className="foot">Vsak odgovor pred pošiljanjem potrdi človek.</p></section>
      <div className="stack">
        <section className="card"><header><h2>Čaka na vas</h2></header>{todo.length ? <ul className="links">{todo.map((t) => <li key={t.text}><a href={t.href}><span className={`dot ${t.tone}`}><t.icon /></span><span>{t.text}</span>{t.n !== null && <b>{t.n}</b>}<ArrowRight /></a></li>)}</ul> : <p className="foot">Nič ne čaka. Lepo opravljeno.</p>}</section>
        <section className="card"><header><h2>Nedavno</h2><a href="#/dnevnik">Ves dnevnik</a></header>{sum.recent.length ? <ul className="recent">{sum.recent.map((r: any) => <li key={r.id}><span>{r.action}<small>{r.actor}</small></span><time>{ago(r.at)}</time></li>)}</ul> : <p className="foot">Tu bodo dejanja vaše ekipe.</p>}</section>
      </div>
    </div>
  </>;
}
