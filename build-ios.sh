#!/usr/bin/env bash
set -euo pipefail

# JobbMintATv iOS (.ipa) Build Script (macOS / GitHub Actions runner)
# Használat:
#   ./build-ios.sh
#   ./build-ios.sh --api-url https://sajat-szervered.hu

APP_NAME="JobbMintATv"
API_URL="${VITE_API_BASE:-}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --api-url)
      API_URL="$2"
      shift 2
      ;;
    -h|--help)
      echo "Használat: ./build-ios.sh [--api-url URL]"
      exit 0
      ;;
    *)
      echo "Ismeretlen kapcsoló: $1"
      exit 1
      ;;
  esac
done

echo "==> [1/6] Környezet ellenőrzése..."
for cmd in node npm xcodebuild; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "HIBA: A(z) '$cmd' nem érhető el. iOS fordításhoz macOS + Xcode vagy GitHub Actions szükséges."
    exit 1
  fi
done

echo "==> [2/6] Függőségek telepítése (Node + Capacitor iOS)..."
npm install || npm install --legacy-peer-deps
if ! node -e "require.resolve('@capacitor/ios')" >/dev/null 2>&1; then
  npm install --no-save @capacitor/core@^7 @capacitor/cli@^7 @capacitor/ios@^7 || \
    npm install --no-save --legacy-peer-deps @capacitor/core@^7 @capacitor/cli@^7 @capacitor/ios@^7
fi

echo "==> [3/6] iOS (SPM) alapprojekt inicializálása..."
if [[ -f "capacitor.config.json" && -f "capacitor.config.ts" ]]; then
  rm -f capacitor.config.ts
fi
if [[ ! -d "ios" ]]; then
  # Fontos: a @capacitor/cli@7 bugja miatt a `cap add ios --packagemanager SPM`
  # CocoaPods-ként próbálna szinkronizálni, ha a `dist` mappa már létezik előtte.
  rm -rf dist
  npx cap add ios --packagemanager SPM
fi

echo "==> [4/6] Webes felület (Vite) fordítása és szinkronizálása..."
if [[ -n "$API_URL" ]]; then
  echo "    Beállított API végpont: $API_URL"
  VITE_API_BASE="$API_URL" npm run build
else
  npm run build
fi
npx cap sync ios

