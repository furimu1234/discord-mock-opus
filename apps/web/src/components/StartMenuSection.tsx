import { useEffect, useState } from 'react';
import { DESKTOP_BRIDGE_KEY, type DesktopBridge, type DesktopStartMenu } from '@dismock/desktop/bridge';

/** 配布版のウインドウで開いたときだけある、ウインドウの操作。ブラウザでは `undefined`。 */
const desktop = (window as unknown as Partial<Record<string, DesktopBridge>>)[DESKTOP_BRIDGE_KEY];

/** Windows のスタートメニューへの追加。Windows の配布版のウインドウでだけ表示する。 */
export function StartMenuSection({ onError }: { onError: (message: string) => void }) {
  const [status, setStatus] = useState<DesktopStartMenu | null>(null);

  useEffect(() => {
    desktop?.startMenu().then(setStatus, (error: Error) => onError(error.message));
  }, [onError]);

  if (!desktop || !status?.supported) return null;
  const call = (action: Promise<DesktopStartMenu>) => action.then(setStatus, (error: Error) => onError(error.message));

  return (
    <section className="admin-section">
      <div className="admin-section-header">
        <h2>スタートメニュー</h2>
        <small>
          {status.added
            ? '追加済みです。スタートの検索で「dismock」と入力すると起動できます。'
            : 'スタートメニューに追加すると、スタートの検索で「dismock」と入力して起動できます。'}
        </small>
        {status.added
          ? <button type="button" className="button secondary" onClick={() => void call(desktop.removeFromStartMenu())}>スタートメニューから削除</button>
          : <button type="button" className="button primary" onClick={() => void call(desktop.addToStartMenu())}>スタートメニューに追加</button>}
      </div>
    </section>
  );
}
