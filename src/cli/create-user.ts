import { hashPassword, randomToken } from '../core/crypto.js';
import { open, run } from './env.js';
// npm run user:create -- <uporabnik> <vloga> "<Ime Priimek>"
run(async () => {
  const [username, role = 'owner', name] = process.argv.slice(2);
  if (!username || !/^[a-z0-9._-]{3,64}$/.test(username) || !['viewer', 'editor', 'owner'].includes(role)) throw new Error('Uporaba: npm run user:create -- <uporabnik> <viewer|editor|owner> "<Ime Priimek>"');
  const { db } = await open();
  const password = randomToken(15);
  await db.query(`INSERT INTO users (username, display_name, password_hash, role) VALUES ($1,$2,$3,$4)
    ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash, role = EXCLUDED.role, disabled = false`, [username, name ?? username, await hashPassword(password), role]);
  await db.query('DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE username = $1)', [username]);
  console.log(`Uporabnik: ${username}\nGeslo (prikazano samo enkrat): ${password}`);
  await db.close();
});
