# JobbMintATv

Mobilra és tabletre optimalizált magyar film- és sorozatkezelő alkalmazás **Androidra**, **iOS-re** és **webre**, beépített videólejátszóval, **Google Cast (Chromecast / Android TV)** és **AirPlay** támogatással.

---

## Fő funkciók

- **Kettős forráskezelés**: váltás a **JobbMintATv** és **Sorozatok** kínálata között, forráshoz igazodó vizuális témával.
- **Katalógus és keresés**: kezdőlap (friss megjelenések, népszerű filmek és sorozatok), műfajszűrés, rendezés és gyors kereső.
- **Folytatás és kedvencek**: automatikus lejátszási pozíció mentése filmenként és epizódonként, kedvencek lista, valamint kapcsolható **automatikus következő rész indítás** a beállításokban.
- **Közvetlen mobilos mód (szerver nélkül)**: natív HTTP-kérések és rejtett WebView stream-kinyerés Androidon és iOS-en egyaránt — opcionálisan saját háttérszerver URL is megadható a beállításokban.
- **TV-re küldés (Cast & AirPlay)**:
  - **Android**: Google Cast SDK, automatikus kapcsolat-helyreállítás, feliratos/borítós metaadatok és YouTube DIAL tartalék mód.
  - **iOS**: Google Cast iOS SDK (Chromecast / Google TV) + natív iOS lejátszó **AirPlay** és **Kép a képben (PiP)** támogatással.

---

## Használat és fordítás

### 1. Android APK fordítása (GitHub Actions / Linux)

#### Automatikus fordítás GitHubon:
1. A kódot GitHubra feltöltve (`main` vagy `master` ágra pusholva automatikusan elindul, vagy kézzel: **Actions → Build Android APK & iOS IPA → Run workflow**).
2. A futás **Summary** oldalának alján az **Artifacts** részből töltsd le a **`JobbMintATv-Android-APK`** csomagot, amelyben kicsomagolva megtalálod a telepíthető **`JobbMintATv.apk`** fájlt (ugyanitt található az iOS **`JobbMintATv-iOS-IPA`** csomag is).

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

### 2. iOS `.ipa` fordítása (GitHub Actions / macOS)

Linuxon nem lehet közvetlenül iOS appot fordítani, ezért a projekt tartalmaz egy kész **GitHub Actions** munkafolyamatot (`.github/workflows/build-apps.yml`), amely felhős macOS gépen (`macos-15`) lefordítja az **aláíratlan `.ipa`** csomagot (párhuzamosan az Android `.apk`-val).

#### Automatikus fordítás GitHubon:
1. Töltsd fel a kódot a GitHub repositoryba (`main` vagy `master` ágra pusholva automatikusan elindul), **vagy** indítsd el kézzel az **Actions → Build Android APK & iOS IPA → Run workflow** gombbal.
2. Várd meg a zöld pipát, majd a futás **Summary** oldalának alján az **Artifacts** részből töltsd le a **`JobbMintATv-iOS-IPA`** csomagot.
3. A letöltött `.zip` fájl kicsomagolása után megkapod a **`JobbMintATv.ipa`** fájlt.

#### Helyi fordítás macOS-en (Xcode szükséges):
```bash
chmod +x ./build-ios.sh
./build-ios.sh
```

#### Telepítés iPhone-ra (Sideload):
Mivel az elkészült `.ipa` aláíratlan, ingyenes Apple ID-val az alábbi eszközök valamelyikével tehető fel iPhone-ra (7 naponta frissítendő az aláírás):
- **Sideloadly** (Windows / macOS)
- **AltStore** / **SideStore** (automatikus Wi-Fi aláírás-frissítéssel)

---

### 3. Helyi fejlesztés (Web / Proxy szerver)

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
├── ios-native/           # Natív Swift (JobbMintaCastKit) Google Cast + AirPlay plugin (iOS)
├── build.sh              # Linux -> Android APK fordító szkript
├── build-ios.sh          # macOS -> iOS IPA fordító szkript
└── .github/workflows/    # GitHub Actions iOS IPA build workflow
```

---

## Technológiák

- **Frontend:** React 19, TypeScript, Tailwind CSS v4, Vite, HLS.js, Lucide Icons
- **Backend / Proxy:** Node.js, Express, Cheerio
- **Mobil keretrendszer:** Capacitor 7 (`@capacitor/android`, `@capacitor/ios`)
- **Natív média / Cast:** Google Cast Android SDK, Google Cast iOS SDK (SPM), `AVPlayerViewController` / AirPlay
