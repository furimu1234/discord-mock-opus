import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { type RawData, WebSocket } from 'ws';
import {
  TUNNEL_AUTH_FAILED,
  TUNNEL_MAX_PAYLOAD,
  TUNNEL_PATH,
  TUNNEL_PROTOCOL,
  TUNNEL_SIGNER,
  TunnelCommand,
  TunnelMessage,
} from './constants.js';
import type { BotProject, Json, Store } from './store.js';
import type { TestRegistry } from './tests.js';

/** 切れた後に接続し直す間隔。`dismock serve --watch` で Bot が起動し直したときも、すぐにつながる。 */
const RECONNECT_INTERVAL_MS = 2000;
/** 接続と認証を待つ時間。 */
const CONNECT_TIMEOUT_MS = 10000;
/** 中継しないヘッダー。長さや圧縮は中継の後で変わる。 */
const HOP_BY_HOP = new Set(['host', 'connection', 'keep-alive', 'transfer-encoding', 'content-length', 'content-encoding', 'accept-encoding', 'upgrade']);
/** WebSocket の close code のうち、送れない値。 */
const RESERVED_CLOSE_CODES = new Set([1004, 1005, 1006, 1015]);
const GOING_AWAY = 1001;

type Message = Json & { type: string };

/** testClient の待ち受けの URL を検証して、末尾の `/` を除いて返す。 */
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

/** 認証の署名。トークンそのものは送らない。Bot の側（@dismock/test）と同じ計算。 */
const signNonce = (token: string, signer: string, nonce: string) => createHmac('sha256', token).update(`${signer}:${nonce}`).digest('hex');

function sameProof(given: unknown, expected: string): boolean {
  if (typeof given !== 'string') return false;
  const [a, b] = [Buffer.from(given), Buffer.from(expected)];
  return a.length === b.length && timingSafeEqual(a, b);
}

const toBuffer = (data: RawData) => (Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer));

const relayHeaders = (headers: Record<string, string>) =>
  Object.fromEntries(Object.entries(headers).filter(([name]) => !HOP_BY_HOP.has(name.toLowerCase())));

/**
 * Mock から Bot に接続して認証する。認証の後は、Bot の通信とテストの指示に使う。
 * 古い `@dismock/test`（HTTP の API を待ち受ける版）には接続できないので、更新を促す。
 */
function openTunnel(base: string, token: string, mockUrl: string): Promise<WebSocket> {
  const ws = new WebSocket(`${base.replace(/^http/, 'ws')}${TUNNEL_PATH}`, { maxPayload: TUNNEL_MAX_PAYLOAD, handshakeTimeout: CONNECT_TIMEOUT_MS });
  return new Promise((done, failed) => {
    const fail = (message: string) => {
      ws.terminate();
      failed(new Error(message));
    };
    const timer = setTimeout(() => fail('Bot が認証に応答しません'), CONNECT_TIMEOUT_MS);
    let nonce = '';
    ws.on('unexpected-response', (_req, res) =>
      fail(
        res.statusCode === 426 || res.statusCode === 404
          ? 'Bot の @dismock/test が古い版です。0.1.3 以降にしてください'
          : `Bot に接続できません（${res.statusCode}）`,
      ),
    );
    ws.on('error', (error: NodeJS.ErrnoException) =>
      fail(error.code === 'ECONNREFUSED' ? `Bot に接続できません: ${base}。dismock serve を起動しているか確認してください` : error.message),
    );
    ws.on('close', (code) => {
      clearTimeout(timer);
      failed(new Error(code === TUNNEL_AUTH_FAILED ? 'Bot の DISMOCK_TOKEN が Mock のトークンと一致しません' : 'Bot が接続を閉じました'));
    });
    ws.on('message', (data) => {
      const message = JSON.parse(toBuffer(data).toString()) as Message;
      if (message.type === TunnelMessage.hello) {
        if (message.protocol !== TUNNEL_PROTOCOL) return fail('Bot の @dismock/test と Mock の版が合いません。どちらも最新にしてください');
        nonce = randomBytes(32).toString('hex');
        ws.send(
          JSON.stringify({
            type: TunnelMessage.auth,
            protocol: TUNNEL_PROTOCOL,
            proof: signNonce(token, TUNNEL_SIGNER.mock, String(message.nonce)),
            nonce,
            mockUrl,
          }),
        );
      } else if (message.type === TunnelMessage.welcome) {
        clearTimeout(timer);
        ws.removeAllListeners();
        // 切断は close で知る。error のリスナーがないと、例外で Mock が止まる。
        ws.on('error', () => {});
        if (!sameProof(message.proof, signNonce(token, TUNNEL_SIGNER.bot, nonce))) return fail('Bot の認証に失敗しました');
        done(ws);
      }
    });
  });
}

/**
 * `dismock serve` で待ち受けている Bot に、Mock から接続する。Bot はサーバー、Mock はクライアントになる。
 * Bot の REST、Gateway、テストの報告はこの接続で届き、Mock は自分自身へ中継する。Mock は Bot のプロセスを起動しない。
 */