echo "==> [5/6] Natív Swift plugin, Google Cast, ikon és Info.plist integrálása..."
node -e '
  const fs = require("fs");
  const pkgPath = "ios/App/CapApp-SPM/Package.swift";
  let s = fs.readFileSync(pkgPath, "utf8");
  s = s.replace(/\.iOS\(\.v1[0-5]\)/g, ".iOS(.v16)");
  if (!s.includes("JobbMintaCastKit")) {
    s = s.replace(
      /dependencies:\s*\[\s*/,
      "dependencies: [\n        .package(path: \"../../../ios-native/JobbMintaCastKit\"),\n        "
    );
    s = s.replace(
      /\.target\(\s*name:\s*"CapApp-SPM",\s*dependencies:\s*\[\s*/,
      ".target(\n            name: \"CapApp-SPM\",\n            dependencies: [\n                .product(name: \"JobbMintaCastKit\", package: \"JobbMintaCastKit\"),\n                "
    );
  }
  if (!s.includes("JobbMintaCastKit") || !s.includes(".product(name: \"JobbMintaCastKit\"")) {
    throw new Error("Nem sikerült bekötni a JobbMintaCastKit csomagot a CapApp-SPM Package.swift-be.");
  }
  fs.writeFileSync(pkgPath, s);

  const capSpmSwift = "ios/App/CapApp-SPM/Sources/CapApp-SPM/CapApp-SPM.swift";
  if (fs.existsSync(capSpmSwift)) {
    fs.writeFileSync(
      capSpmSwift,
      "@_exported import Capacitor\n@_exported import JobbMintaCastKit\npublic let isCapacitorApp = true\n"
    );
  }
'

cp ios-native/AppDelegate.swift ios/App/App/AppDelegate.swift

node -e '
  const fs = require("fs");
  const sbPath = "ios/App/App/Base.lproj/Main.storyboard";
  if (fs.existsSync(sbPath)) {
    let sb = fs.readFileSync(sbPath, "utf8");
    sb = sb.replace(
      /customClass="CAPBridgeViewController"([^>]*)customModule="Capacitor"/g,
      "customClass=\"JobbMintaViewController\"$1customModule=\"App\""
    );
    sb = sb.replace(
      /customModule="Capacitor"([^>]*)customClass="CAPBridgeViewController"/g,
      "customModule=\"App\"$1customClass=\"JobbMintaViewController\""
    );
    if (!sb.includes("JobbMintaViewController")) {
      throw new Error("Nem sikerült frissíteni a Main.storyboard kezdő nézetvezérlőjét.");
    }
    fs.writeFileSync(sbPath, sb);
  }
  const pbxPath = "ios/App/App.xcodeproj/project.pbxproj";
  if (fs.existsSync(pbxPath)) {
    let pbx = fs.readFileSync(pbxPath, "utf8");
    pbx = pbx.replace(/IPHONEOS_DEPLOYMENT_TARGET = 1[0-5]\.0;/g, "IPHONEOS_DEPLOYMENT_TARGET = 16.0;");
    fs.writeFileSync(pbxPath, pbx);
  }
'

PLIST="ios/App/App/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleDisplayName $APP_NAME" "$PLIST" 2>/dev/null || \
  /usr/libexec/PlistBuddy -c "Add :CFBundleDisplayName string $APP_NAME" "$PLIST"

/usr/libexec/PlistBuddy -c "Delete :NSAppTransportSecurity" "$PLIST" 2>/dev/null || true
/usr/libexec/PlistBuddy -c "Add :NSAppTransportSecurity dict" "$PLIST"
/usr/libexec/PlistBuddy -c "Add :NSAppTransportSecurity:NSAllowsArbitraryLoads bool true" "$PLIST"

/usr/libexec/PlistBuddy -c "Set :NSLocalNetworkUsageDescription A helyi hálózaton lévő Chromecast és TV eszközök kereséséhez szükséges." "$PLIST" 2>/dev/null || \
  /usr/libexec/PlistBuddy -c "Add :NSLocalNetworkUsageDescription string A helyi hálózaton lévő Chromecast és TV eszközök kereséséhez szükséges." "$PLIST"

/usr/libexec/PlistBuddy -c "Delete :NSBonjourServices" "$PLIST" 2>/dev/null || true
/usr/libexec/PlistBuddy -c "Add :NSBonjourServices array" "$PLIST"
/usr/libexec/PlistBuddy -c "Add :NSBonjourServices:0 string _googlecast._tcp" "$PLIST"
/usr/libexec/PlistBuddy -c "Add :NSBonjourServices:1 string _CC1AD845._googlecast._tcp" "$PLIST"

/usr/libexec/PlistBuddy -c "Delete :UIBackgroundModes" "$PLIST" 2>/dev/null || true
/usr/libexec/PlistBuddy -c "Add :UIBackgroundModes array" "$PLIST"
/usr/libexec/PlistBuddy -c "Add :UIBackgroundModes:0 string audio" "$PLIST"

ICONSET_DIR="ios/App/App/Assets.xcassets/AppIcon.appiconset"
if [[ -f "public/pwa-512x512.png" && -d "$ICONSET_DIR" ]]; then
  rm -f "$ICONSET_DIR"/*.png
  if command -v sips >/dev/null 2>&1; then
    sips -z 1024 1024 public/pwa-512x512.png --out "$ICONSET_DIR/AppIcon-512@2x.png" >/dev/null
  else
    cp public/pwa-512x512.png "$ICONSET_DIR/AppIcon-512@2x.png"
  fi
  cat > "$ICONSET_DIR/Contents.json" <<'EOF'
{
  "images" : [
    {
      "filename" : "AppIcon-512@2x.png",
      "idiom" : "universal",
      "platform" : "ios",
      "size" : "1024x1024"
    }
  ],
  "info" : {
    "author" : "xcode",
    "version" : 1
  }
}
EOF
fi

echo "==> [6/6] Aláíratlan iOS .ipa fordítása xcodebuild-del..."
WORK_TMP="$(mktemp -d)"
ARCHIVE_PATH="$WORK_TMP/${APP_NAME}.xcarchive"

xcodebuild -resolvePackageDependencies \
  -project ios/App/App.xcodeproj \
  -scheme App \
  CODE_SIGNING_ALLOWED=NO

xcodebuild clean archive \
  -project ios/App/App.xcodeproj \
  -scheme App \
  -configuration Release \
  -sdk iphoneos \
  -destination 'generic/platform=iOS' \
  -archivePath "$ARCHIVE_PATH" \
  IPHONEOS_DEPLOYMENT_TARGET=16.0 \
  CODE_SIGN_IDENTITY="" \
  CODE_SIGNING_REQUIRED=NO \
  CODE_SIGNING_ALLOWED=NO \
  DEVELOPMENT_TEAM=""

APP_BUNDLE="$(find "$ARCHIVE_PATH/Products/Applications" -maxdepth 1 -name '*.app' | head -n 1)"
if [[ -z "$APP_BUNDLE" || ! -d "$APP_BUNDLE" ]]; then
  echo "HIBA: Az .app csomag nem jött létre az archívumban."
  exit 1
fi

mkdir -p "$WORK_TMP/Payload"
cp -R "$APP_BUNDLE" "$WORK_TMP/Payload/"
rm -f "./${APP_NAME}.ipa"
(cd "$WORK_TMP" && zip -qry - Payload) > "./${APP_NAME}.ipa"
rm -rf "$WORK_TMP"

echo ""
echo "SIKERES iOS FORDÍTÁS!"
echo "Elkészült aláíratlan IPA: $(pwd)/${APP_NAME}.ipa"
