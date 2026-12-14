import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { closeEngines, connection, db, runtime, snapshotEngines, StartupError, type TestClient } from '@dismock/client';
import { EXIT_STARTUP_FAILURE, MARK_LIST, MARK_READY } from './constants.js';
import { createSuite, setCurrentSuite, type HookFn, type Suite, type TestCase, type TestContext } from './index.js';
import { clock } from './clock.js';
import { mergeCoverage, renderCoverage, startCoverage, summarize, takeCoverage, writeCoverage } from './coverage.js';
import type { CoverageMap } from 'istanbul-lib-coverage';
import { DEFAULT_HOST, DEFAULT_SERVE_PORT, formatTestArgErrors, resolveTestArgs, type TestArgValue, type TestRunArgs } from '#server-constants';
import { BotTunnel, type BotSession } from './serve.js';
import { findTests } from './spawn.js';

const DEFAULT_TIMEOUT_MS = 5000;
const LIVE_DB_INTERVAL_MS = 1000;

interface RunConfig {
  mode?: 'run' | 'list' | 'bot' | 'serve';
  files: string[];
  setup?: string;
  filter?: string;
  /** 画面で選択されたテストケース。 */
  ids?: string[];
  /** 結果を画面へ報告するときのプロジェクト名。 */
  project?: string;
  /** テストを実行するチャンネル。 */
  channelId?: string;
  /** 実行の後に、カバレッジを HTML とターミナルに出力する。 */
  coverage?: boolean;
  /** `dismock serve` の API のバインド先。 */
  host?: string;
  /** `dismock serve` の API のポート。 */
  port?: number;
  /** `dismock serve` の TLS の証明書と秘密鍵のファイル。 */
  cert?: string;
  key?: string;
  /** 画面から指定された、テストの ID ごとの引数の入力。 */
  args?: TestRunArgs;
  /** `dismock test --arg 名前=値` の値。その名前の引数を定義したすべてのテストに使う。 */
  cliArgs?: Record<string, string>;
}

/** エージェントから Bot のプロセスへの指示。 */
type AgentMessage =
  | { type: 'run'; ids: string[]; files: string[]; channelId?: string; args?: TestRunArgs }
  | { type: 'save-coverage' };

const config = JSON.parse(process.env.DISMOCK_TEST_CONFIG ?? '{"files":[]}') as RunConfig;

interface Totals {
  passed: number;
  failed: number;
  skipped: number;
  failures: { title: string; error: unknown }[];
}

const emptyTotals = (): Totals => ({ passed: 0, failed: 0, skipped: 0, failures: [] });

let totals = emptyTotals();

let failCurrentTest: ((error: unknown) => void) | undefined;

