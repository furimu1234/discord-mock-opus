// 配布用のビルド。Linux はシェルスクリプト、Windows は exe（zip とインストーラー）、Mac は app を release/ に作る。
// どれも画面とターミナルの 2 つのウインドウで起動する（Electron）。Linux は --no-window でウインドウなしでも起動できる。
// 使い方: pnpm dist [ターゲット...]（省略するとすべて）
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { packager } from '@electron/packager';
import { RELEASE_TARGETS as TARGETS, RELEASE_UNINSTALLER, releaseArchiveName, releaseInstallerName } from '../apps/desktop/src/release.ts';
import { buildDesktopApp, ELECTRON_VERSION, NAME, ROOT, VERSION } from './desktop-app.mjs';

const SERVER = join(ROOT, 'apps/server');
const OUT = join(ROOT, 'release');
const WORK = join(OUT, '.work');
const APP = join(WORK, 'app');

// Linux の --no-window で使う Node。ビルドに使う Node と同じ版を同梱する。
const NODE_VERSION = process.version;
const NODE_MAJOR = process.versions.node.split('.')[0];
const NODE_DIST = `https://nodejs.org/dist/${NODE_VERSION}`;
const NODE_CACHE = join(ROOT, '.local/node-dist', NODE_VERSION);

const { LEGAL_NOTICE, STATE_FILE_NAME } = await import(join(SERVER, 'dist/constants.js')).catch(() => {
  throw new Error('先に pnpm build を実行してください');
});

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} が失敗しました（終了コード ${result.status}）`);
}

/** `dir` から親へ順に node_modules を探し、パッケージの package.json を返す。 */
function findPackage(dir, name) {
  for (let current = dir; ; current = dirname(current)) {
    const manifest = join(current, 'node_modules', name, 'package.json');
    // pnpm では依存の依存が実体の隣にあるので、実体のパスを返す。
    if (existsSync(manifest)) return realpathSync(manifest);
    if (dirname(current) === current) throw new Error(`${name} が見つかりません`);
  }
}

// --- Node の公式配布 ---

let shasums;

async function fetchToCache(name) {
  const file = join(NODE_CACHE, name);
  if (existsSync(file)) return file;
  console.log(`ダウンロード: ${NODE_DIST}/${name}`);
  const response = await fetch(`${NODE_DIST}/${name}`);
  if (!response.ok) throw new Error(`${name} をダウンロードできません（${response.status}）`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, Buffer.from(await response.arrayBuffer()));
  return file;
}

/** Node の公式配布をダウンロードし、SHASUMS256.txt のハッシュと照合する。 */
async function nodeDist(name) {
  shasums ??= readFileSync(await fetchToCache('SHASUMS256.txt'), 'utf8');
  const file = await fetchToCache(name);
  const expected = shasums.split('\n').find((line) => line.endsWith(`  ${name}`))?.split(' ')[0];
  const actual = createHash('sha256').update(readFileSync(file)).digest('hex');
  if (!expected || expected !== actual) {
    rmSync(file);
    throw new Error(`${name} のハッシュが SHASUMS256.txt と一致しません`);
  }
  return file;
}

/** Linux の配布から、Node の実行ファイルと LICENSE を取り出す。 */
async function extractNode(arch, dest) {
  const dir = `node-${NODE_VERSION}-linux-${arch}`;
  const archive = await nodeDist(`${dir}.tar.xz`);
  const extracted = join(WORK, 'node', arch);
  rmSync(extracted, { recursive: true, force: true });
  mkdirSync(extracted, { recursive: true });
  run('tar', ['-xf', archive, '-C', extracted, '--strip-components=1', `${dir}/bin/node`, `${dir}/LICENSE`]);
  mkdirSync(dirname(dest), { recursive: true });
  cpSync(join(extracted, 'bin/node'), dest);
  return readFileSync(join(extracted, 'LICENSE'), 'utf8');
}

// --- ライセンス ---

/** Web UI が使うパッケージ。ワークスペースのパッケージは自分たちのコードなので除く。 */
function webPackages(dir = join(ROOT, 'apps/web'), found = new Map()) {
  const { dependencies = {} } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  for (const [name, range] of Object.entries(dependencies)) {
    if (String(range).startsWith('workspace:') || found.has(name)) continue;
    const manifest = findPackage(dir, name);
    found.set(name, manifest);
    webPackages(dirname(manifest), found);
  }
  return [...found.values()];
}

/** 同梱するパッケージのライセンスをまとめる。Electron（Chromium と Node を含む）のライセンスは、Electron の配布のファイルにある。 */
function thirdPartyLicenses(manifests, nodeLicense) {
  const sections = [...new Set(manifests)].sort().map((manifest) => {
    const dir = dirname(manifest);
    const { name, version, license } = JSON.parse(readFileSync(manifest, 'utf8'));
    const files = readdirSync(dir).filter((file) => /^(licen[cs]e|copying)/i.test(file));
    // opusscript は libopus を wasm として含むので、build の中の COPYING.libopus も載せる。
    const nested = existsSync(join(dir, 'build')) ? readdirSync(join(dir, 'build')).filter((file) => /^copying/i.test(file)).map((file) => `build/${file}`) : [];
    const texts = [...files, ...nested].map((file) => readFileSync(join(dir, file), 'utf8').trim());
    return [`${name}@${version} (${license})`, ...(texts.length ? texts : ['（ライセンスのファイルがありません）'])].join('\n\n');
  });
  const electron = `Electron ${ELECTRON_VERSION}\n\nElectron、Chromium、Node.js のライセンスは、同梱の LICENSE と LICENSES.chromium.html にあります。`;
  const node = nodeLicense ? [`Node.js ${NODE_VERSION}（--no-window で使う）\n\n${nodeLicense.trim()}`] : [];
  return `${[electron, ...node, ...sections].join(`\n\n${'='.repeat(80)}\n\n`)}\n`;
}

// --- 起動スクリプトと説明 ---

function linuxLauncher() {
  return `#!/bin/sh
