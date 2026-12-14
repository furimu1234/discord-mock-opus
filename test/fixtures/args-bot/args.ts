import type { TestArgDefinitions } from '@dismock/test';

/**
 * e2e のテストで使う引数の定義。fixture のテストと、それを実行する test/test-args.e2e.test.mjs の両方が読み込む。
 * Node の型の除去でそのまま読み込めるよう、型の構文は `import type` と `satisfies` だけにする。
 */
export const RELAY_ARGS = {
  rounds: { type: 'number', label: 'ラウンド数', default: 3, min: 1, max: 10, integer: true },
  seconds: { type: 'number', label: 'ラウンド秒数', default: 30, min: 5 },
  mode: { type: 'select', label: 'モード', options: ['normal', { value: 'hard', label: 'ハード' }], default: 'normal' },
  title: { type: 'string', label: 'タイトル', placeholder: '個室リレー' },
  dryRun: { type: 'boolean', label: '送信しない' },
} as const satisfies TestArgDefinitions;

/** テスト関数が受け取った引数を書き出すファイルの環境変数。 */
export const ARGS_OUT_ENV = 'DISMOCK_ARGS_OUT';
