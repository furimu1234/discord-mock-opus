import { createContext } from 'react';

/** テストの操作の `beforeMs` の間、画面で強調する部品。 */
export interface ActionPreview {
  messageId: string;
  customId: string;
  /** セレクトメニューで選ぶ値。 */
  values?: string[];
}

/** テストがこれから押すボタンや選ぶセレクトメニュー。ないときは `null`。 */
export const ActionPreviewContext = createContext<ActionPreview | null>(null);
