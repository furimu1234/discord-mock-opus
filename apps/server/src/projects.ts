import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { STARTUP_ERROR_PREFIX } from './constants.js';
import { normalizeServeUrl, RemoteBot } from './remote.js';
import type { BotProject, Json, Store } from './store.js';
import type { TestRegistry } from './tests.js';
import { findWslAgent, isWindows, parseWslPath, spawnWslAgent, wslRoots } from './wsl.js';

const LOOPBACK_HOSTS = ['127.0.0.1', '::1', 'localhost'];
const AGENT_PATH = 'node_modules/@dismock/test/bin/dismock.js';
const HIDDEN_FOLDERS = /^(\.|node_modules$)/;
/**
 * エージェントを動かす Node。配布版のウインドウの `process.execPath` は Electron で、
 * Bot のプロジェクトの Node の版とも合わないので、インストールされた Node を使う。
 */
const NODE = process.versions.electron ? 'node' : process.execPath;

const conflict = (message: string) => Object.assign(new Error(message), { status: 409 });

const isDirectory = (path: string) => statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;

const DRIVE_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** フォルダーの選択で最初に辿れる場所。Windows ではドライブと WSL のディストリビューション。 */
function folderRoots(): { name: string; path: string }[] {
  if (!isWindows) return [];
  const drives = [...DRIVE_LETTERS].map((letter) => `${letter}:\\`).filter(isDirectory).map((path) => ({ name: path, path }));
  return [...drives, ...wslRoots()];
}

/**
 * プロジェクトにインストールされた `@dismock/test` のエージェントを親へ順に探す。
 * WSL のフォルダーは、Windows から node_modules のシンボリックリンクをたどれないので、WSL の中で探す。
 */
function findAgent(dir: string): string | undefined {
  const wsl = parseWslPath(dir);
  if (wsl) return findWslAgent(wsl, AGENT_PATH);
  for (let current = dir; ; current = dirname(current)) {
    const agent = join(current, AGENT_PATH);
    if (existsSync(agent)) return agent;
    if (dirname(current) === current) return undefined;
  }
}

/**
 * 登録したフォルダーの testClient のエージェントを起動する。
 * 実行されるのはフォルダーのコードなので、外部に公開した Mock では登録も起動もできないようにする。
 */
export class ProjectLauncher {
  private agent: ChildProcess | null = null;
  /** 起動中のエージェントが扱うプロジェクトのラベル。 */
  private started: string[] = [];
  private stopping = false;
  private error: string | null = null;
  private readonly enabled: boolean;
  private readonly kill = () => this.agent?.kill();
  /** URL で登録した、`dismock serve` で動いている Bot への接続。 */
  private readonly remote: RemoteBot;

  constructor(
    private readonly store: Store,
    private readonly tests: TestRegistry,
    host: string,
    private readonly url: () => string,
  ) {
    this.enabled = LOOPBACK_HOSTS.includes(host);
    this.remote = new RemoteBot(store, tests, url);
    // どのような理由で終了しても、エージェントと Bot を残さない。
    process.on('exit', this.kill);
  }

  private notify(): void {
    this.store.emit('ui', 'TEST_UPDATE', {});
  }

  private assertEnabled(): void {
    if (!this.enabled) {
      throw Object.assign(new Error('Bot プロジェクトは 127.0.0.1 で起動した Mock でのみ使えます'), { status: 403 });
    }
  }

  snapshot(): Json {
    return { enabled: this.enabled, running: this.agent !== null, error: this.error, remote: this.remote.snapshot() };
  }

