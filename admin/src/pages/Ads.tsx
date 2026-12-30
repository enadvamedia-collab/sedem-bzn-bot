import { AlertTriangle } from 'lucide-react';
import { useState } from 'react';
import { useData, type Me } from '../api';
import { CreatedAds } from './AdsCreate';
import { Badge, Empty, Loading, when } from '../ui';
const STATUS: Record<string, [string, any]> = { ACTIVE: ['Aktivna', 'green'], PAUSED: ['Ustavljena', 'gray'], CAMPAIGN_PAUSED: ['Ustavljena', 'gray'], ARCHIVED: ['Arhivirana', 'gray'], DELETED: ['Izbrisana', 'gray'], WITH_ISSUES: ['Težava', 'red'], IN_PROCESS: ['V obdelavi', 'blue'] };
const n = (v: number) => v.toLocaleString('sl-SI'), pct = (v: number) => `${v.toLocaleString('sl-SI', { maximumFractionDigits: 2 })} %`;

/** Preprosta pravila z vidnim razlogom; o spremembi vedno odloči človek. */
function advice(rows: any[], money: (v: number) => string): { name: string; text: string }[] {
  const on = rows.filter((r) => r.status === 'ACTIVE' && r.spend > 0), clicks = on.reduce((s, r) => s + r.clicks, 0), spend = on.reduce((s, r) => s + r.spend, 0), avg = clicks ? spend / clicks : 0, out: { name: string; text: string }[] = [];
  for (const r of on) {
    if (!r.clicks && r.impressions >= 1000) out.push({ name: r.name, text: `Porabljeno ${money(r.spend)}, a brez klika na povezavo. Preverite oglas in ciljno stran.` });
    else if (on.length > 1 && r.clicks >= 10 && r.spend / r.clicks > avg * 1.5) out.push({ name: r.name, text: `Klik stane ${money(r.spend / r.clicks)}, povprečje aktivnih kampanj je ${money(avg)}. Razmislite o novem oglasu ali občinstvu.` });
  }
  return out;
}
export function Ads({ me }: { me: Me }) {
  const [days, setDays] = useState(30); const { data, error, reload } = useData<any>(`/api/ads?days=${days}`);
  const head = <div className="pagehead"><h1>Ads Bot</h1><p>{data?.account ? `${data.account.name} · Meta` : 'Pregled oglaševanja na Meti'}</p><div className="seg" role="group" aria-label="Obdobje">{[7, 30, 90].map((d) => <button key={d} aria-pressed={d === days} onClick={() => setDays(d)}>{d} dni</button>)}</div></div>;
  if (!data) return <>{head}<section className="card"><Loading error={error} retry={reload} /></section>{error && <CreatedAds me={me} changed={reload} />}</>;
  if (!data.account) return <>{head}<section className="card"><Empty title="Oglasni račun še ni povezan" text="Nato lahko spremljate rezultate in pripravljate oglase. Nič se ne porabi brez potrditve lastnika.">{me.role === 'owner' && <a className="btn" href="#/nastavitve">Odpri nastavitve</a>}</Empty></section></>;
  const money = (v: number) => v.toLocaleString('sl-SI', { style: 'currency', currency: data.account.currency });
  const rows = data.report.campaigns, sum = (k: string) => rows.reduce((s: number, r: any) => s + (r[k] ?? 0), 0), spend = sum('spend'), clicks = sum('clicks'), imp = sum('impressions'), hasLeads = rows.some((r: any) => r.leads !== null), leads = sum('leads'), tips = advice(rows, money), max = Math.max(...data.report.days.map((d: any) => d.spend), 0.01);
  const left = data.account.expiresAt ? Math.ceil((new Date(data.account.expiresAt).getTime() - Date.now()) / 86_400_000) : null;
  return <>{head}{left !== null && left < 10 && <p className="notice"><AlertTriangle /> {left > 0 ? `Povezava poteče čez ${left} dni.` : 'Povezava je potekla.'} Lastnik jo obnovi v Nastavitvah.</p>}
    <section className="card"><dl className="stats"><div><dt>Poraba</dt><dd>{money(spend)}</dd></div><div><dt>Kliki na povezavo</dt><dd>{n(clicks)}</dd><small>{imp ? `${pct((clicks / imp) * 100)} prikazov` : ''}</small></div><div><dt>Cena klika</dt><dd>{clicks ? money(spend / clicks) : '–'}</dd></div><div><dt>Leadi</dt><dd>{hasLeads ? n(leads) : '–'}</dd><small>{hasLeads ? (leads ? `${money(rows.filter((r: any) => r.leads !== null).reduce((s: number, r: any) => s + r.spend, 0) / leads)} na lead` : '') : 'Meta jih ni zabeležila'}</small></div></dl>
      {data.report.days.length > 1 && <figure className="bars2"><figcaption>Poraba po dnevih, najvišja {money(max)}</figcaption><div role="img" aria-label={`Dnevna poraba, od ${data.report.days[0].date} do ${data.report.days.at(-1).date}`}>{data.report.days.map((d: any) => <i key={d.date} title={`${new Date(d.date).toLocaleDateString('sl-SI')}: ${money(d.spend)}, ${n(d.clicks)} klikov`}><b style={{ height: `${Math.max(2, (d.spend / max) * 100)}%` }} /></i>)}</div><p><span>{new Date(data.report.days[0].date).toLocaleDateString('sl-SI')}</span><span>{new Date(data.report.days.at(-1).date).toLocaleDateString('sl-SI')}</span></p></figure>}
      <p className="foot">Brez današnjega dne. Prebrano {when(data.at)}.</p></section>
    <CreatedAds me={me} changed={reload} />
    <section className="card gap"><header><h2>Vse kampanje na računu</h2></header>{rows.length ? <div className="tablewrap"><table className="num"><thead><tr><th>Kampanja</th><th>Stanje</th><th>Poraba</th><th>Prikazi</th><th>Kliki</th><th>Cena klika</th><th>Leadi</th></tr></thead><tbody>{rows.map((r: any) => <tr key={r.id}><td>{r.name}</td><td><Badge tone={STATUS[r.status]?.[1]}>{STATUS[r.status]?.[0] ?? 'Neznano'}</Badge></td><td>{money(r.spend)}</td><td>{n(r.impressions)}</td><td>{n(r.clicks)}</td><td>{r.clicks ? money(r.spend / r.clicks) : '–'}</td><td>{r.leads === null ? '–' : n(r.leads)}</td></tr>)}</tbody></table></div> : <Empty title="Ni podatkov" text={`V zadnjih ${days} dneh ta račun ni imel oglasov.`} />}</section>
    {rows.length > 0 && <section className="card gap"><header><div><h2>Priporočila</h2><p>Predlogi za kampanje na računu. O spremembah odločite sami.</p></div></header>{tips.length ? <ul className="rows">{tips.map((t) => <li key={t.name}><div><strong>{t.name}</strong><small>{t.text}</small></div></li>)}</ul> : <p className="foot">V tem obdobju ni očitnih težav.</p>}</section>}
  </>;
}