# dismock を起動する。画面とターミナルの 2 つのウインドウを開く。
# --no-window を付けるとウインドウを開かず、表示された URL をブラウザで開いて使う（画面のない VPS など）。
# そのほかの引数は Mock にそのまま渡す（例: ./${NAME} --port 6471）。
set -eu
DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
APP="$DIR/lib/desktop/resources/app"
ELECTRON="$DIR/lib/desktop/${NAME}"
REQUIRED_NODE_MAJOR=${NODE_MAJOR}

quote() {
  printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\\\\\''/g")"
}

can_use_nix() {
  [ -z "\${DISMOCK_IN_NIX_SHELL:-}" ] && command -v nix-shell >/dev/null 2>&1
}

# NixOS: 同梱のものが動かないので、一時的な nix-shell のパッケージ（空白区切り）でこのスクリプトを実行し直す。
rerun_in_nix_shell() {
  PACKAGES="$1"
  shift
  COMMAND="exec sh $(quote "$0")"
  for ARG in "$@"; do COMMAND="$COMMAND $(quote "$ARG")"; done
  # shellcheck disable=SC2086
  DISMOCK_IN_NIX_SHELL=1 exec nix-shell -p $PACKAGES --run "$COMMAND"
}

# NixOS: 日本語と等幅のフォントを fontconfig に登録していないと文字化けするので、nixpkgs の Noto Sans CJK を加える。
add_fonts() {
  if command -v fc-list >/dev/null 2>&1 && [ -n "$(fc-list :lang=ja 2>/dev/null | head -n 1)" ]; then return 0; fi
  FONTS=$(nix-build '<nixpkgs>' -A noto-fonts-cjk-sans --no-out-link 2>/dev/null) || return 0
  CONF="$DIR/data/desktop/fonts.conf"
  BASE="\${FONTCONFIG_FILE:-/etc/fonts/fonts.conf}"
  [ "$BASE" = "$CONF" ] && BASE=/etc/fonts/fonts.conf
  mkdir -p "$DIR/data/desktop/fontconfig"
  cat > "$CONF" <<FONTS_CONF
<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig>
  <include ignore_missing="yes">$BASE</include>
  <dir>$FONTS/share/fonts</dir>
  <cachedir>$DIR/data/desktop/fontconfig</cachedir>
</fontconfig>
FONTS_CONF
  export FONTCONFIG_FILE="$CONF"
}

