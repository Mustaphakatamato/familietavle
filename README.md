# Familietavle

Familietavle til en iPad på køkkenbordet. Siden er én statisk fil (`index.html`) og kører i Safari på iOS 12. Det ene API til den fælles database (`api/sync.js`) kører på Vercel.

## Det kan tavlen
- Morgen- og aftenrutine for hvert barn med billeder og nummererede opgaver. Den næste opgave er markeret med guld. Et flueben fjernes ved at holde fingeren på feltet.
- Opgaver pr. ugedag (Forældre → Opgaver): slå opgaver til og fra for hver dreng på hver dag, og læg nye opgaver på listen. Højst 8 pr. rutine. I ferier og på helligdage bruges standardopgaverne.
- Huskefelter: aftenen før en aktivitet kommer der et felt med det, der skal pakkes. Om morgenen står det der igen som påmindelse.
- Stjernekrukke: der kommer en stjerne for hver rutine, der bliver klaret. Krukken kan være fælles eller én til hvert barn, og den nulstilles ikke om mandagen. Godnathistorien låses op som belønning.
- Afgangsring på skoledage og en ring for næste aktivitet om eftermiddagen. Efter kl. 17 viser kortet "I aften" og "I morgen" med morgendagens vejr og tøj.
- Nedtælling til sengetid de sidste 90 minutter (Forældre → Sengetid, egen tid før fridage).
- Aktiviteter, der startede for mere end 30 minutter siden, tones ned med et flueben.
- En rutine, der står som "Alt klaret", har altid sin stjerne, og krukken giver et lille hop, når der kommer en stjerne.
- Ferier og helligdage: på fridage bruges fri-morgenrutinen, der er ingen afgang, og de faste aktiviteter holder pause. Man kan aflyse en aktivitet én enkelt gang.
- Hvem henter: en ugeplan og ændringer for én dag. På aftaler kan man vælge, hvem der kører.
- Vejr og tøjråd (Open-Meteo), natlys fra kl. 20 og soveskærm fra kl. 22 til 5.30.
- Billeder af børnene ved deres navne (Forældre → Billeder af drengene). Billederne ligger kun på enheden og i den fælles database, aldrig i koden, fordi repoet er offentligt.
- Forældremenu: hold tandhjulet nede i et sekund.
- Tavlen opdaterer automatisk til en ny version, når ingen har rørt den i 5 minutter. Det sker ikke mellem kl. 6 og 9.

## Fælles database (valgfri)
1. I Vercel-projektet: **Storage → Upstash for Redis → Connect to project**. Det giver `KV_REST_API_URL` og `KV_REST_API_TOKEN`.
2. **Settings → Environment Variables**: tilføj `FAMILIE_KODE` med en kode på mindst 6 tegn.
3. Lav en ny deploy (Deployments → Redeploy), så variablerne kommer med.
4. På hver enhed: Forældre → Deling mellem enheder → skriv koden, eller åbn forbind-linket fra en enhed, der allerede er forbundet.

Sådan gemmes data:
- Databasen er det fælles udgangspunkt. Hver ændring sendes op med det samme, og tavlen henter alt fra databasen, hver gang siden indlæses, og hvert halve minut.
- Når en enhed forbindes, lægges dens data sammen med databasens. Intet bliver kasseret. Er en fast aktivitet kommet med to gange, beholdes den med klokkeslæt.
- Flueben flettes pr. opgave, så to enheder ikke overskriver hinanden. Et flueben, der fjernes, gemmes som "fjernet".
- Før dagens første ændring gemmer databasen en kopi af hele tavlen. Kopierne gemmes i 30 dage og kan gendannes under Deling mellem enheder → Sikkerhedskopier.
- Prikken på tandhjulet viser status: grøn = forbundet, rød = kan ikke nå databasen, orange = kun denne enhed.

Uden disse trin kører tavlen helt lokalt på enheden.

## Ny version
Ret `APP_V` i `index.html`, og ret `version.json` til samme værdi, så iPad'en henter den nye version.
