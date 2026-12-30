import { useState } from 'react';
import { useData } from '../api';
import { Empty, Loading, when } from '../ui';
const AREAS = ['', 'Sporočila', 'Objave', 'Oglasi', 'Omembe', 'Znanje', 'Nastavitve', 'Zasebnost', 'Prijava'];
export function Log() {
  const [area, setArea] = useState(''); const { data, error, reload } = useData<any[]>(`/api/audit?area=${encodeURIComponent(area)}`);
  return <><div className="pagehead"><h1>Dnevnik aktivnosti</h1><p>Kdo je kaj naredil. Besedil sporočil tukaj ni.</p></div>
    <section className="card"><div className="seg pad" role="group" aria-label="Področje">{AREAS.map((a) => <button key={a} aria-pressed={a === area} onClick={() => setArea(a)}>{a || 'Vse'}</button>)}</div>
      {!data ? <Loading error={error} retry={reload} /> : !data.length ? <Empty title="Ni zapisov" text="V tem področju še ni dejanj." /> : <div className="tablewrap"><table><thead><tr><th>Čas</th><th>Oseba</th><th>Področje</th><th>Dejanje</th></tr></thead><tbody>{data.map((r) => <tr key={r.id}><td>{when(r.at)}</td><td>{r.actor}</td><td>{r.area}</td><td>{r.action}</td></tr>)}</tbody></table></div>}</section></>;
}
