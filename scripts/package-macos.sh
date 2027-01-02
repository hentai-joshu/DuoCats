#!/bin/bash
set -euo pipefail

usage() {
  echo "用法: $0 <输出目录> [release 二进制绝对路径]" >&2
  echo "未提供二进制时使用 app/target/release/duo-cats。" >&2
}

if [[ $# -lt 1 || $# -gt 2 ]]; then
  usage
  exit 64
fi

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd)"
APP_SRC="$ROOT/app"
CONFIG="$APP_SRC/tauri.conf.json"
MAC_CONFIG="$APP_SRC/tauri.macos.conf.json"
CARGO_TOML="$APP_SRC/Cargo.toml"
ICON="$APP_SRC/icons/icon.icns"
LICENSE="$ROOT/LICENSE"
UPSTREAM_LICENSE="$ROOT/src/upstream-license.txt"
OUT_ARG="$1"
BIN="${2:-$APP_SRC/target/release/duo-cats}"

if [[ "$BIN" != /* ]]; then
  echo "错误：release 二进制路径必须是绝对路径：$BIN" >&2
  exit 64
fi
if [[ ! -f "$BIN" || ! -x "$BIN" ]]; then
  echo "错误：找不到可执行的 release 二进制：$BIN" >&2
  exit 66
fi
for input in "$CONFIG" "$CARGO_TOML" "$ICON" "$LICENSE" "$UPSTREAM_LICENSE"; do
  if [[ ! -f "$input" ]]; then
    echo "错误：缺少打包输入文件：$input" >&2
    exit 66
  fi
done

if ! mkdir -p -- "$OUT_ARG"; then
  echo "错误：无法创建输出目录：$OUT_ARG" >&2
  exit 73
fi
OUT="$(cd -- "$OUT_ARG" && pwd)"

VERSION="$(/usr/bin/plutil -extract version raw -o - "$CONFIG")"
BUNDLE_ID="$(/usr/bin/plutil -extract identifier raw -o - "$CONFIG")"
if [[ -z "$VERSION" || -z "$BUNDLE_ID" ]]; then
  echo "错误：Tauri 配置缺少 version 或 identifier。" >&2
  exit 65
fi
if [[ "$BUNDLE_ID" == "io.github.duocats.app" || "$BUNDLE_ID" == "io.github.duocats.personal" ]]; then
  echo "错误：个人版必须使用独立于稳定版和 0.2.0 的 Bundle ID：$BUNDLE_ID" >&2
  exit 65
fi
if [[ -f "$MAC_CONFIG" ]]; then
  MAC_VERSION="$(/usr/bin/plutil -extract version raw -o - "$MAC_CONFIG")"
  MAC_BUNDLE_ID="$(/usr/bin/plutil -extract identifier raw -o - "$MAC_CONFIG")"
  if [[ "$MAC_VERSION" != "$VERSION" || "$MAC_BUNDLE_ID" != "$BUNDLE_ID" ]]; then
    echo "错误：tauri.conf.json 与 tauri.macos.conf.json 的版本或 Bundle ID 不一致。" >&2
    exit 65
  fi
fi
CARGO_VERSION="$(/usr/bin/awk '
  /^\[package\]$/ { in_package=1; next }
  /^\[/ { in_package=0 }
  in_package && /^version[[:space:]]*=/ {
    line=$0
    sub(/^[^"]*"/, "", line)
    sub(/".*$/, "", line)
    print line
    exit
  }
' "$CARGO_TOML")"
if [[ -z "$CARGO_VERSION" || "$CARGO_VERSION" != "$VERSION" ]]; then
  echo "错误：Cargo.toml 版本（${CARGO_VERSION:-缺失}）与配置版本（$VERSION）不一致。" >&2
  exit 65
fi

APP_NAME="DuoCats-Personal"
APP="$OUT/$APP_NAME.app"
ZIP="$OUT/${APP_NAME}-macOS-${VERSION}.zip"

if [[ -e "$APP" || -L "$APP" || -e "$ZIP" || -L "$ZIP" ]]; then
  echo "错误：目标已存在，不会覆盖旧包：" >&2
  [[ -e "$APP" || -L "$APP" ]] && echo "  $APP" >&2
  [[ -e "$ZIP" || -L "$ZIP" ]] && echo "  $ZIP" >&2
  echo "请换一个输出目录。" >&2
  exit 73
fi

WORK="$(mktemp -d "$OUT/.duocats-package.XXXXXX")"
cleanup() {
  [[ "$WORK" == "$OUT"/.duocats-package.?????? && ! -L "$WORK" ]] && rm -rf -- "${WORK:?}"
}
trap cleanup EXIT

STAGE="$WORK/$APP_NAME.app"
CONTENTS="$STAGE/Contents"
mkdir -p "$CONTENTS/MacOS" "$CONTENTS/Resources"

install -m 755 "$BIN" "$CONTENTS/MacOS/duo-cats"
install -m 644 "$ICON" "$CONTENTS/Resources/icon.icns"
install -m 644 "$LICENSE" "$CONTENTS/Resources/LICENSE"
install -m 644 "$UPSTREAM_LICENSE" "$CONTENTS/Resources/upstream-license.txt"
install -m 644 "$ROOT/src/vendor/"*.LICENSE.md "$CONTENTS/Resources/"
install -m 644 "$ROOT/src/vendor/zcool-kuaile/LICENSE" "$CONTENTS/Resources/font-LICENSE.txt"
install -m 644 "$ROOT/src/calls/SOURCES.md" "$CONTENTS/Resources/audio-SOURCES.md"

cat > "$CONTENTS/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>zh_CN</string>
  <key>CFBundleDisplayName</key>
  <string>$APP_NAME</string>
  <key>CFBundleExecutable</key>
  <string>duo-cats</string>
  <key>CFBundleIconFile</key>
  <string>icon.icns</string>
  <key>CFBundleIdentifier</key>
  <string>$BUNDLE_ID</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>$APP_NAME</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>$VERSION</string>
  <key>CFBundleVersion</key>
  <string>$VERSION</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSLocalNetworkUsageDescription</key>
  <string>用于和已配对的另一台电脑在同一局域网内直接同步小猫互动。</string>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSPrincipalClass</key>
  <string>NSApplication</string>
</dict>
</plist>
EOF

/usr/bin/plutil -lint "$CONTENTS/Info.plist" >/dev/null

for resource in LICENSE upstream-license.txt; do
  if [[ ! -s "$CONTENTS/Resources/$resource" ]]; then
    echo "错误：Mac bundle 缺少许可证资源：$resource" >&2
    exit 65
  fi
done

/usr/bin/codesign --force --deep --sign - --timestamp=none "$STAGE"
/usr/bin/codesign --verify --deep --strict --verbose=2 "$STAGE"

ZIP_STAGE="$WORK/${APP_NAME}-macOS-${VERSION}.zip"
/usr/bin/ditto -c -k --sequesterRsrc --keepParent "$STAGE" "$ZIP_STAGE"
/usr/bin/unzip -tq "$ZIP_STAGE" >/dev/null

if [[ -e "$APP" || -L "$APP" || -e "$ZIP" || -L "$ZIP" ]]; then
  echo "错误：打包期间出现同名目标，不会覆盖旧包。" >&2
  exit 73
fi
mv "$STAGE" "$APP"
mv "$ZIP_STAGE" "$ZIP"

echo "已生成：$APP"
echo "已生成：$ZIP"
echo "Bundle ID：$BUNDLE_ID"
echo "版本：$VERSION"
