import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { SERVE_PATHS } from './constants.js';
import type { BotProject, Json, Store } from './store.js';
import type { TestRegistry } from './tests.js';

/** 接続を確認する間隔。`dismock serve --watch` で Bot が起動し直したことにも気づける。 */
const HEALTH_INTERVAL_MS = 2000;
/** 接続の確認とテストの一覧の取得を待つ時間。テストの実行は終わるまで待つ。 */
const REQUEST_TIMEOUT_MS = 10000;

/** testClient の API の URL を検証して、末尾の `/` を除いて返す。 */
export function normalizeServeUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`URL が正しくありません: ${value}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('URL は http:// か https:// で入力してください');
  if (url.username || url.password || url.search || url.hash) throw new Error('URL にユーザー名、クエリ、フラグメントは入力できません');
  return url.href.replace(/\/+$/, '');
}

/** Bot の API を呼び出す。テストの実行は長くかかるので、fetch の待ち時間の上限を受けない http で送る。 */
function call(base: string, token: string, method: string, path: string, body?: Json, timeoutMs?: number): Promise<Json> {
  const url = new URL(base + path);
  const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
  const payload = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((done, failed) => {
    const req = send(
      url,
      {
        method,
        headers: {
          authorization: `Bot ${token}`,
          ...(payload === undefined ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) }),
        },
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          text += chunk;
        });
        res.on('end', () => {
          let data: Json;
          try {
            data = JSON.parse(text) as Json;
          } catch {
            return failed(new Error(`testClient の API ではありません（${res.statusCode}）`));
          }
          if (res.statusCode === 200) return done(data);
          failed(new Error(res.statusCode === 401 ? 'Mock のトークンが Bot と一致しません' : String(data.message ?? res.statusCode)));
        });
      },
    );
    if (timeoutMs) req.setTimeout(timeoutMs, () => req.destroy(new Error('testClient の API が応答しません')));
    req.on('error', (error: NodeJS.ErrnoException) =>
      failed(error.code === 'ECONNREFUSED' ? new Error(`testClient の API に接続できません: ${base}`) : error),
    );
    req.end(payload);
  });
}

/**
 * `dismock serve` で動いている Bot に、testClient の API で接続する。
 * Mock は Bot のプロセスを起動せず、画面の指示を HTTP で Bot に伝える。テストの結果は Bot のプロセスが Mock へ報告する。
 */
export class RemoteBot {
  private target: { project: BotProject; url: string } | null = null;
  /** Bot が応答して、テストの一覧を登録した。 */
  private connected = false;
  /** Bot のプロセスの識別子。変わったら Bot が起動し直したので、一覧を取得し直す。 */
  private instance: string | null = null;
  private running = false;
  private timer: NodeJS.Timeout | null = null;
  private error: string | null = null;
  /** 実行、カバレッジ、一覧の取得が重ならないよう、指示は順番に処理する。 */
  private queue = Promise.resolve();

  constructor(
    private readonly store: Store,
    private readonly tests: TestRegistry,
  ) {
    store.on('ui', this.onEvent);
  }

  /** 接続先のプロジェクト。接続を待っている間も含む。 */
  get project(): BotProject | null {
    return this.target?.project ?? null;
  }

  snapshot(): Json {
    const { target, connected, error } = this;
    return target ? { label: target.project.label, url: target.url, connected, error } : { error };
  }

  private notify(): void {
    this.store.emit('ui', 'TEST_UPDATE', {});
  }

  private request(method: string, path: string, body?: Json, timeoutMs?: number): Promise<Json> {
    const { target } = this;
    if (!target) return Promise.reject(new Error('Bot に接続していません'));
    return call(target.url, this.store.state.token, method, path, body, timeoutMs);
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    const next = this.queue.then(task);
    this.queue = next.catch(() => {});
    return next;
  }

  /** テストの一覧を取得して登録する。 */
  private async sync(): Promise<void> {
    const target = this.target;
    if (!target) return;
    const { label } = target.project;
    const { instance } = await this.request('GET', SERVE_PATHS.health, undefined, REQUEST_TIMEOUT_MS);
    const { tests } = await this.request('POST', SERVE_PATHS.tests, { project: label }, REQUEST_TIMEOUT_MS);
    if (this.target !== target) return;
    this.instance = instance;
    if (!this.connected) this.tests.setAgentConnected(true);
    this.connected = true;
    this.error = null;
    this.tests.register([{ name: label, tests }], label);
  }

  /** 接続できなければ例外を投げる。接続した後は、Bot が止まっても再び応答するまで待ち続ける。 */
  async connect(project: BotProject): Promise<void> {
    if (!project.url) throw new Error('URL のプロジェクトではありません');
    this.disconnect();
    this.target = { project, url: project.url };
    this.error = null;
    this.notify();
    try {
      await this.enqueue(() => this.sync());
    } catch (error) {
      this.disconnect();
      this.error = (error as Error).message;
      this.notify();
      throw error;
    }
    this.timer = setInterval(() => void this.check(), HEALTH_INTERVAL_MS);
  }

  /** Bot が応答しなくなったら切断として扱い、再び応答したら一覧を登録し直す。テストの実行中は確認しない。 */
  private async check(): Promise<void> {
    if (!this.target || this.running) return;
    const target = this.target;
    try {
      const { instance } = await this.request('GET', SERVE_PATHS.health, undefined, REQUEST_TIMEOUT_MS);
      if (!this.connected || instance !== this.instance) await this.enqueue(() => this.sync());
    } catch (error) {
      if (this.target !== target || !this.connected) return;
      this.lost(`${(error as Error).message}。再び応答するまで待っています`);
    }
  }

  private lost(message: string): void {
    this.connected = false;
    this.error = message;
    this.tests.setAgentConnected(false);
  }

  disconnect(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    const wasConnected = this.connected;
    this.target = null;
    this.connected = false;
    this.instance = null;
    this.running = false;
    this.error = null;
    if (wasConnected) this.tests.setAgentConnected(false);
    else this.notify();
  }

  private readonly onEvent = (type: string, data: Json): void => {
    const target = this.target;
    if (!target || !this.connected) return;
    const { label } = target.project;
    if (type === 'TEST_RUN' && data.project === label) {
      this.running = true;
      void this.enqueue(async () => {
        let coverage: Json | null = null;
        try {
          ({ coverage } = await this.request('POST', SERVE_PATHS.run, { project: label, ids: data.ids, channelId: data.channelId ?? null }));
        } catch (error) {
          console.error(`testClient の API でテストを実行できません: ${(error as Error).message}`);
        }
        this.running = false;
        if (this.target !== target) return;
        this.tests.finish(this.connected ? label : null, coverage ?? null);
        await this.sync().catch((error: Error) => this.lost(error.message));
      });
    }
    if (type === 'COVERAGE_SAVE' && data.project === label) {
      void this.enqueue(async () => {
        const saved = await this.request('POST', SERVE_PATHS.coverage, { project: label }).catch(() => ({ files: null }));
        this.tests.coverageSaved(label, saved.files ?? null);
      });
    }
    if (type === 'TEST_RELOAD') void this.enqueue(() => this.sync()).catch((error: Error) => this.lost(error.message));
  };

  close(): void {
    this.disconnect();
    this.store.off('ui', this.onEvent);
  }
}
