#!/usr/bin/env bash
set -euo pipefail

# JobbMintATv Android APK Build Script (Linux)
# Használat:
#   ./build.sh
#   ./build.sh --api-url https://sajat-szervered.hu
#   ./build.sh --release

APP_NAME="JobbMintATv"
APP_ID="hu.jobbmintatv.app"
BUILD_TYPE="debug"
API_URL="${VITE_API_BASE:-}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --release)
      BUILD_TYPE="release"
      shift
      ;;
    --api-url)
      API_URL="$2"
      shift 2
      ;;
    -h|--help)
      echo "Használat: ./build.sh [--release] [--api-url URL]"
      exit 0
      ;;
    *)
      echo "Ismeretlen kapcsoló: $1"
      exit 1
      ;;
  esac
done

echo "==> [1/6] Környezet ellenőrzése..."
for cmd in node npm; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "HIBA: A(z) '$cmd' nincs telepítve vagy nem szerepel a PATH-ban."
    exit 1
  fi
done

get_java_major() {
  local jbin="$1"
  local ver
  ver="$("$jbin" -version 2>&1 | sed -n 's/.*version "\([0-9]*\).*/\1/p' | head -n 1)"
  echo "${ver:-0}"
}

JAVA_OK=0
if command -v java >/dev/null 2>&1; then
  JAVA_MAJOR="$(get_java_major "$(command -v java)")"
  if [[ "$JAVA_MAJOR" -ge 17 && "$JAVA_MAJOR" -le 21 ]]; then
    JAVA_OK=1
  else
    echo "    Figyelem: az alapértelmezett Java verzió ($JAVA_MAJOR) túl új lehet az Android Gradle-höz; kompatibilis JDK (17–21) keresése..."
  fi
fi

if [[ "$JAVA_OK" -eq 0 ]]; then
  for java_candidate in \
    "${JAVA_HOME:-}/bin/java" \
    /usr/lib/jvm/java-21-openjdk/bin/java \
    /usr/lib/jvm/java-17-openjdk/bin/java \
    /opt/android-studio/jbr/bin/java \
    "$HOME/android-studio/jbr/bin/java" \
    /usr/lib/jvm/default/bin/java \
    /usr/lib/jvm/*/bin/java \
    "$HOME/.jdks"/*/bin/java; do
    if [[ -n "$java_candidate" && -x "$java_candidate" ]]; then
      CAND_MAJOR="$(get_java_major "$java_candidate")"
      if [[ "$CAND_MAJOR" -ge 17 && "$CAND_MAJOR" -le 21 ]]; then
        export JAVA_HOME="$(cd "$(dirname "$java_candidate")/.." && pwd)"
        export PATH="$JAVA_HOME/bin:$PATH"
        echo "    Használt kompatibilis Java ($CAND_MAJOR): $JAVA_HOME"
        JAVA_OK=1
        break
      fi
    fi
  done
fi

if [[ "$JAVA_OK" -eq 0 ]] && ! command -v java >/dev/null 2>&1; then
  echo "HIBA: A(z) 'java' (JDK 17 vagy 21) nincs telepítve vagy nem szerepel a PATH-ban."
  echo "Arch Linuxon telepítsd mellé például így (a Java 27 megmaradhat):"
  echo "  sudo pacman -S jdk21-openjdk"
  echo "(vagy: sudo pacman -S jdk17-openjdk)"
  exit 1
elif [[ "$JAVA_OK" -eq 0 ]]; then
  echo "    FIGYELEM: csak Java ${JAVA_MAJOR:-?} található; ha a Gradle fordítás hibát dob, telepítsd mellé a 'jdk21-openjdk' csomagot: sudo pacman -S jdk21-openjdk"
fi

is_sdk_dir() {
  local dir="$1"
  [[ -n "$dir" && -d "$dir" ]] || return 1
  if [[ -w "$dir" ]]; then
    [[ -d "$dir/platforms" || -d "$dir/platform-tools" || -d "$dir/cmdline-tools" || -d "$dir/build-tools" || -d "$dir/tools" ]]
  else
    [[ -d "$dir/platforms/android-35" ]]
  fi
}

SDK_DIR=""
for env_candidate in "${ANDROID_HOME:-}" "${ANDROID_SDK_ROOT:-}"; do
  if is_sdk_dir "$env_candidate"; then
    SDK_DIR="$env_candidate"
    break
  fi
done

if [[ -z "$SDK_DIR" ]]; then
  for candidate in \
    "$HOME/Android/Sdk" \
    "/opt/android-sdk" \
    "/usr/lib/android-sdk" \
    "$HOME/.local/share/android-sdk" \
    "$HOME/android-sdk"; do
    if is_sdk_dir "$candidate"; then
      SDK_DIR="$candidate"
      break
    fi
  done
