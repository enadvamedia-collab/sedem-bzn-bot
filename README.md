# Sedem BZN Bot

Ena aplikacija za Facebook in Instagram. BZN pomeni Borzen. Štirje deli:

| Del | Kaj naredi | Kaj odloči človek |
| --- | --- | --- |
| Comment Bot | zbere komentarje in sporočila, pripravi odgovor iz odobrenega znanja | pošlje vsak odgovor |
| Content Bot | osnutek, objava na Facebooku in Instagramu, statistika | potrdi in objavi |
| Ads Bot | poraba, kliki, leadi; priprava oglasa in objava takoj ali ob izbranem času | lastnik potrdi vsak oglas in znesek |
| Javne omembe | članki iz izbranih virov RSS s ključnimi besedami | oceni ton |

To je minimalna različica za testiranje in Meta App Review. Ni še: načrtovanja objav vnaprej, videa, ustvarjanja besedil in slik z AI, Google Ads, TikToka, LinkedIna. Objav drugih ljudi na Facebooku in Instagramu Meta ne omogoča iskati.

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
- sprejem komentarjev in sporočil s preverjanjem Metinega podpisa; komentarje bere tudi neposredno (vsake 3 minute in na gumb), ker jih Meta pred objavo aplikacije ne pošilja
- objava s potrditvijo; neznan izid ustavi ponovitev, dokler ga človek ne preveri
- oglasni račun se poveže ločeno od strani; povezava poteče približno po 60 dneh
- omembe preveri vsako uro; vire doda uporabnik
- predlog odgovora z viri; brez AI ali s Claude (`AI_PROVIDER=anthropic`, plačljivo)
- pošiljanje z zaščito pred podvojenim odgovorom
- samodejni izbris: sporočila po 12 mesecih, imena in slike 30 dni po zadnji uporabi
- izbris podatkov posamezne osebe na zahtevo
- dnevnik aktivnosti brez besedil sporočil

## Oglasi

- Urednik pripravi osnutek, lastnik potrdi natanko to različico. Ustavi lahko oba.
- Skupni proračun je omejen z `AD_MAX_BUDGET` (privzeto 500 na oglas), konec je obvezen. Meta skupnega proračuna ne preseže.
- Vse nastane pod ustavljeno kampanjo; vključi jo šele zadnji klic. Neznan izid razreši gumb »Preveri pri Meti«.
- Začetek ob izbranem času izvede Meta, aplikaciji takrat ni treba delovati.
- Dokler aplikacija v Meti ni Live, nove vsebine ni mogoče oglaševati, samo obstoječo objavo, ki ni nastala v tej aplikaciji.
- Posebne kategorije (zaposlovanje, nepremičnine, finance, politika in družbena vprašanja) niso podprte.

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

Dovoljenja, ki jih zahteva prijava (`SCOPES` v `src/core/config.ts`), morajo biti dodana v Meti, sicer Facebook javi »Invalid Scopes«:

- stran: `pages_show_list`, `pages_manage_metadata`, `pages_read_engagement`, `pages_messaging`, `pages_read_user_content`, `pages_manage_engagement`, `pages_manage_posts`, `read_insights`
- Instagram (izbirno): `instagram_basic`, `instagram_manage_comments`, `instagram_manage_messages`, `instagram_content_publish`, `instagram_manage_insights`
- stran v portfelju (izbirno): `business_management`
- oglasi: `ads_read`, `ads_management`, `pages_show_list`, `pages_read_engagement`, `business_management`

Preden bot odgovarja v imenu stranke, mora za to obstajati njeno soglasje ali pogodba.

## Preverjanje

`npm run check` preveri tipe, zažene teste in zgradi aplikacijo.
