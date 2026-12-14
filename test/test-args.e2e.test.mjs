// テストの引数を、CLI、画面からの実行（エージェント）、dismock serve の 3 つの経路で確かめる。
// Mock と fixture の Bot を実際に起動する。先に `pnpm build` が要る。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { resolveTestArgs, testArgOptions, URL_LINE_PREFIX } from '../apps/server/dist/constants.js';
import { ARGS_OUT_ENV, RELAY_ARGS } from './fixtures/args-bot/args.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MOCK_CLI = join(ROOT, 'apps/server/dist/cli.js');
const DISMOCK = join(ROOT, 'packages/test/bin/dismock.js');
const FIXTURE = join(ROOT, 'test/fixtures/args-bot');
const TOKEN = 'dismock-args-e2e-token-0001';
const SERVE_PREFIX = 'dismock serve: ';
const RELAY = '個室リレー';
const PLAIN = '引数なし';
/** 起動と実行を待つ時間。Bot の起動に数秒かかる。 */
const WAIT_MS = 60_000;
const POLL_MS = 200;

const DEFAULTS = resolveTestArgs(RELAY_ARGS).values;

let work;
let project;
let mockUrl;
const children = [];

function start(args, options = {}) {
  const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'], ...options });
  child.output = '';
  child.stdout.on('data', (chunk) => (child.output += chunk));
  child.stderr.on('data', (chunk) => (child.output += chunk));
  children.push(child);
  return child;
}

const exited = (child) => new Promise((done) => (child.exitCode !== null ? done(child.exitCode) : child.once('exit', (code) => done(code))));

async function stop(child) {
  if (child.exitCode !== null) return;
  child.kill('SIGTERM');
  await exited(child);
}

async function waitFor(check, message) {
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`待ちきれませんでした: ${message}`);
    await new Promise((done) => setTimeout(done, POLL_MS));
  }
}

const env = (extra = {}) => ({ ...process.env, DISMOCK_URL: mockUrl, DISMOCK_TOKEN: TOKEN, [ARGS_OUT_ENV]: join(work, 'args.jsonl'), ...extra });