fi

if [[ -z "$SDK_DIR" ]]; then
  if command -v sdkmanager >/dev/null 2>&1; then
    SDK_DIR="$HOME/Android/Sdk"
    mkdir -p "$SDK_DIR"
  fi
fi

if [[ -z "$SDK_DIR" ]]; then
  if command -v curl >/dev/null 2>&1 && command -v unzip >/dev/null 2>&1; then
    SDK_DIR="$HOME/Android/Sdk"
    echo "    Android SDK nem található. Hivatalos Android SDK parancssori eszközök letöltése ide: $SDK_DIR ..."
    mkdir -p "$SDK_DIR/cmdline-tools"
    CMDLINE_URL="$(curl -fsSL https://developer.android.com/studio 2>/dev/null | grep -oE 'https://dl\.google\.com/android/repository/commandlinetools-linux-[0-9]+_latest\.zip' | head -n 1 || true)"
    if [[ -z "$CMDLINE_URL" ]]; then
      CMDLINE_URL="https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip"
    fi
    TMP_ZIP="$(mktemp /tmp/android-cmdline-XXXXXX.zip)"
    TMP_UNZIP="$(mktemp -d /tmp/android-cmdline-XXXXXX)"
    if curl -fL --progress-bar "$CMDLINE_URL" -o "$TMP_ZIP" && unzip -q "$TMP_ZIP" -d "$TMP_UNZIP"; then
      rm -rf "$SDK_DIR/cmdline-tools/latest"
      mv "$TMP_UNZIP/cmdline-tools" "$SDK_DIR/cmdline-tools/latest"
      rm -rf "$TMP_ZIP" "$TMP_UNZIP"
    else
      rm -rf "$TMP_ZIP" "$TMP_UNZIP"
      echo "HIBA: Nem sikerült letölteni az Android SDK parancssori eszközöket."
      echo "Telepítsd az Android Studiót vagy az Android SDK-t, majd állítsd be: export ANDROID_HOME=\$HOME/Android/Sdk"
      exit 1
    fi
  else
    echo "HIBA: Érvényes Android SDK könyvtár nem található (ANDROID_HOME=${ANDROID_HOME:-nincs megadva})."
    echo "Telepítsd az Android SDK-t (vagy az Android Studiót), vagy telepítsd a 'curl' és 'unzip' csomagokat az automatikus letöltéshez."
    echo "Arch Linuxon pl.: sudo pacman -S curl unzip (vagy AUR-ból: android-sdk-cmdline-tools-latest)"
    exit 1
  fi
fi

export ANDROID_HOME="$(cd "$SDK_DIR" && pwd)"
export ANDROID_SDK_ROOT="$ANDROID_HOME"
echo "    Használt Android SDK: $ANDROID_HOME"