if [ "\${1:-}" = "--no-window" ]; then
  shift
  node_ok() {
    "$1" -e "process.exit(Number(process.versions.node.split('.')[0]) >= $REQUIRED_NODE_MAJOR ? 0 : 1)" >/dev/null 2>&1
  }
  if node_ok "$DIR/lib/node"; then
    NODE="$DIR/lib/node"
  elif command -v node >/dev/null 2>&1 && node_ok node; then
    NODE=node
  elif can_use_nix; then
    rerun_in_nix_shell "nodejs_$REQUIRED_NODE_MAJOR" --no-window "$@"
  else
    echo "Node.js $REQUIRED_NODE_MAJOR 以上が必要です。インストールしてから実行してください" >&2
    exit 1
  fi
  exec "$NODE" "$APP/server/dismock-server.cjs" --web "$APP/web" --data "$DIR/data/${STATE_FILE_NAME}" --media "$DIR/media" --coverage "$DIR/coverage" "$@"
fi

# VS Code のターミナルなどから起動すると Electron が Node として動いてしまうので、外す。
unset ELECTRON_RUN_AS_NODE
# ウインドウの位置を指定できるよう、Wayland でも X11（XWayland）で開く。
FLAGS="--ozone-platform=x11"
if ELECTRON_RUN_AS_NODE=1 "$ELECTRON" -e 0 >/dev/null 2>&1; then
  # chrome-sandbox を root の setuid にしていない環境で、ユーザー名前空間も使えないときは、サンドボックスを使わない。
  if ! { [ -u "$DIR/lib/desktop/chrome-sandbox" ] && [ "$(stat -c %u "$DIR/lib/desktop/chrome-sandbox")" = 0 ]; }; then
    if [ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null || echo 0)" = 1 ] || [ "$(cat /proc/sys/kernel/unprivileged_userns_clone 2>/dev/null || echo 1)" = 0 ]; then
      FLAGS="$FLAGS --no-sandbox"
    fi
  fi
  exec "$ELECTRON" $FLAGS -- --data-dir "$DIR" "$@"
elif command -v electron >/dev/null 2>&1; then
  if command -v nix-build >/dev/null 2>&1; then add_fonts; fi
  exec electron "$APP" $FLAGS -- --data-dir "$DIR" "$@"
elif can_use_nix; then
  rerun_in_nix_shell "electron fontconfig" "$@"
else
  echo "ウインドウを開けません（Electron に必要なライブラリがありません）。--no-window を付けるとブラウザで使えます" >&2
  exit 1
fi
`;
}

const WINDOWS_HELP = `画面とターミナルの 2 つのウインドウが開きます。どちらかを閉じると終了します。
ウインドウを表示するディスプレイは、管理画面の「ウインドウ」で変えられます。`;

const README = {
  linux: `dismock ${VERSION}

起動: ./${NAME}
${WINDOWS_HELP}
状態は data/、添付は media/、画面から保存したカバレッジは coverage/ に保存します。

同梱の Electron が動かない環境（NixOS など）では、PATH の electron を使い、なければ nix-shell で一時的に用意します。
画面のない環境では ./${NAME} --no-window で起動し、表示された URL をブラウザで開きます。Ctrl+C で終了します。

${LEGAL_NOTICE}
`,
  windows: `dismock ${VERSION}

起動: ${NAME}.exe をダブルクリックします。
${WINDOWS_HELP}
状態は exe と同じフォルダーの data\\、添付は media\\、画面から保存したカバレッジは coverage\\ に保存します。

署名のない exe なので、初回は「Windows によって PC が保護されました」と表示されることがあります。
「詳細情報」→「実行」で起動します。
管理画面から Bot を起動するには、Node.js ${NODE_MAJOR} 以上のインストールが必要です。
管理画面の「スタートメニューに追加」を押すと、スタートの検索で「dismock」と入力して起動できます。
インストーラー（${NAME}-${VERSION}-windows-<種類>-setup.exe）を使うと、インストールしてスタートメニューに登録できます。

