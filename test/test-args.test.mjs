// テストの引数の値をそろえて確かめる resolveTestArgs のテスト。画面、Mock、Bot のプロセスが同じ関数を使う。
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { formatTestArgErrors, resolveTestArgs, testArgOptions } from '../apps/server/dist/constants.js';

const ROUNDS = { type: 'number', default: 3, min: 1, max: 10, integer: true };
const RATIO = { type: 'number', default: 0.5 };
const REQUIRED = { type: 'number', min: 0 };
const TITLE = { type: 'string', placeholder: 'タイトル' };
const NAMED = { type: 'string', default: 'relay' };
const DRY_RUN = { type: 'boolean' };
const LOUD = { type: 'boolean', default: true };
const MODE = { type: 'select', options: ['normal', { value: 'hard', label: 'ハード' }] };
const LEVEL = { type: 'select', options: ['easy', 'normal'], default: 'normal' };

const DEFINITIONS = { rounds: ROUNDS, ratio: RATIO, title: TITLE, named: NAMED, dryRun: DRY_RUN, loud: LOUD, mode: MODE, level: LEVEL };

describe('resolveTestArgs', () => {
  test('入力がなければ既定値を使い、省略した既定値は種類ごとの値にする', () => {
    const { values, errors } = resolveTestArgs(DEFINITIONS);
    assert.deepEqual(errors, {});
    assert.deepEqual(values, {
      rounds: ROUNDS.default,
      ratio: RATIO.default,
      title: '',
      named: NAMED.default,
      dryRun: false,
      loud: LOUD.default,
      mode: testArgOptions(MODE)[0].value,
      level: LEVEL.default,
    });
  });

  test('引数のないテストは空の値になる', () => {
    assert.deepEqual(resolveTestArgs(undefined), { values: {}, errors: {} });
    assert.deepEqual(resolveTestArgs({}), { values: {}, errors: {} });
  });

  test('数値と真偽値は文字列の入力も受け付ける', () => {
    const rounds = ROUNDS.min + 1;
    const { values, errors } = resolveTestArgs(DEFINITIONS, { rounds: ` ${rounds} `, ratio: '0.25', dryRun: 'true', loud: 'false' });
    assert.deepEqual(errors, {});
    assert.equal(values.rounds, rounds);
    assert.equal(values.ratio, 0.25);
    assert.equal(values.dryRun, true);
    assert.equal(values.loud, false);
  });

  test('数値の範囲の境界は受け付け、外はエラーにする', () => {
    assert.deepEqual(resolveTestArgs({ rounds: ROUNDS }, { rounds: ROUNDS.min }).errors, {});
    assert.deepEqual(resolveTestArgs({ rounds: ROUNDS }, { rounds: ROUNDS.max }).errors, {});
    assert.ok(resolveTestArgs({ rounds: ROUNDS }, { rounds: ROUNDS.min - 1 }).errors.rounds);
    assert.ok(resolveTestArgs({ rounds: ROUNDS }, { rounds: ROUNDS.max + 1 }).errors.rounds);
  });

  test('整数の引数は小数をエラーにする', () => {
    const { values, errors } = resolveTestArgs({ rounds: ROUNDS }, { rounds: ROUNDS.min + 0.5 });
    assert.ok(errors.rounds);
    assert.equal('rounds' in values, false);
  });

  test('数値は未入力と数値でない入力をエラーにする', () => {
    assert.ok(resolveTestArgs({ rounds: ROUNDS }, { rounds: '' }).errors.rounds);
    assert.ok(resolveTestArgs({ rounds: ROUNDS }, { rounds: 'abc' }).errors.rounds);
    assert.ok(resolveTestArgs({ required: REQUIRED }).errors.required, '既定値のない数値は入力が必要');
  });

  test('真偽値は true と false 以外の文字列をエラーにする', () => {
    assert.ok(resolveTestArgs({ dryRun: DRY_RUN }, { dryRun: 'yes' }).errors.dryRun);
  });

  test('選択肢は値で選び、選択肢にない値はエラーにする', () => {
    const [, hard] = testArgOptions(MODE);
    assert.equal(resolveTestArgs({ mode: MODE }, { mode: hard.value }).values.mode, hard.value);
    assert.ok(resolveTestArgs({ mode: MODE }, { mode: hard.label }).errors.mode, '表示の名前では選べない');
  });

  test('定義にない名前の入力はエラーにする', () => {
    const { errors } = resolveTestArgs({ rounds: ROUNDS }, { round: ROUNDS.min });
    assert.deepEqual(Object.keys(errors), ['round']);
  });

  test('エラーは名前と理由を並べた 1 行にする', () => {
    const { errors } = resolveTestArgs({ rounds: ROUNDS, required: REQUIRED }, { rounds: ROUNDS.max + 1 });
    const text = formatTestArgErrors(errors);
    for (const [name, error] of Object.entries(errors)) assert.ok(text.includes(`${name}: ${error}`));
  });
});

describe('testArgOptions', () => {
  test('文字列の選択肢は値と表示を同じにし、表示のない選択肢は値を表示する', () => {
    assert.deepEqual(testArgOptions({ type: 'select', options: ['a', { value: 'b' }, { value: 'c', label: 'C' }] }), [
      { value: 'a', label: 'a' },
      { value: 'b', label: 'b' },
      { value: 'c', label: 'C' },
    ]);
  });
});
