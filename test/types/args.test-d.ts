// `test` の `args` の定義から、テスト関数の `args` の型が決まることを tsc で確かめる。実行はしない。
import { test, type TestArgValues } from '../../packages/test/dist/index.js';
import { RELAY_ARGS } from '../fixtures/args-bot/args.ts';

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const expectType = <T extends true>(): T | undefined => undefined;

test(
  '種類ごとの値の型',
  {
    args: {
      rounds: { type: 'number', default: 3, min: 1, integer: true },
      title: { type: 'string', placeholder: 'タイトル' },
      dryRun: { type: 'boolean' },
      mode: { type: 'select', options: ['normal', 'hard'] },
      level: { type: 'select', options: [{ value: 'easy' }, { value: 'expert', label: '上級' }] },
    },
  },
  async ({ args }) => {
    expectType<Equal<typeof args, { rounds: number; title: string; dryRun: boolean; mode: 'normal' | 'hard'; level: 'easy' | 'expert' }>>();
  },
);

test('定数に分けた定義', { args: RELAY_ARGS }, async ({ args }) => {
  expectType<Equal<typeof args, TestArgValues<typeof RELAY_ARGS>>>();
  expectType<Equal<typeof args.mode, 'normal' | 'hard'>>();
});

test('引数のないテスト', {}, async ({ args }) => {
  expectType<Equal<typeof args, Record<never, never>>>();
});

test('ほかのオプションと一緒に使う', { users: 'alice', timeout: 1_000, args: { n: { type: 'number' } } }, async ({ actor, args }) => {
  expectType<Equal<typeof args.n, number>>();
  await actor.sendMessage(String(args.n));
});

// @ts-expect-error 種類（type）のない定義はエラー
test('種類のない定義', { args: { n: { label: 'n' } } }, async () => {});

// @ts-expect-error 選択肢のない select はエラー
test('選択肢のない select', { args: { mode: { type: 'select' } } }, async () => {});

test('定義にない引数は読めない', { args: { n: { type: 'number' } } }, async ({ args }) => {
  // @ts-expect-error 定義にない名前
  return args.m;
});

test('select の値を別の値と比べるとエラー', { args: { mode: { type: 'select', options: ['a', 'b'] } } }, async ({ args }) => {
  // @ts-expect-error 選択肢にない値との比較
  return args.mode === 'c';
});