${LEGAL_NOTICE}
`,
  windowsInstaller: `dismock ${VERSION}

起動: スタートメニューの「${NAME}」、またはスタートの検索で「${NAME}」と入力します。
${WINDOWS_HELP}
状態、添付、画面から保存したカバレッジは %APPDATA%\\${NAME}\\ に保存します。アンインストールしても残せます。
アップデートは、管理画面の「アップデートを確認」から行えます。
アンインストールは「設定」→「アプリ」→「インストールされているアプリ」の ${NAME} から行います。
管理画面から Bot を起動するには、Node.js ${NODE_MAJOR} 以上のインストールが必要です。

${LEGAL_NOTICE}
`,
  mac: `dismock ${VERSION}

起動: ${NAME}.app を開きます。
${WINDOWS_HELP}
状態、添付、画面から保存したカバレッジは ~/Library/Application Support/${NAME}/ に保存します。

Apple の公証を受けていないので、初回は開けないと表示されます。
「システム設定」→「プライバシーとセキュリティ」の「このまま開く」を押すか、ターミナルで次を実行します。
  xattr -dr com.apple.quarantine ${NAME}.app
管理画面から Bot を起動するには、Node.js ${NODE_MAJOR} 以上のインストールが必要です。

${LEGAL_NOTICE}
`,
};

/** zip を作る。実行権限と、Mac の app の中のシンボリックリンクを残すため、Python の zipfile を使う。 */
function zip(source, archive) {
  const script = `
import os, stat, sys, zipfile
source, archive = sys.argv[1], sys.argv[2]
base = os.path.dirname(source)
with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as z:
    def link(path):
        info = zipfile.ZipInfo(os.path.relpath(path, base))
        info.create_system = 3
        info.external_attr = (stat.S_IFLNK | 0o777) << 16
        z.writestr(info, os.readlink(path))
    for root, dirs, files in os.walk(source):
        dirs.sort()
        for name in list(dirs):
            if os.path.islink(os.path.join(root, name)):
                link(os.path.join(root, name))
                dirs.remove(name)
        for name in sorted(files):
            path = os.path.join(root, name)
            if os.path.islink(path):
                link(path)
            else:
                z.write(path, os.path.relpath(path, base))
`;
  run('python3', ['-c', script, source, archive]);
}

// --- Windows のインストーラー ---

/** インストール先。今のユーザーのフォルダーなので、管理者の権限は要らない。アップデートもここに上書きする。 */
const INSTALL_DIR = `$LOCALAPPDATA\\Programs\\${NAME}`;
/** 「アプリと機能」に表示する登録。 */
const UNINSTALL_KEY = `Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${NAME}`;
/** 次のインストールで同じ場所を使うための登録。 */
const INSTALL_KEY = `Software\\${NAME}`;

/** NSIS の文字列の中で特別な意味を持つ文字を逃がす。 */
const nsis = (text) => text.replaceAll('$', '$$$$').replaceAll('"', '$\\"').replaceAll('\n', '$\\r$\\n');

/** フォルダーの大きさ（KB）。「アプリと機能」に表示する。 */
function sizeInKb(path) {
  const stat = statSync(path);
  if (!stat.isDirectory()) return stat.size / 1024;
  return readdirSync(path).reduce((total, name) => total + sizeInKb(join(path, name)), 0);
}

/**
 * NSIS の台本。インストール先には配布版のファイルだけを置き、前の版やアンインストールで消すのも、それらの名前だけにする。
 * インストール先に利用者が別のフォルダーを選んでも、そのフォルダーの他のファイルは消さない。
 */
function installerScript(dir, outFile) {
  const entries = readdirSync(dir).sort();
  const remove = entries.map((name) =>
    statSync(join(dir, name)).isDirectory() ? `  RMDir /r "$INSTDIR\\${name}"` : `  Delete "$INSTDIR\\${name}"`,
  );
  const exe = `$INSTDIR\\${NAME}.exe`;
  const shortcut = `$SMPROGRAMS\\${NAME}.lnk`;
  const fileVersion = `${VERSION.split('-')[0]}.0`;
  const welcome = `${NAME} ${VERSION} をインストールします。Discord の Bot をテストするためのモックです。\n\n管理者の権限は要りません。状態や添付は %APPDATA%\\${NAME} に保存し、アンインストールしても残せます。\n\n${LEGAL_NOTICE}`;
  // `$APPDATA` はアンインストールのときに NSIS が展開するので、逃がさずに付ける。
  const removeData = `${nsis(`${NAME} のデータ（状態、添付、カバレッジ）も削除しますか？\n`)}$APPDATA\\${NAME}`;
  return `Unicode true