SDKMANAGER=""
for sm in \
  "$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" \
  "$ANDROID_HOME"/cmdline-tools/*/bin/sdkmanager \
  "$ANDROID_HOME/tools/bin/sdkmanager" \
  "$(command -v sdkmanager 2>/dev/null || true)"; do
  if [[ -n "$sm" && -x "$sm" ]]; then
    SDKMANAGER="$sm"
    break
  fi
done

if [[ -n "$SDKMANAGER" && -w "$ANDROID_HOME" ]]; then
  if [[ ! -f "$ANDROID_HOME/licenses/android-sdk-license" ]]; then
    echo "    Android SDK licencek elfogadása..."
    yes | "$SDKMANAGER" --sdk_root="$ANDROID_HOME" --licenses >/dev/null 2>&1 || true
  fi
  if [[ ! -d "$ANDROID_HOME/platforms/android-35" || ! -d "$ANDROID_HOME/platform-tools" || ! -d "$ANDROID_HOME/build-tools" ]]; then
    echo "    Szükséges Android SDK csomagok telepítése (platform-tools, android-35, build-tools)..."
    yes | "$SDKMANAGER" --sdk_root="$ANDROID_HOME" "platform-tools" "platforms;android-35" "build-tools;35.0.0" || true
  fi
fi

echo "==> [2/6] Függőségek telepítése (Node + Capacitor)..."
npm install || npm install --legacy-peer-deps
if ! node -e "require.resolve('@capacitor/android')" >/dev/null 2>&1; then
  npm install --no-save @capacitor/core@^7 @capacitor/cli@^7 @capacitor/android@^7 || \
    npm install --no-save --legacy-peer-deps @capacitor/core@^7 @capacitor/cli@^7 @capacitor/android@^7
fi

echo "==> [3/6] Webes felület (Vite) fordítása..."
if [[ -n "$API_URL" ]]; then
  echo "    Beállított API végpont: $API_URL"
  VITE_API_BASE="$API_URL" npm run build
else
  npm run build
fi

echo "==> [4/6] Android projekt inicializálása és szinkronizálása..."
if [[ -f "capacitor.config.json" && -f "capacitor.config.ts" ]]; then
  rm -f capacitor.config.ts
fi
if [[ ! -d "android" ]]; then
  npx cap add android
fi
npx cap sync android

echo "==> [5/6] Natív Google Cast modul, ikonok és engedélyek integrálása..."
PKG_DIR="android/app/src/main/java/hu/jobbmintatv/app"
mkdir -p "$PKG_DIR"
cp android-native/MainActivity.java "$PKG_DIR/MainActivity.java"
cp android-native/JobbMintaCastPlugin.java "$PKG_DIR/JobbMintaCastPlugin.java"
cp android-native/CastOptionsProvider.java "$PKG_DIR/CastOptionsProvider.java"

if [[ -d "android-native/res" ]]; then
  rm -f android/app/src/main/res/drawable/ic_launcher_background.xml \
        android/app/src/main/res/drawable-v24/ic_launcher_foreground.xml \
        android/app/src/main/res/mipmap-*/ic_launcher_background.png
  cp -rf android-native/res/* android/app/src/main/res/
fi

APP_GRADLE="android/app/build.gradle"
if ! grep -q "play-services-cast-framework" "$APP_GRADLE"; then
  node -e '
    const fs = require("fs");
    let gradle = fs.readFileSync("android/app/build.gradle", "utf8");
    gradle = gradle.replace(
      /dependencies\s*\{/,
      "dependencies {\n    implementation \"com.google.android.gms:play-services-cast-framework:21.5.0\"\n    implementation \"androidx.mediarouter:mediarouter:1.7.0\""
    );
    fs.writeFileSync("android/app/build.gradle", gradle);
  '
fi

MANIFEST="android/app/src/main/AndroidManifest.xml"
node -e '
  const fs = require("fs");
  let xml = fs.readFileSync("android/app/src/main/AndroidManifest.xml", "utf8");
  if (!xml.includes("WAKE_LOCK")) {
    xml = xml.replace("</manifest>", "    <uses-permission android:name=\"android.permission.WAKE_LOCK\" />\n</manifest>");
  }
  if (!xml.includes("ACCESS_NETWORK_STATE")) {
    xml = xml.replace("</manifest>",
      "    <uses-permission android:name=\"android.permission.ACCESS_NETWORK_STATE\" />\n" +
      "    <uses-permission android:name=\"android.permission.ACCESS_WIFI_STATE\" />\n" +
      "    <uses-permission android:name=\"android.permission.CHANGE_WIFI_MULTICAST_STATE\" />\n</manifest>"
    );
  } else if (!xml.includes("CHANGE_WIFI_MULTICAST_STATE")) {
    xml = xml.replace("</manifest>",
      "    <uses-permission android:name=\"android.permission.CHANGE_WIFI_MULTICAST_STATE\" />\n</manifest>"
    );
  }
  if (!xml.includes("usesCleartextTraffic")) {
    xml = xml.replace("<application", "<application\n        android:usesCleartextTraffic=\"true\"");
  }
  if (!xml.includes("OPTIONS_PROVIDER_CLASS_NAME")) {
    xml = xml.replace("</application>",
      "        <meta-data\n" +
      "            android:name=\"com.google.android.gms.cast.framework.OPTIONS_PROVIDER_CLASS_NAME\"\n" +
      "            android:value=\"hu.jobbmintatv.app.CastOptionsProvider\" />\n" +
      "    </application>"
    );
  }
  fs.writeFileSync("android/app/src/main/AndroidManifest.xml", xml);
'

echo "==> [6/6] APK fordítása Gradle-lel ($BUILD_TYPE)..."
printf 'sdk.dir=%s\n' "$ANDROID_HOME" > android/local.properties
pushd android >/dev/null
chmod +x ./gradlew
if [[ "$BUILD_TYPE" == "release" ]]; then
  ./gradlew assembleRelease
  APK_SRC="app/build/outputs/apk/release/app-release-unsigned.apk"
  if [[ -f "app/build/outputs/apk/release/app-release.apk" ]]; then
    APK_SRC="app/build/outputs/apk/release/app-release.apk"
  fi
else
  ./gradlew assembleDebug
  APK_SRC="app/build/outputs/apk/debug/app-debug.apk"
fi
popd >/dev/null

if [[ -f "android/$APK_SRC" ]]; then
  cp "android/$APK_SRC" "./${APP_NAME}.apk"
  echo ""
  echo "SIKERES FORDÍTÁS!"
  echo "Elkészült APK: $(pwd)/${APP_NAME}.apk"
else
  echo "HIBA: Az APK fájl nem jött létre a várt helyen (android/$APK_SRC)."
  exit 1
fi
