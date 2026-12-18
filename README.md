# JobbMintATv

Mobilra és tabletre optimalizált magyar film- és sorozatkezelő alkalmazás **Androidra** és **webre**, beépített videólejátszóval és **Google Cast (Chromecast / Android TV)** támogatással.

---

## Fő funkciók

- **Kettős forráskezelés**: váltás a **JobbMintATv** és **Sorozatok** kínálata között, forráshoz igazodó vizuális témával.
- **Katalógus és keresés**: kezdőlap (friss megjelenések, népszerű filmek és sorozatok), műfajszűrés, rendezés és gyors kereső.
- **Folytatás és kedvencek**: automatikus lejátszási pozíció mentése filmenként és epizódonként, kedvencek lista, valamint kapcsolható **automatikus következő rész indítás** a beállításokban.
- **Közvetlen Android mód (szerver nélkül)**: natív HTTP-kérések és rejtett WebView stream-kinyerés (VOE / Filemoon / Sorozatok.net támogatással) — opcionálisan saját háttérszerver URL is megadható a beállításokban.
- **TV-re küldés (Google Cast)**: Chromecast / Android TV támogatás automatikus kapcsolat-helyreállítással, feliratos/borítós metaadatokkal és YouTube DIAL tartalék móddal.

---

## Használat és fordítás

### 1. Android APK fordítása (GitHub Actions / Linux)

#### Automatikus fordítás GitHubon:
1. A kódot GitHubra feltöltve (`main` vagy `master` ágra pusholva) automatikusan elindul, vagy kézzel kérdés nélkül indítható: **Actions → JobbMintATv Android APK → Run workflow** (`.github/workflows/build-android-apk.yml`).
2. A futás **Summary** oldalának alján az **Artifacts** részből töltsd le a **`JobbMintATv-Android-APK`** csomagot, amelyben kicsomagolva megtalálod a telepíthető **`JobbMintATv.apk`** fájlt.

#### Helyi fordítás Linuxon:
A `./build.sh` szkript automatikusan telepíti a függőségeket, lefordítja a webes felületet, létrehozza a Capacitor Android projektet, integrálja a natív Google Cast modult és elkészíti a telepíthető `.apk` fájlt.

**Előfeltételek:** Node.js, npm, JDK 17 vagy 21 (az Android SDK-t szükség esetén automatikusan letölti a szkript).

```bash
chmod +x ./build.sh
./build.sh
```

A kész fájl a projekt gyökerében jön létre: **`JobbMintATv.apk`**

Hasznos kapcsolók:
```bash
# Release (aláíratlan) APK készítése
./build.sh --release

# Egyedi háttérszerver URL beégetése
./build.sh --api-url https://sajat-szervered.hu
```

---

### 2. Helyi fejlesztés (Web / Proxy szerver)

```bash
npm install
npm run dev
```

Alapértelmezés szerint a fejlesztői és proxy szerver a **`http://localhost:3000`** címen indul el.

Production build:
```bash
npm run build
npm start
```

---

## Projekt felépítése

```text
├── src/                  # React + TypeScript + Tailwind CSS felület
│   ├── components/       # Kártyák, lejátszó, Cast ablak, beállítások
│   └── services/         # API kliens, natív híd, Cast-kezelő, helyi tároló
├── server/               # Express scraper modulok webes/proxy módhoz
├── server.ts             # Express + Vite belépési pont
├── android-native/       # Natív Java Google Cast + HTTP/Embed plugin (Android)
├── build.sh              # Linux -> Android APK fordító szkript
└── .github/workflows/    # GitHub Actions Android APK build workflow
```

---

## Technológiák

- **Frontend:** React 19, TypeScript, Tailwind CSS v4, Vite, HLS.js, Lucide Icons
- **Backend / Proxy:** Node.js, Express, Cheerio
- **Mobil keretrendszer:** Capacitor 7 (`@capacitor/android`)
- **Natív média / Cast:** Google Cast Android SDK