  /** フォルダーの選択画面のために、子のフォルダーの名前だけを返す。ファイルの名前と内容は返さない。 */
  folders(path: string | null): Json {
    this.assertEnabled();
    const dir = path ?? homedir();
    if (!isAbsolute(dir)) throw new Error('フォルダーは絶対パスで入力してください');
    const resolved = resolve(dir);
    if (!isDirectory(resolved)) throw new Error(`フォルダーが見つかりません: ${resolved}`);
    const entries = (() => {
      try {
        return readdirSync(resolved, { withFileTypes: true });
      } catch {
        throw new Error(`フォルダーを開けません: ${resolved}`);
      }
    })();
    const folders = entries
      .filter((entry) => entry.isDirectory() && !HIDDEN_FOLDERS.test(entry.name))
      .map((entry) => ({ name: entry.name, path: join(resolved, entry.name) }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const parent = dirname(resolved);
    return {
      path: resolved,
      parent: parent === resolved ? null : parent,
      folders,
      roots: folderRoots(),
      installed: Boolean(findAgent(resolved)),
    };
  }

  /**
   * フォルダーか URL のプロジェクトを登録する。URL は `dismock serve` の testClient の API で、
   * Mock は Bot のプロセスを起動しないので、127.0.0.1 以外で起動した Mock でも登録できる。
   */
  add(label: string, path: string | undefined, url?: string): Json {
    const name = String(label ?? '').trim();
    if (!name) throw new Error('ラベルを入力してください');
    const { projects } = this.store.state;
    if (projects.some((project) => project.label === name)) throw new Error(`ラベルが重複しています: ${name}`);
    if (url) {
      const normalized = normalizeServeUrl(String(url).trim());
      if (projects.some((project) => project.url === normalized)) throw new Error(`追加済みの URL です: ${normalized}`);
      return this.store.addProject(name, { url: normalized });
    }
    this.assertEnabled();
    const dir = String(path ?? '').trim();
    if (!isAbsolute(dir)) throw new Error('フォルダーは絶対パスで入力してください');
    const resolved = resolve(dir);
    if (!isDirectory(resolved)) throw new Error(`フォルダーが見つかりません: ${resolved}`);
    if (!findAgent(resolved)) throw new Error(`@dismock/test がインストールされていません: ${resolved}`);
    if (projects.some((project) => project.dir === resolved)) throw new Error(`追加済みのフォルダーです: ${resolved}`);
    return this.store.addProject(name, { dir: resolved });
  }

  remove(id: string): void {
    if (this.agent || this.remote.project?.id === id) throw conflict('Bot を停止してから削除してください');
    this.store.removeProject(id);
  }

  /**
   * `id` を省略すると、登録したすべてのプロジェクトの一覧を出し、先頭の Bot を接続する。
   * 起動中の testClient が扱うプロジェクトなら Bot だけを切り替える。それ以外は止めてから起動し直す。
   */
  async start(id?: string): Promise<void> {
    // 画面から起動していない testClient（`pnpm test`）が接続している。
    if (this.tests.agentConnected && !this.agent && !this.remote.project) throw conflict('別の testClient が接続しています');
    if (this.agent && !this.tests.agentConnected) throw conflict('testClient の起動中です');
    if (this.tests.runningProject) throw conflict('テストの実行中です');
    const { projects } = this.store.state;
    const folders = projects.filter((project) => project.dir);
    // 全起動はフォルダーのプロジェクトを起動する。フォルダーがなければ先頭の URL のプロジェクトに接続する。
    const targets = id ? projects.filter((project) => project.id === id) : folders.length > 0 ? folders : projects.slice(0, 1);
    const [first] = targets;
    if (!first) throw new Error('起動する Bot プロジェクトがありません');
    if (first.url) return this.connect(first);
    this.assertEnabled();
    const missing = targets.find((project) => !isDirectory(project.dir!));
    if (missing) throw new Error(`フォルダーが見つかりません: ${missing.dir}`);
    const agent = findAgent(first.dir!);
    if (!agent) throw new Error(`@dismock/test がインストールされていません: ${first.dir}`);
    if (id && this.tests.activeBot === first.label) throw conflict('すでに接続しています');
    if (id && this.started.includes(first.label)) return this.tests.selectBot(first.label);
    // エージェントは 1 つのプロセスなので、WSL のフォルダーは同じディストリビューションのものだけを一緒に起動できる。
    const wsl = parseWslPath(first.dir!);
    const dirs = targets.map((project) => {
      const target = parseWslPath(project.dir!);
      if (target?.distro !== wsl?.distro) {
        throw new Error(`WSL のフォルダーは、同じディストリビューションのフォルダーとだけ一緒に起動できます: ${project.dir}`);
      }
      return target ? target.path : project.dir!;
    });
    this.remote.disconnect();
    await this.halt();

    const args = ['agent', ...targets.flatMap((project) => ['--label', project.label]), ...dirs];
    const env = { DISMOCK_URL: this.url(), DISMOCK_TOKEN: this.store.state.token };
    const child = wsl
      ? spawnWslAgent(wsl, agent, args, env)
      : spawn(NODE, [agent, ...args], { cwd: first.dir, stdio: ['ignore', 'inherit', 'pipe'], env: { ...process.env, ...env } });
    this.agent = child;
    this.started = targets.map((project) => project.label);
    this.stopping = false;
    this.error = null;
    let startupError: string | undefined;
    child.stderr!.on('data', (chunk: Buffer) => {
      process.stderr.write(chunk);
      const line = chunk.toString().split('\n').find((text) => text.startsWith(STARTUP_ERROR_PREFIX));
      if (line) startupError = line.slice(STARTUP_ERROR_PREFIX.length);
    });
    const finished = (failure: string | undefined) => {
      if (this.agent !== child) return;
      this.agent = null;
      this.started = [];
      if (!this.stopping && failure) this.error = failure;
      this.notify();
    };
    child.once('error', (error: NodeJS.ErrnoException) =>
      finished(error.code === 'ENOENT' ? 'Bot の実行に Node.js が必要です。Node.js をインストールしてください' : error.message),
    );
    child.once('exit', (code) => finished(code ? (startupError ?? `testClient が終了しました（終了コード ${code}）`) : undefined));
    this.notify();
  }

  /** 画面から起動した testClient を止めて、`dismock serve` の Bot に接続する。 */
  private async connect(project: BotProject): Promise<void> {
    if (this.remote.project?.id === project.id && this.tests.activeBot === project.label) throw conflict('すでに接続しています');
    await this.halt();
    await this.remote.connect(project);
  }

  private async halt(): Promise<void> {
    const child = this.agent;
    if (!child) return;
    this.stopping = true;
    const stopped = once(child, 'exit');
    child.kill();
    await stopped;
  }

  /** `id` を指定すると、そのプロジェクトの Bot だけを止める。省略すると testClient ごと止める。 */
  async stop(id?: string): Promise<void> {
    if (this.tests.runningProject) throw conflict('テストの実行中です');
    // URL のプロジェクトは切断するだけで、Bot のプロセスは止めない。
    const remote = this.remote.project;
    if (remote && (!id || remote.id === id)) {
      this.remote.disconnect();
      if (!id) await this.halt();
      return;
    }
    if (!this.agent) throw conflict('画面から起動した testClient はありません');
    if (!id) return this.halt();
    const project = this.store.state.projects.find((candidate) => candidate.id === id);
    if (!project || this.tests.activeBot !== project.label) throw conflict('接続していません');
    this.tests.stopBot();
  }

  close(): void {
    this.remote.close();
    this.stopping = true;
    this.agent?.kill();
    process.off('exit', this.kill);
  }
}