function abortStartup(error: unknown): never {
  console.error(`起動エラー: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(EXIT_STARTUP_FAILURE);
}

/** Bot 内の未処理のエラーでランナーを止めず、実行中のテストの失敗として記録する。 */
function reportBotError(error: unknown): void {
  if (failCurrentTest) failCurrentTest(error);
  else if (config.mode === 'bot' || config.mode === 'serve') console.error(error);
  else {
    totals.failed += 1;
    totals.failures.push({ title: 'テストの実行外で発生したエラー', error });
  }
}

/** テストの制限時間。操作の `beforeMs` で待った時間は含めないので、その分だけ期限を延ばす。 */
async function withTimeout(action: () => unknown, timeoutMs: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  let deadline = Date.now() + timeoutMs;
  const timeout = new Promise<never>((_, reject) => {
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => reject(new Error(`Test timed out in ${timeoutMs}ms`)), deadline - Date.now());
    };
    arm();
    runtime.extendTimeout = (ms) => {
      deadline += ms;
      arm();
    };
    failCurrentTest = reject;
  });
  try {
    await Promise.race([action(), timeout]);
  } finally {
    clearTimeout(timer);
    runtime.extendTimeout = undefined;
    failCurrentTest = undefined;
  }
}

function ancestors(suite: Suite): Suite[] {
  return suite.parent ? [...ancestors(suite.parent), suite] : [suite];
}

function hasOnly(suite: Suite): boolean {
  return (
    suite.mode === 'only' || suite.tests.some((t) => t.mode === 'only') || suite.suites.some(hasOnly)
  );
}

function baseContext(): TestContext {
  // 引数はテストごとに決まるので、beforeAll と afterAll には空の値を渡す。
  const context = { db, args: {} } as Partial<TestContext>;
  const bot = runtime.testClient as TestClient | undefined;
  if (bot) context.bot = bot;
  return context as TestContext;
}

function post(path: string, body: unknown): Promise<unknown> {
  const { url, token } = connection();
  return fetch(`${url}/api/mock${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bot ${token}` },
    body: JSON.stringify(body),
  });
}

interface TestReport {
  status: string;
  durationMs?: number;
  error?: string;
  /** 実行したときの引数の値。引数のないテストは送らない。 */
  args?: Record<string, TestArgValue>;
}

function report(id: string, result: TestReport): Promise<unknown> {
  if (!config.project) return Promise.resolve();
  return post('/tests/report', { project: config.project, id, result });
}

/** テストの結果に、終了時の DB の内容を添えて報告する。 */
async function reportFinished(id: string, result: TestReport): Promise<unknown> {
  if (!config.project) return;
  return post('/tests/report', { project: config.project, id, result, db: await snapshotEngines() });
}

/** 接続中の Bot の DB に変化があれば、DB Studio へ送る。返す関数を呼ぶと、変化がなくても次の確認で送る。 */
function publishLiveDb(): () => void {
  let last: string | undefined;
  const publish = async () => {
    // `dismock serve` は Mock が接続するまでプロジェクトの名前が分からない。
    if (!config.project) return;
    const snapshot = JSON.stringify([config.project, await snapshotEngines()]);
    if (snapshot === last) return;
    last = snapshot;
    await post('/db/live', { project: config.project, db: (JSON.parse(snapshot) as unknown[])[1] });
  };
  // Bot のトランザクションの間は DB の読み取りが待つので、前の送信が終わるまで次を始めない。
  let busy = false;
  const run = () => {
    if (busy) return;
    busy = true;
    void publish()
      .catch((error: unknown) => console.error(error))
      .finally(() => {
        busy = false;
      });
  };
  run();
  setInterval(run, LIVE_DB_INTERVAL_MS);
  return () => {
    last = undefined;
  };
}

/** テストの引数の入力。CLI の `--arg` のうちテストが定義した名前のものに、画面の入力を重ねる。 */
function argInput(test: TestCase, id: string): Record<string, unknown> {
  const definitions = test.options.args ?? {};
  const fromCli = Object.entries(config.cliArgs ?? {}).filter(([name]) => Object.hasOwn(definitions, name));
  return { ...Object.fromEntries(fromCli), ...config.args?.[id] };
}

const formatArgs = (values: Record<string, TestArgValue>) =>
  Object.entries(values)
    .map(([name, value]) => `${name}=${value}`)
    .join(', ');

async function runTest(test: TestCase, suite: Suite, name: string, id: string, context: TestContext): Promise<void> {
  const chain = ancestors(suite);
  const startedAt = Date.now();
  const { args: definitions, ...options } = test.options;
  const { values: args, errors } = resolveTestArgs(definitions, argInput(test, id));
  const title = definitions && Object.keys(args).length > 0 ? `${name} (${formatArgs(args)})` : name;
  await report(id, { status: 'running', ...(definitions ? { args } : {}) });
  const timeoutMs = options.timeout ?? DEFAULT_TIMEOUT_MS;
  const hooks = async (select: (s: Suite) => HookFn[], order: Suite[], local: TestContext) => {
    for (const s of order) for (const hook of select(s)) await hook(local);
  };
  try {
    if (Object.keys(errors).length > 0) throw new Error(`引数が正しくありません: ${formatTestArgErrors(errors)}`);
    const prepared = await context.bot?.prepare({ ...options, label: name, channelId: config.channelId });
    const local = { ...context, ...prepared, args } as TestContext;
    await withTimeout(async () => {
      try {
        await hooks((s) => s.beforeEach, chain, local);
        await test.fn!(local);
      } finally {
        try {
          await hooks((s) => s.afterEach, [...chain].reverse(), local);
        } finally {
          // テストは Bot と同じプロセスで動くので、偽の時刻を次のテストや Bot に残さない。
          clock.reset();
        }
      }
    }, timeoutMs);
    totals.passed += 1;
    console.log(`  ✓ ${title}`);
    await reportFinished(id, { status: 'passed', durationMs: Date.now() - startedAt });
  } catch (error) {
    if (error instanceof StartupError) abortStartup(error);
    totals.failed += 1;
    totals.failures.push({ title, error });
    console.log(`  ✕ ${title}`);
    const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
    await reportFinished(id, { status: 'failed', durationMs: Date.now() - startedAt, error: message });
  }
}

function shouldRun(test: TestCase, suite: Suite, onlyActive: boolean, filter?: RegExp, title = ''): boolean {
  if (test.mode === 'skip' || test.mode === 'todo' || !test.fn) return false;
  const chain = ancestors(suite);
  if (chain.some((s) => s.mode === 'skip')) return false;
  if (filter && !filter.test(title)) return false;
  if (!onlyActive) return true;
  return test.mode === 'only' || chain.some((s) => s.mode === 'only');
}

const testId = (file: string, title: string) => `${file} › ${title}`;

async function runSuite(file: string, suite: Suite, onlyActive: boolean, filter?: RegExp, prefix = ''): Promise<void> {
  const context = baseContext();
  const title = (name: string) => [prefix, name].filter(Boolean).join(' › ');
  const selected = config.ids && new Set(config.ids);
  const isSelected = (t: TestCase) => selected?.has(testId(file, title(t.name)));
  const runnable = suite.tests.filter((t) =>
    selected ? isSelected(t) && t.fn : shouldRun(t, suite, onlyActive, filter, title(t.name)),
  );
  try {
    for (const hook of suite.beforeAll) await hook(context);
    for (const test of suite.tests) {
      if (runnable.includes(test)) await runTest(test, suite, title(test.name), testId(file, title(test.name)), context);
      else totals.skipped += 1;
    }
    for (const child of suite.suites) await runSuite(file, child, onlyActive, filter, title(child.name));
  } catch (error) {
    totals.failed += 1;
    totals.failures.push({ title: `${prefix || 'file'} (hook)`, error });
  } finally {
    for (const hook of suite.afterAll) await hook(context);
  }
}

function printFailures(): void {
  for (const { title, error } of totals.failures) {
    console.log(`\n● ${title}\n`);
    console.log(error instanceof Error ? (error.stack ?? error.message) : error);
  }
}

/** テストファイルを実行せず、テストケースの一覧を集める。 */
function collect(file: string, suite: Suite, path: string[] = []): object[] {
  const name = suite.parent ? [...path, suite.name] : path;
  const tests = suite.tests.map((test) => ({
    id: testId(file, [...name, test.name].join(' › ')),
    file,
    suite: name,
    name: test.name,
    description: test.options.description,
    users: test.options.users,
    args: test.options.args,
    skipped: !test.fn || test.mode === 'skip' || ancestors(suite).some((s) => s.mode === 'skip'),
  }));
  return [...tests, ...suite.suites.flatMap((child) => collect(file, child, name))];
}

interface LoadedFile {
  file: string;
  root: Suite;
}

let loadCount = 0;

/** テストファイルを読み込む。Bot のプロセスでは、変更を反映するため毎回読み直す。 */
async function loadTests(): Promise<LoadedFile[]> {
  loadCount += 1;
  const files: LoadedFile[] = [];
  for (const file of config.files) {
    const root = createSuite(file);
    setCurrentSuite(root);
    await import(`${pathToFileURL(resolve(file)).href}?load=${loadCount}`);
    files.push({ file, root });
  }
  return files;
}

/** テストの定義した引数の名前。 */
function argNames(suite: Suite): string[] {
  return [...suite.tests.flatMap((test) => Object.keys(test.options.args ?? {})), ...suite.suites.flatMap(argNames)];
}

/** どのテストも定義していない `--arg` は使われないので、打ち間違いに気付けるよう知らせる。 */
function warnUnknownCliArgs(files: LoadedFile[]): void {
  const defined = new Set(files.flatMap(({ root }) => argNames(root)));
  for (const name of Object.keys(config.cliArgs ?? {})) {
    if (!defined.has(name)) console.warn(`注意: --arg ${name} を定義したテストがありません`);
  }
}

async function runTests(): Promise<void> {
  totals = emptyTotals();
  const testClient = runtime.testClient as TestClient | undefined;
  const filter = config.filter ? new RegExp(config.filter) : undefined;
  const files = await loadTests();
  const onlyActive = files.some(({ root }) => hasOnly(root));
  await testClient?.beginTestSession();
  for (const { file, root } of files) {
    if (config.ids && !config.ids.some((id) => id.startsWith(`${file} › `))) continue;
    console.log(file);
    await runSuite(file, root, onlyActive, filter);
  }
  await testClient?.endTestSession();
  warnUnknownCliArgs(files);
  printFailures();
  console.log(`\nTests: ${totals.failed} failed, ${totals.passed} passed, ${totals.skipped} skipped`);
}

/**
 * Bot を起動したまま、指示されたテストを実行する。DB はプロセスが動いている間は残る。
 * カバレッジは、Bot の起動と、最後に実行したテストの間に実行したコードを合わせたもの。
 * テストの合間に画面から操作した分は含めない。
 */
async function startSession(testClient: TestClient | undefined): Promise<BotSession> {
  if (!testClient) throw new StartupError('testClient.ts が見つかりません');
  await testClient.serve();
  const startup = await takeCoverage();
  let last: CoverageMap | undefined;
  const resendLiveDb = publishLiveDb();
  // `dismock serve` は起動した後に追加されたテストファイルも読み込む。
  const refreshFiles = () => {
    if (config.mode === 'serve') config.files = findTests(process.cwd());
  };
  return {
    async list(project) {
      // Mock が接続し直したときは DB Studio の内容が消えているので、変化がなくても送り直す。
      config.project = project;
      resendLiveDb();
      refreshFiles();
      const files = await loadTests();
      return files.flatMap(({ file, root }) => collect(file, root));
    },
    async run(project, ids, channelId, args) {
      config.project = project;
      config.ids = ids;
      config.channelId = channelId;
      config.args = args;
      refreshFiles();
      try {
        await takeCoverage();
        await runTests();
        last = mergeCoverage(startup, await takeCoverage());
      } catch (error) {
        console.error(error);
      }
      return last && summarize(last);
    },
    async saveCoverage() {
      return last ? renderCoverage(last) : null;
    },
  };
}

/** エージェントが起動した Bot のプロセス。指示は IPC で受け取る。 */
async function serveBot(testClient: TestClient | undefined): Promise<number> {
  const session = await startSession(testClient);
  process.on('message', (message: AgentMessage) => {
    if (message.type === 'save-coverage') {
      void session.saveCoverage(config.project ?? '').then((files) => process.send?.({ type: 'coverage-saved', files }));
      return;
    }
    config.files = message.files;
    void session
      .run(config.project ?? '', message.ids, message.channelId, message.args)
      .then((coverage) => process.send?.({ type: 'done', coverage }));
  });
  console.log(MARK_READY);
  return new Promise<number>(() => {});
}

/**
 * `dismock serve` の Bot のプロセス。Bot がサーバーとして待ち受け、Mock が外向きに接続してくる。
 * Bot は Mock の代わりに中継の窓口に接続するので、Mock が接続してから Bot を起動する。
 */
async function serveTunnel(testClient: TestClient | undefined): Promise<number> {
  if (!testClient) throw new StartupError('testClient.ts が見つかりません');
  // `dismock serve` の引数、testClient の `serve` オプション、既定値の順に使う。
  const options = testClient.serveOptions;
  const host = config.host ?? options.host ?? DEFAULT_HOST;
  const port = config.port ?? options.port ?? DEFAULT_SERVE_PORT;
  const cert = config.cert ?? options.cert;
  const key = config.key ?? options.key;
  if (!Number.isInteger(port) || port < 0) throw new StartupError(`ポートが正しくありません: ${port}`);
  if (host !== DEFAULT_HOST && !cert) {
    console.warn(`注意: ${host} で待ち受けます。通信は暗号化されないので、TLS（--cert と --key）を使うか、ファイアウォールで Mock の PC だけを許可してください`);
  }
  const { token } = connection();
  const tunnel = new BotTunnel({ host, port, token, cert, key });
  const { publicUrls, relayUrl } = await tunnel.start();
  // Bot と testClient は、Mock の代わりに中継の窓口へ接続する。testClient の `mockUrl` より優先する。
  runtime.overrides.url = relayUrl;
  runtime.connection = { url: relayUrl, token };
  const [only] = publicUrls;
  if (only && publicUrls.length === 1) {
    console.log(`dismock serve: ${only.url}`);
    console.log('Mock の管理画面の Bot プロジェクトに、この URL を追加して「接続」を押してください');
  } else {
    console.log('dismock serve:');
    const width = Math.max(...publicUrls.map((entry) => entry.label.length));
    for (const entry of publicUrls) console.log(`  ${`${entry.label}:`.padEnd(width + 1)} ${entry.url}`);
    console.log('Mock の管理画面の Bot プロジェクトに、Mock の PC から届く URL を 1 つ追加して「接続」を押してください');
  }
  await tunnel.connected();
  await testClient.connect();
  tunnel.ready(await startSession(testClient));
  return new Promise<number>(() => {});
}

async function main(): Promise<number> {
  process.on('uncaughtException', reportBotError);
  process.on('unhandledRejection', reportBotError);
  // Bot のコードを読み込む前に記録を始める。一覧の取得では使わない。
  if (config.mode === 'bot' || config.mode === 'serve' || config.coverage) await startCoverage();
  if (config.setup) await import(pathToFileURL(resolve(config.setup)).href);
  const testClient = runtime.testClient as TestClient | undefined;
  if (config.mode === 'serve') return serveTunnel(testClient);
  await testClient?.connect();

  if (config.mode === 'bot') return serveBot(testClient);

  if (config.mode === 'list') {
    const files = await loadTests();
    console.log(`${MARK_LIST}${JSON.stringify(files.flatMap(({ file, root }) => collect(file, root)))}`);
    return 0;
  }

  await runTests();
  if (config.coverage) writeCoverage(await takeCoverage());
  await testClient?.destroy();
  await closeEngines();
  return totals.failed > 0 ? 1 : 0;
}

main().then((code) => process.exit(code), abortStartup);
