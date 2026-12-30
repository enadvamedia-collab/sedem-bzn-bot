# Sedem BZN Bot

Aplikacija za odgovarjanje na komentarje in zasebna sporočila na Facebooku in Instagramu. BZN pomeni Borzen. Bot pripravi predlog iz odobrenega znanja, **vsak odgovor pošlje človek**.

To je prva, mala različica, namenjena testiranju in posnetku za Meta App Review. Objav, oglasov, TikToka, LinkedIna in javnih omemb še ni.

## Zagon na računalniku (demo)

Potrebuješ Node.js 22.

```sh
npm install
npm run dev
```

Odpri http://127.0.0.1:3200. Uporabnik je `admin`, geslo se izpiše v terminalu ob prvem zagonu. Baza je vgrajena, podatki so izmišljeni, Meti se nič ne pošlje. Za nov začetek zbriši mapo `.data`.

## Kaj zna

- ena prijava, vloge Lastnik, Urednik in Bralec
- povezava strani prek prijave s Facebookom (Nastavitve)
- sprejem komentarjev in sporočil s preverjanjem Metinega podpisa
- predlog odgovora z viri; brez AI ali s Claude (`AI_PROVIDER=anthropic`, plačljivo)
- pošiljanje z zaščito pred podvojenim odgovorom
- samodejni izbris: sporočila po 12 mesecih, imena in slike 30 dni po zadnji uporabi
- izbris podatkov posamezne osebe na zahtevo
- dnevnik aktivnosti brez besedil sporočil

## Zagon v živo

Nastavitve so opisane v `.env.example`. Potrebni so PostgreSQL, javni naslov https in podatki Meta aplikacije. Skrivnosti nikoli ne gredo v repozitorij ali klepet.

Paket za cPanel naredi `npm run package`. Zip razširi v mapo Node aplikacije (npr. `sedem-bot`, Node 22, zagonska datoteka `app.cjs`), nato v Terminalu:

```sh
bash ~/sedem-bot/deploy/install.sh
```

Skripta vpraša po geslu baze in App secretu, ustvari `.env`, namesti pakete, pripravi bazo in prvega uporabnika ter preveri delovanje. Ista skripta naredi tudi posodobitev. Na CloudLinuxu ne uporabljaj `npm ci`. Cron enkrat na dan: ukaz izpiše skripta.

V Meti (aplikacija Sedem BZN Bot):

| Kje | Vrednost |
| --- | --- |
| Facebook Login for Business → Valid OAuth Redirect URIs | `https://<naslov>/api/meta/callback` |
| Webhooks → Page: `feed`, `messages`, `message_echoes` | `https://<naslov>/webhooks/meta` |
| Webhooks → Instagram: `comments`, `messages` | `https://<naslov>/webhooks/meta` |

Preden bot odgovarja v imenu stranke, mora za to obstajati njeno soglasje ali pogodba.

## Preverjanje

`npm run check` preveri tipe, zažene teste in zgradi aplikacijo.