async function api(method, path, body) {
  const response = await fetch(`${mockUrl}/api/mock${path}`, {
    method,
    headers: { authorization: `Bot ${TOKEN}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => null);
  return { status: response.status, data };
}

/** テスト関数が書き出した引数。`name` のテストの最後の 1 件。 */
function recorded(name) {
  const file = join(work, 'args.jsonl');
  if (!existsSync(file)) return undefined;
  const lines = readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
  return lines.filter((line) => line.name === name).at(-1)?.args;
}

const clearRecorded = () => writeFileSync(join(work, 'args.jsonl'), '');

function runCli(args) {
  const child = start([DISMOCK, 'test', ...args], { cwd: project, env: env() });
  return exited(child).then((code) => ({ code, output: child.output }));
}

/** Mock に登録されたプロジェクトのテスト。 */
async function registered(name) {
  const { data } = await api('GET', '/tests');
  const found = data?.projects?.find((p) => p.name === name);
  return found && data.activeBot === name ? { tests: found.tests, snapshot: data } : undefined;
}

/** 画面と同じ API でテストを実行し、終わるのを待って結果を返す。 */
async function runFromScreen(name, ids, args) {
  const response = await api('POST', '/tests/run', { project: name, ids, args });
  assert.equal(response.status, 200, JSON.stringify(response.data));
  return waitFor(async () => {
    const { data } = await api('GET', '/tests');
    const results = data.results[name] ?? {};
    const done = !data.runningProject && ids.every((id) => ['passed', 'failed'].includes(results[id]?.status));
    return done && results;
  }, `${name} のテストの終了`);
}

before(async () => {
  work = mkdtempSync(join(tmpdir(), 'dismock-args-e2e-'));
  project = join(work, 'project');
  cpSync(FIXTURE, project, { recursive: true });
  // fixture はワークスペースの外で動かすので、リポジトリのパッケージをリンクする。
  mkdirSync(join(project, 'node_modules/@dismock'), { recursive: true });
  symlinkSync(join(ROOT, 'packages/client-js'), join(project, 'node_modules/@dismock/client'));
  symlinkSync(join(ROOT, 'packages/test'), join(project, 'node_modules/@dismock/test'));
  symlinkSync(realpathSync(join(ROOT, 'packages/client-js/node_modules/discord.js')), join(project, 'node_modules/discord.js'));
  clearRecorded();

  const mock = start([MOCK_CLI, '--port', '0', '--data', join(work, 'state.json'), '--media', join(work, 'media'), '--token', TOKEN]);
  const line = await waitFor(() => mock.output.split('\n').find((text) => text.startsWith(URL_LINE_PREFIX)), 'Mock の起動');
  mockUrl = new URL(line.slice(URL_LINE_PREFIX.length)).origin;
});

after(async () => {
  for (const child of children.reverse()) await stop(child);
  rmSync(work, { recursive: true, force: true });
});

describe('dismock test（CLI）', () => {
  test('既定値で実行し、引数のないテストは空の値を受け取る', async () => {
    clearRecorded();
    const { code, output } = await runCli([]);
    assert.equal(code, 0, output);
    assert.deepEqual(recorded(RELAY), DEFAULTS);
    assert.deepEqual(recorded(PLAIN), {});
  });

  test('--arg で上書きし、定義の種類の値にそろえる', async () => {
    clearRecorded();
    const [, hard] = testArgOptions(RELAY_ARGS.mode);
    const { code, output } = await runCli(['--arg', `rounds=${RELAY_ARGS.rounds.max}`, '--arg', `mode=${hard.value}`, '--arg', 'dryRun=true']);
    assert.equal(code, 0, output);
    assert.deepEqual(recorded(RELAY), { ...DEFAULTS, rounds: RELAY_ARGS.rounds.max, mode: hard.value, dryRun: true });
    assert.deepEqual(recorded(PLAIN), {}, '定義していないテストには渡さない');
  });

  test('範囲外の --arg はテストの失敗にし、テスト関数を実行しない', async () => {
    clearRecorded();
    const { code, output } = await runCli(['--arg', `rounds=${RELAY_ARGS.rounds.max + 1}`]);
    assert.equal(code, 1, output);
    assert.match(output, /引数が正しくありません: rounds:/);
    assert.equal(recorded(RELAY), undefined);
  });

  test('どのテストも定義していない --arg は知らせる', async () => {
    const { code, output } = await runCli(['--arg', 'unknown=1']);
    assert.equal(code, 0, output);
    assert.match(output, /--arg unknown を定義したテストがありません/);
  });
});

describe('画面からの実行（エージェント）', () => {
  const label = 'args-agent';
  let agent;
  let relayId;
  let plainId;

  before(async () => {
    agent = start([DISMOCK, 'agent', '--label', label, project], { cwd: project, env: env() });
    const { tests } = await waitFor(() => registered(label), 'エージェントの登録');
    relayId = tests.find((t) => t.name === RELAY).id;
    plainId = tests.find((t) => t.name === PLAIN).id;
  });

  after(async () => {
    await stop(agent);
    await waitFor(async () => !(await api('GET', '/tests')).data.agentConnected, 'エージェントの切断');
  });

  test('テストの一覧に引数の定義を含める', async () => {
    const { tests } = await registered(label);
    assert.deepEqual(tests.find((t) => t.id === relayId).args, JSON.parse(JSON.stringify(RELAY_ARGS)));
    assert.equal(tests.find((t) => t.id === plainId).args, undefined);
  });

  test('指定した値で実行し、結果と履歴に値を残す', async () => {
    clearRecorded();
    const input = { rounds: RELAY_ARGS.rounds.min, seconds: RELAY_ARGS.seconds.min, title: '決勝' };
    const expected = resolveTestArgs(RELAY_ARGS, input).values;
    const results = await runFromScreen(label, [relayId], { [relayId]: input });
    assert.equal(results[relayId].status, 'passed', results[relayId].error);
    assert.deepEqual(results[relayId].args, expected);
    assert.deepEqual(recorded(RELAY), expected);
    const run = (await api('GET', `/runs/${results[relayId].runId}`)).data;
    assert.deepEqual(run.tests.find((t) => t.id === relayId).args, expected);
  });

  test('まとめて実行すると既定値を使う', async () => {
    clearRecorded();
    const results = await runFromScreen(label, [relayId, plainId]);
    assert.equal(results[relayId].status, 'passed', results[relayId].error);
    assert.deepEqual(results[relayId].args, DEFAULTS);
    assert.deepEqual(recorded(RELAY), DEFAULTS);
    assert.deepEqual(recorded(PLAIN), {});
    assert.equal(results[plainId].args, undefined, '引数のないテストは値を残さない');
  });

  test('正しくない値は 400 で拒否し、実行しない', async () => {
    const before = (await api('GET', '/runs')).data.length;
    const response = await api('POST', '/tests/run', { project: label, ids: [relayId], args: { [relayId]: { rounds: RELAY_ARGS.rounds.min - 1 } } });
    assert.equal(response.status, 400);
    assert.match(response.data.message, /rounds/);
    const { data } = await api('GET', '/tests');
    assert.equal(data.runningProject, null);
    assert.equal((await api('GET', '/runs')).data.length, before);
  });
});

describe('dismock serve（Mock から接続）', () => {
  const label = 'args-serve';
  let serve;

  before(async () => {
    serve = start([DISMOCK, 'serve', '--port', '0'], { cwd: project, env: env() });
    const line = await waitFor(() => serve.output.split('\n').find((text) => text.startsWith(SERVE_PREFIX)), 'dismock serve の起動');
    const url = line.slice(SERVE_PREFIX.length).trim();
    const added = await api('POST', '/projects', { label, url });
    assert.equal(added.status, 200, JSON.stringify(added.data));
    const started = await api('POST', '/projects/start', { id: added.data.id });
    assert.equal(started.status, 200, JSON.stringify(started.data));
    await waitFor(() => registered(label), 'dismock serve の一覧');
  });

  after(async () => {
    await api('POST', '/projects/stop');
    await stop(serve);
  });

  test('トンネル経由でも指定した値で実行する', async () => {
    clearRecorded();
    const { tests } = await registered(label);
    const relayId = tests.find((t) => t.name === RELAY).id;
    assert.deepEqual(tests.find((t) => t.id === relayId).args, JSON.parse(JSON.stringify(RELAY_ARGS)));
    const input = { rounds: RELAY_ARGS.rounds.max, dryRun: true };
    const expected = resolveTestArgs(RELAY_ARGS, input).values;
    const results = await runFromScreen(label, [relayId], { [relayId]: input });
    assert.equal(results[relayId].status, 'passed', results[relayId].error);
    assert.deepEqual(results[relayId].args, expected);
    assert.deepEqual(recorded(RELAY), expected);
  });
});
