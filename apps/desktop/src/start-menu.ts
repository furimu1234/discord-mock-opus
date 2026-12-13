// Windows のスタートメニューのショートカット。スタートの検索で dismock を見つけられるようにする。
import { existsSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { app, shell } from 'electron';
import type { DesktopStartMenu } from './bridge.js';
import { RELEASE_UNINSTALLER } from './release.js';

/** タスクバーとスタートメニューで dismock を表す ID。ショートカットにも同じ ID を付ける。 */
export const APP_USER_MODEL_ID = 'dismock';
const SHORTCUT_FILE_NAME = 'dismock.lnk';
const SHORTCUT_DESCRIPTION = 'dismock（Discord Bot のテスト用のモック）';

const packagedWindows = () => process.platform === 'win32' && app.isPackaged;

/** インストーラーでインストールした Windows の配布版。zip を展開した版と区別する。 */
export const isInstalled = () => packagedWindows() && existsSync(join(dirname(process.execPath), RELEASE_UNINSTALLER));

/**
 * 画面からスタートメニューに置けるのは、zip を展開した Windows の配布版だけ。
 * インストールした版はインストーラーが置き、アンインストールで消すので、画面には出さない。開発中の Electron も置かない。
 */
const supported = () => packagedWindows() && !isInstalled();

/** 今のユーザーのスタートメニューのプログラムのフォルダー。管理者の権限は要らない。 */
const shortcutPath = () => join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', SHORTCUT_FILE_NAME);

function writeShortcut(): void {
  const ok = shell.writeShortcutLink(shortcutPath(), 'create', {
    target: process.execPath,
    cwd: dirname(process.execPath),
    description: SHORTCUT_DESCRIPTION,
    icon: process.execPath,
    iconIndex: 0,
    appUserModelId: APP_USER_MODEL_ID,
  });
  if (!ok) throw new Error('スタートメニューにショートカットを作れません');
}

export function startMenuStatus(): DesktopStartMenu {
  return { supported: supported(), added: supported() && existsSync(shortcutPath()) };
}

export function addToStartMenu(): DesktopStartMenu {
  if (!supported()) throw new Error('スタートメニューに追加できるのは Windows の配布版だけです');
  writeShortcut();
  return startMenuStatus();
}

export function removeFromStartMenu(): DesktopStartMenu {
  if (supported()) rmSync(shortcutPath(), { force: true });
  return startMenuStatus();
}

/**
 * 追加済みのショートカットが別の場所の exe を指していたら（フォルダーを移したときなど）、今の exe に向け直す。
 * インストーラーが置いたショートカットにはアプリの ID がないので、ここで付ける。
 */
export function refreshStartMenu(): void {
  if (!packagedWindows() || !existsSync(shortcutPath())) return;
  try {
    const link = shell.readShortcutLink(shortcutPath());
    if (link.target === process.execPath && link.appUserModelId === APP_USER_MODEL_ID) return;
  } catch {
    // 読めないショートカットは作り直す。
  }
  try {
    writeShortcut();
  } catch {
    // 起動は止めない。管理画面から追加し直せる。
  }
}