ManifestDPIAware true
!include "MUI2.nsh"

Name "${NAME}"
OutFile "${outFile}"
InstallDir "${INSTALL_DIR}"
InstallDirRegKey HKCU "${INSTALL_KEY}" "InstallDir"
RequestExecutionLevel user
SetCompressor /SOLID lzma
BrandingText "${NAME} ${VERSION}"

; インストール先は必ず dismock のフォルダーにする。利用者が選んだフォルダーに直接入れて、前の版のファイルと同じ名前の
; 利用者のファイル（resources など）を消さないようにする。画面なしの /D の指定にも、インストールの前に付ける。
Function EnsureAppDir
  StrCpy $0 $INSTDIR "" -${NAME.length + 1}
  StrCmp $0 "\\${NAME}" +2
  StrCpy $INSTDIR "$INSTDIR\\${NAME}"
FunctionEnd

!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TEXT "${nsis(welcome)}"
!define MUI_FINISHPAGE_RUN "${exe}"
!define MUI_FINISHPAGE_RUN_TEXT "${NAME} を起動する"
!insertmacro MUI_PAGE_WELCOME
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE EnsureAppDir
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "Japanese"

VIProductVersion "${fileVersion}"
VIAddVersionKey /LANG=\${LANG_JAPANESE} "ProductName" "${NAME}"
VIAddVersionKey /LANG=\${LANG_JAPANESE} "FileDescription" "${NAME} のインストーラー"
VIAddVersionKey /LANG=\${LANG_JAPANESE} "FileVersion" "${VERSION}"
VIAddVersionKey /LANG=\${LANG_JAPANESE} "ProductVersion" "${VERSION}"
VIAddVersionKey /LANG=\${LANG_JAPANESE} "CompanyName" "${NAME}"
VIAddVersionKey /LANG=\${LANG_JAPANESE} "LegalCopyright" "${nsis(LEGAL_NOTICE)}"

Section
  SetShellVarContext current
  Call EnsureAppDir
  ; 前の版のファイルを消してから入れる。消えずに残った古いファイルを読み込まないようにする。
${remove.join('\n')}
  SetOutPath "$INSTDIR"
  File /r "${dir}/*"
  WriteUninstaller "$INSTDIR\\${RELEASE_UNINSTALLER}"
  CreateShortcut "${shortcut}" "${exe}" "" "${exe}" 0
  WriteRegStr HKCU "${INSTALL_KEY}" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayName" "${NAME}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "Publisher" "${NAME}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayIcon" "${exe}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "UninstallString" '"$INSTDIR\\${RELEASE_UNINSTALLER}"'
  WriteRegStr HKCU "${UNINSTALL_KEY}" "QuietUninstallString" '"$INSTDIR\\${RELEASE_UNINSTALLER}" /S'
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoRepair" 1
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "EstimatedSize" ${Math.ceil(sizeInKb(dir))}
SectionEnd

Section "Uninstall"
  SetShellVarContext current
${remove.join('\n')}
  Delete "$INSTDIR\\${RELEASE_UNINSTALLER}"
  ; 空になったときだけ消す。利用者のファイルがあれば残す。
  RMDir "$INSTDIR"
  Delete "${shortcut}"
  DeleteRegKey HKCU "${UNINSTALL_KEY}"
  DeleteRegKey HKCU "${INSTALL_KEY}"
  ; データは既定では残す。画面なしのアンインストールでは尋ねずに残す。
  IfSilent keep
  MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "${removeData}" IDNO keep
  RMDir /r "$APPDATA\\${NAME}"
  keep:
