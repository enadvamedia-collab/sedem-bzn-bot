import { ArrowRight, Eye, EyeOff } from 'lucide-react';
import { useState } from 'react';
import { api, type Me } from '../api';
import { Logo } from '../ui';
export function Login({ brand, demo, done }: { brand: string; demo: boolean; done: (u: Me) => void }) {
  const [username, setU] = useState(''); const [password, setP] = useState(''); const [show, setShow] = useState(false); const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  return <div className="login">
    <section className="hero"><div><Logo brand={brand} light /><h1>Komentarji in sporočila na enem mestu.</h1><p>{demo ? 'Demo aplikacije. Vsi podatki so izmišljeni.' : 'Za ekipo, ki odgovarja na Facebooku in Instagramu.'}</p></div><Bars /></section>
    <main><form onSubmit={async (e) => { e.preventDefault(); setBusy(true); setError(''); try { done((await api('POST', '/api/login', { username, password })).user); } catch (x) { setError((x as Error).message); } finally { setBusy(false); } }}>
      <h2>Prijava</h2><p>Vnesite podatke, ki ste jih prejeli od lastnika.</p>
      <label>Uporabniško ime<input name="username" autoComplete="username" autoCapitalize="none" autoFocus required value={username} onChange={(e) => setU(e.target.value)} /></label>
      <label>Geslo<span className="pw"><input name="password" type={show ? 'text' : 'password'} autoComplete="current-password" required value={password} onChange={(e) => setP(e.target.value)} /><button type="button" className="icon" aria-label={show ? 'Skrij geslo' : 'Pokaži geslo'} onClick={() => setShow(!show)}>{show ? <EyeOff /> : <Eye />}</button></span></label>
      {error && <p className="err" role="alert">{error}</p>}
      <button className="btn primary big" disabled={busy}>{busy ? 'Prijavljam …' : <>Prijava <ArrowRight /></>}</button>
    </form></main>
  </div>;
}
export const Bars = () => <div className="bars" aria-hidden><i /><i /><i /></div>;
