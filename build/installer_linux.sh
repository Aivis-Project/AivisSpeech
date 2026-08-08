#!/usr/bin/env bash
# AivisSpeech Installer Script (Custom for Forked Linux AppImage)

set -euo pipefail
IFS=$'\n\t'

cat << 'BANNER'
+-+-+-+-+-+-+-+-+

|A|i|v|i|s|S|p|e|e|c|h|
+-+-+-+-+-+-+-+-+-+-+-+-+-+

        |I|n|s|t|a|l|l|e|r|
+-+-+-+-+-+-+-+-+-+-+-+-+-+

|f|o|r| |L|i|n|u|x|
+-+-+-+-+-+-+-+-+-+
BANNER


REPO_URL=${REPO_URL:-https://github.com/schnee-and-tetra/AivisSpeech}
VERSION=${VERSION:-} # 空の場合は自動で最新リリースを取得します

APP_DIR=${APP_DIR:-$HOME/.aivisspeech}
FORCE_INSTALL=${FORCE_INSTALL:-}

DESKTOP_ENTRY_INSTALL_DIR=${DESKTOP_ENTRY_INSTALL_DIR:-$HOME/.local/share/applications}
ICON_INSTALL_DIR=${ICON_INSTALL_DIR:-$HOME/.local/share/icons/hicolor/512x512/apps}

echo "[+] Checking installer prerequisites..."

# curl の存在チェック
if ! command -v curl &> /dev/null; then
    echo "[!] Command 'curl' not found. Please install curl first." && exit 1
fi

# 最新バージョンの自動取得
LATEST_RELEASE_URL=$REPO_URL/releases/latest
if [ -z "${VERSION}" ]; then
    echo "[+] Checking the latest version..."
    RELEASE_TAG_URL=$(curl -fsSL -o /dev/null -w '%{url_effective}' "${LATEST_RELEASE_URL}")
    VERSION=$(echo "${RELEASE_TAG_URL}" | sed 's#.*/tag/##')
    echo "[-] Install version: ${VERSION} (latest)"
else
    echo "[-] Install version: ${VERSION}"
fi

# すでにインストールされている場合の確認
APPIMAGE_NAME="AivisSpeech-${VERSION}.AppImage"
if [ "$FORCE_INSTALL" != "1" ] && [ -f "${APP_DIR}/${APPIMAGE_NAME}" ]; then
    echo "[*] AivisSpeech already installed in '${APP_DIR}/${APPIMAGE_NAME}'."
    while true; do
        read -r -p "[*] Replace?(y/n): " yn
        case "$yn" in
            [Yy]*) break ;;
            [Nn]*) exit 0 ;;
            *) echo "[*] Please answer y(es) or n(o)." ;;
        esac
    done
fi

# ダウンロードと配置
echo "[-] Install directory: ${APP_DIR}"
mkdir -p "${APP_DIR}"
cd "${APP_DIR}"

DOWNLOAD_URL="${REPO_URL}/releases/download/${VERSION}/${APPIMAGE_NAME}"
echo "[+] Downloading ${DOWNLOAD_URL}..."

# 一時ファイルとしてダウンロードし、成功したら置き換える
curl --fail -L -o "${APPIMAGE_NAME}.tmp" "${DOWNLOAD_URL}"
mv "${APPIMAGE_NAME}.tmp" "${APPIMAGE_NAME}"
chmod +x "${APPIMAGE_NAME}" # 実行権限を付与

# デスクトップメニューへの登録（ショートカット作成）
echo "[+] Creating desktop entry..."

# アイコン画像用のディレクトリ作成
mkdir -p "${ICON_INSTALL_DIR}"
curl -fsSL -o "${ICON_INSTALL_DIR}/aivisspeech.png" "${REPO_URL}/raw/refs/heads/master/public/icon.png"

# .desktop ファイルの生成
mkdir -p "${DESKTOP_ENTRY_INSTALL_DIR}"
cat << EOS > "${DESKTOP_ENTRY_INSTALL_DIR}/aivisspeech.desktop"
[Desktop Entry]
Type=Application
Name=AivisSpeech
Comment=AI Voice Imitation System - Text to Speech Software
Exec=${APP_DIR}/${APPIMAGE_NAME}
Icon=aivisspeech
Terminal=false
Categories=Utility;AudioVideo;Audio;
EOS

echo "[+] Installation complete!"
echo "[-] You can now launch AivisSpeech from your application menu."