SectionEnd
`;
}

/** Windows のインストーラーを作る。台本は UTF-8 の BOM 付きで書き、makensis に Unicode として読ませる。 */
function buildInstaller(dir, stage, target) {
  const installer = join(OUT, releaseInstallerName(VERSION, target));
  const script = join(stage, 'installer.nsi');
  writeFileSync(script, `\uFEFF${installerScript(dir, installer)}`);
  const result = spawnSync('makensis', ['-V2', '-WX', '-INPUTCHARSET', 'UTF8', script], { stdio: 'inherit' });
  if (result.error?.code === 'ENOENT') throw new Error('makensis が必要です。nix-shell の中で実行してください');
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`makensis が失敗しました（終了コード ${result.status}）`);
  return installer;
}

// --- ターゲットごとの組み立て ---

/** ターゲットの配布物。Windows は zip とインストーラーの 2 つ。 */
async function buildTarget(target, manifests) {
  const { os, platform, arch } = TARGETS[target];
  const stage = join(WORK, target);
  const dir = join(stage, NAME);
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(stage, { recursive: true });
  const archive = join(OUT, releaseArchiveName(VERSION, target));
  const [packaged] = await packager({
    dir: APP,
    out: join(stage, 'packager'),
    name: NAME,
    executableName: NAME,
    appVersion: VERSION,
    appBundleId: `local.${NAME}`,
    // exe のプロパティに表示する。作者の名前の代わりに製品名を入れる。
    win32metadata: { CompanyName: NAME, ProductName: NAME, FileDescription: NAME },
    platform,
    arch,
    electronVersion: ELECTRON_VERSION,
    // Mock は Electron を Node として起動し、ファイルとして読むので、asar にまとめない。
    asar: false,
    prune: false,
    overwrite: true,
    quiet: true,
  });

  if (os === 'linux') {
    mkdirSync(join(dir, 'lib'), { recursive: true });
    renameSync(packaged, join(dir, 'lib/desktop'));
    const nodeLicense = await extractNode(arch, join(dir, 'lib/node'));
    writeFileSync(join(dir, NAME), linuxLauncher());
    chmodSync(join(dir, NAME), 0o755);
    writeFileSync(join(dir, 'THIRD_PARTY_LICENSES.txt'), thirdPartyLicenses(manifests, nodeLicense));
    writeFileSync(join(dir, 'README.txt'), README.linux);
    run('tar', ['-czf', archive, '-C', stage, NAME]);
    return [archive];
  }

  renameSync(packaged, dir);
  if (os === 'mac') {
    // arm64 の Mac は署名のない実行ファイルを起動しない。packager が書き換えた app を、中のものも含めてアドホック署名する。
    run('rcodesign', ['sign', join(dir, `${NAME}.app`)]);
  }
  writeFileSync(join(dir, 'THIRD_PARTY_LICENSES.txt'), thirdPartyLicenses(manifests));
  writeFileSync(join(dir, 'README.txt'), README[os]);
  zip(dir, archive);
  if (os !== 'windows') return [archive];
  // zip は 0.1.5 以前のアップデートと、インストールせずに使う人のために残す。
  writeFileSync(join(dir, 'README.txt'), README.windowsInstaller);
  return [archive, buildInstaller(dir, stage, target)];
}

async function main() {
  const requested = process.argv.slice(2);
  const unknown = requested.filter((target) => !(target in TARGETS));
  if (unknown.length) throw new Error(`知らないターゲット: ${unknown.join(', ')}（${Object.keys(TARGETS).join(', ')}）`);
  const targets = requested.length ? requested : Object.keys(TARGETS);

  rmSync(WORK, { recursive: true, force: true });
  mkdirSync(WORK, { recursive: true });
  const manifests = [...(await buildDesktopApp(APP)), ...webPackages()];

  const built = [];
  for (const target of targets) {
    console.log(`\n== ${target}`);
    built.push(...(await buildTarget(target, manifests)));
  }
  rmSync(WORK, { recursive: true, force: true });
  console.log(`\n${built.map((file) => relative(ROOT, file)).join('\n')}`);
}

main().catch((error) => {
  console.error(`配布用のビルドに失敗しました: ${error.message}`);
  process.exit(1);
});
