import { appendFileSync } from 'node:fs';
import { test } from '@dismock/test';
import { ARGS_OUT_ENV, RELAY_ARGS } from '../args.ts';

/** テスト関数が受け取った引数を、e2e のテストが読めるよう 1 行ずつ書き出す。 */
const record = (name: string, args: unknown) => {
  const file = process.env[ARGS_OUT_ENV];
  if (file) appendFileSync(file, `${JSON.stringify({ name, args })}\n`);
};

test('個室リレー', { args: RELAY_ARGS }, async ({ args }) => {
  record('個室リレー', args);
});

test('引数なし', {}, async ({ args }) => {
  record('引数なし', args);
});