export class RemoteBot {
  private target: { project: BotProject; url: string } | null = null;
  private tunnel: WebSocket | null = null;
  /** 接続して、テストの一覧を登録した。 */
  private connected = false;
  private retry: NodeJS.Timeout | null = null;
  private error: string | null = null;
  private readonly commands = new Map<string, { done: (data: Json) => void; failed: (error: Error) => void }>();
  /** Bot の WebSocket（Gateway）を中継する、Mock への接続。 */
  private readonly sockets = new Map<string, { ws: WebSocket; queue: (string | Buffer)[] }>();
  /** 実行、カバレッジ、一覧の取得が重ならないよう、指示は順番に処理する。 */
  private queue = Promise.resolve();

  constructor(
    private readonly store: Store,
    private readonly tests: TestRegistry,
    /** Mock 自身の URL。Bot の通信をここへ中継する。 */
    private readonly mockUrl: () => string,
  ) {
    store.on('ui', this.onEvent);
  }

  /** 接続先のプロジェクト。接続し直すのを待っている間も含む。 */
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

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.queue.then(task);
    this.queue = next.then(
      () => {},
      () => {},
    );
    return next;
  }

  /** 接続できなければ例外を投げる。接続した後は、切れても接続し直し続ける。 */
  async connect(project: BotProject): Promise<void> {
    if (!project.url) throw new Error('URL のプロジェクトではありません');
    this.disconnect();
    const target = { project, url: project.url };
    this.target = target;
    this.notify();
    try {
      await this.open(target);
    } catch (error) {
      if (this.target === target) this.disconnect();
      this.error = (error as Error).message;
      this.notify();
      throw error;
    }
  }

  private async open(target: { project: BotProject; url: string }): Promise<void> {
    const tunnel = await openTunnel(target.url, this.store.state.token, this.mockUrl());
    if (this.target !== target) {
      tunnel.close();
      return;
    }
    this.tunnel = tunnel;
    tunnel.on('message', (data) => this.onTunnelMessage(tunnel, data));
    tunnel.on('close', () => this.lost(tunnel));
    await this.enqueue(() => this.sync());
  }

  /** テストの一覧を取得して登録する。Bot の起動が終わるまでは、Bot が答えを待たせる。 */
  private async sync(): Promise<void> {
    const target = this.target;
    if (!target) return;
    const { label } = target.project;
    const { tests } = await this.command(TunnelCommand.tests, { project: label });
    if (this.target !== target) return;
    if (!this.connected) this.tests.setAgentConnected(true);
    this.connected = true;
    this.error = null;
    this.tests.register([{ name: label, tests }], label);
  }

  private command(name: string, body: Json): Promise<Json> {
    const tunnel = this.tunnel;
    if (!tunnel || tunnel.readyState !== WebSocket.OPEN) return Promise.reject(new Error('Bot に接続していません'));
    const id = randomUUID();
    return new Promise((done, failed) => {
      this.commands.set(id, { done, failed });
      tunnel.send(JSON.stringify({ type: TunnelMessage.command, id, name, body }));
    });
  }

  /** 接続が切れたら、中継をやめて切断として扱い、接続し直す。 */
  private lost(tunnel: WebSocket): void {
    if (this.tunnel !== tunnel) return;
    this.tunnel = null;
    this.closeRelays();
    if (this.connected) {
      this.connected = false;
      this.tests.setAgentConnected(false);
    }
    if (!this.target) return;
    this.error = 'Bot との接続が切れました。接続し直しています';
    this.notify();
    this.scheduleRetry();
  }

  private scheduleRetry(): void {
    const target = this.target;
    if (!target || this.retry) return;
    this.retry = setTimeout(() => {
      this.retry = null;
      if (this.target !== target || this.tunnel) return;
      this.open(target).catch((error: Error) => {
        if (this.target !== target) return;
        this.error = `${error.message}。接続し直しています`;
        this.notify();
        this.scheduleRetry();
      });
    }, RECONNECT_INTERVAL_MS);
  }

  private closeRelays(): void {
    for (const { failed } of this.commands.values()) failed(new Error('Bot との接続が切れました'));
    this.commands.clear();
    // Bot の Gateway の接続を閉じる。Mock は Bot が切断したものとして扱う（ボイスチャンネルからの退出など）。
    for (const { ws } of this.sockets.values()) ws.close(GOING_AWAY);
    this.sockets.clear();
  }

  disconnect(): void {
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    const { tunnel, connected } = this;
    this.target = null;
    this.tunnel = null;
    this.connected = false;
    this.error = null;
    this.closeRelays();
    tunnel?.close();
    if (connected) this.tests.setAgentConnected(false);
    else this.notify();
  }

  // --- 中継 ---

  private send(tunnel: WebSocket, message: Message): void {
    if (tunnel.readyState === WebSocket.OPEN) tunnel.send(JSON.stringify(message));
  }

  private onTunnelMessage(tunnel: WebSocket, data: RawData): void {
    if (this.tunnel !== tunnel) return;
    let message: Message;
    try {
      message = JSON.parse(toBuffer(data).toString()) as Message;
    } catch {
      return;
    }
    const id = String(message.id ?? '');
    if (message.type === TunnelMessage.http) void this.relayHttp(tunnel, id, message);
    else if (message.type === TunnelMessage.wsOpen) this.relayOpen(tunnel, id, String(message.path));
    else if (message.type === TunnelMessage.wsMessage) {
      const socket = this.sockets.get(id);
      const payload = message.binary ? Buffer.from(String(message.data), 'base64') : String(message.data);
      if (socket?.ws.readyState === WebSocket.OPEN) socket.ws.send(payload);
      else socket?.queue.push(payload);
    } else if (message.type === TunnelMessage.wsClose) {
      const socket = this.sockets.get(id);
      this.sockets.delete(id);
      const code = Number(message.code);
      socket?.ws.close(RESERVED_CLOSE_CODES.has(code) || !code ? GOING_AWAY : code, String(message.reason ?? ''));
    } else if (message.type === TunnelMessage.commandResult) {
      const pending = this.commands.get(id);
      this.commands.delete(id);
      if (message.ok) pending?.done((message.data ?? {}) as Json);
      else pending?.failed(new Error(String(message.error)));
    }
  }

  /** Bot の HTTP のリクエストを、Mock 自身へ送って結果を返す。認証や記録は通常の Bot のリクエストと同じ。 */
  private async relayHttp(tunnel: WebSocket, id: string, message: Message): Promise<void> {
    const method = String(message.method);
    const body = Buffer.from(String(message.body ?? ''), 'base64');
    try {
      const response = await fetch(`${this.mockUrl()}${message.path}`, {
        method,
        headers: relayHeaders((message.headers ?? {}) as Record<string, string>),
        body: method === 'GET' || method === 'HEAD' ? undefined : body,
      });
      const headers = relayHeaders(Object.fromEntries(response.headers.entries()));
      const data = Buffer.from(await response.arrayBuffer());
      this.send(tunnel, { type: TunnelMessage.httpResponse, id, status: response.status, headers, body: data.toString('base64') });
    } catch (error) {
      const data = Buffer.from(JSON.stringify({ message: (error as Error).message, code: 0 }));
      this.send(tunnel, { type: TunnelMessage.httpResponse, id, status: 502, headers: { 'content-type': 'application/json' }, body: data.toString('base64') });
    }
  }

  /** Bot の WebSocket（Gateway）を、Mock 自身の Gateway へつなぐ。開くまでに届いたメッセージは溜めておく。 */
  private relayOpen(tunnel: WebSocket, id: string, path: string): void {
    const ws = new WebSocket(`${this.mockUrl().replace(/^http/, 'ws')}${path}`, { maxPayload: TUNNEL_MAX_PAYLOAD });
    const socket = { ws, queue: [] as (string | Buffer)[] };
    this.sockets.set(id, socket);
    ws.on('open', () => {
      for (const payload of socket.queue.splice(0)) ws.send(payload);
    });
    ws.on('message', (data, binary) => {
      const buffer = toBuffer(data);
      this.send(tunnel, { type: TunnelMessage.wsMessage, id, binary, data: binary ? buffer.toString('base64') : buffer.toString() });
    });
    ws.on('close', (code, reason) => {
      if (this.sockets.get(id) !== socket) return;
      this.sockets.delete(id);
      this.send(tunnel, { type: TunnelMessage.wsClose, id, code, reason: reason.toString() });
    });
    ws.on('error', () => {});
  }

  // --- 画面の指示 ---

  private readonly onEvent = (type: string, data: Json): void => {
    const target = this.target;
    if (!target || !this.connected) return;
    const { label } = target.project;
    if (type === 'TEST_RUN' && data.project === label) {
      void this.enqueue(async () => {
        let coverage: Json | null = null;
        try {
          ({ coverage } = await this.command(TunnelCommand.run, { project: label, ids: data.ids, channelId: data.channelId ?? null, args: data.args ?? {} }));
        } catch (error) {
          console.error(`Bot でテストを実行できません: ${(error as Error).message}`);
        }
        if (this.target !== target) return;
        this.tests.finish(this.connected ? label : null, coverage ?? null);
        if (this.connected) await this.sync().catch(() => {});
      });
    }
    if (type === 'COVERAGE_SAVE' && data.project === label) {
      void this.enqueue(async () => {
        const saved = await this.command(TunnelCommand.coverage, { project: label }).catch(() => ({ files: null }));
        this.tests.coverageSaved(label, saved.files ?? null);
      });
    }
    if (type === 'TEST_RELOAD') void this.enqueue(() => this.sync()).catch(() => {});
  };

  close(): void {
    this.disconnect();
    this.store.off('ui', this.onEvent);
  }
}
