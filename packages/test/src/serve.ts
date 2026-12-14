import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { type NetworkInterfaceInfo, networkInterfaces } from 'node:os';
import type { Duplex } from 'node:stream';
import { StartupError } from '@dismock/client';
import {
  TUNNEL_AUTH_FAILED,
  TUNNEL_MAX_PAYLOAD,
  TUNNEL_PATH,
  TUNNEL_PROTOCOL,
  TUNNEL_SIGNER,
  TunnelCommand,
  TunnelMessage,
  type TestRunArgs,
} from '#server-constants';
import { type RawData, WebSocket, WebSocketServer } from 'ws';

/** Mock からの指示を Bot のプロセスで実行する。`project` は Mock の画面でのプロジェクトのラベル。 */
export interface BotSession {
  list(project: string): Promise<unknown[]>;
  /** テストを実行し、カバレッジの要約を返す。 */
  /** `args` はテストの ID ごとの引数の入力。ないテストは既定値で実行する。 */
  run(project: string, ids: string[], channelId?: string, args?: TestRunArgs): Promise<unknown>;
  /** 最後に実行したテストのカバレッジの HTML。実行していなければ `null`。 */
  saveCoverage(project: string): Promise<Record<string, string> | null>;
}

export interface TunnelOptions {
  host: string;
  port: number;
  token: string;
  /** TLS の証明書と秘密鍵のファイル。両方を指定すると `wss://` で待ち受ける。 */
  cert?: string;
  key?: string;
}

type Message = Record<string, unknown> & { type: string };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Mock の認証を待つ時間。 */
const AUTH_TIMEOUT_MS = 10000;
/** WebSocket の close code のうち、送れない値。受け取ったときは別の値で閉じる。 */
const RESERVED_CLOSE_CODES = new Set([1004, 1005, 1006, 1015]);
const NORMAL_CLOSE = 1000;
/** Mock との接続が切れたときに Bot の Gateway を閉じる値。discord.js は接続し直す。 */
const GOING_AWAY = 1001;
/** 中継しないヘッダー。長さや圧縮は中継の後で変わる。 */
const HOP_BY_HOP = new Set(['host', 'connection', 'keep-alive', 'transfer-encoding', 'content-length', 'content-encoding', 'accept-encoding', 'upgrade']);

/** 認証の署名。トークンそのものは送らない。 */
export const signNonce = (token: string, signer: string, nonce: string) => createHmac('sha256', token).update(`${signer}:${nonce}`).digest('hex');

function sameProof(given: unknown, expected: string): boolean {
  if (typeof given !== 'string') return false;
  const [a, b] = [Buffer.from(given), Buffer.from(expected)];
  return a.length === b.length && timingSafeEqual(a, b);
}

const isText = (contentType: string | undefined) => /json|^text\//.test(contentType ?? '');

/** Mock の管理画面に登録できる `dismock serve` の URL。`label` は表示の見出し（ネットワークインターフェースの名前など）。 */
export interface ServeUrl {
  label: string;
  url: string;
}

/** すべてのアドレスで待ち受けるホスト。表示にはこのマシンの外部向けの IP を使う。 */
const WILDCARD_HOSTS: Record<string, readonly string[]> = {
  '0.0.0.0': ['IPv4'],
  '::': ['IPv4', 'IPv6'],
};

/** すべてのアドレスで待ち受け、外部向けの IP が 1 つもないときに表示するホスト。 */
const FALLBACK_HOST = '127.0.0.1';

/** 見出し。明示したホストと、外部向けの IP がないときに使う。 */
const LOCAL_LABEL = 'Local';

/** IPv6 のリンクローカル（`fe80::/10`）。インターフェースの指定（`%eth0`）が要り、URL にできない。 */
const LINK_LOCAL_IPV6 = /^fe[89ab][0-9a-f]:/i;

/**
 * 待ち受けのホストから、Mock の管理画面にそのまま登録できる URL の一覧を求める。
 * `0.0.0.0` は IPv4、`::` は IPv4 と IPv6 の外部向けの IP（`internal === false`）をすべて返す（LAN、Tailscale、Docker など）。
 * IPv6 のリンクローカルは除く。外部向けの IP がなければ `127.0.0.1` を返す。それ以外のホストはその値だけを返す。
 * @internal
 */
export function serveUrls(
  host: string,
  port: number,
  secure: boolean,
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
): ServeUrl[] {
  const scheme = secure ? 'https' : 'http';
  const toUrl = (address: string) => `${scheme}://${address.includes(':') ? `[${address}]` : address}:${port}`;
  const families = WILDCARD_HOSTS[host];
  if (!families) return [{ label: LOCAL_LABEL, url: toUrl(host) }];
  const urls: ServeUrl[] = [];
  for (const [name, infos] of Object.entries(interfaces)) {
    for (const info of infos ?? []) {
      if (info.internal || !families.includes(info.family)) continue;
      if (info.family === 'IPv6' && LINK_LOCAL_IPV6.test(info.address)) continue;
      const url = toUrl(info.address);
      if (!urls.some((entry) => entry.url === url)) urls.push({ label: name, url });
    }
  }
  return urls.length > 0 ? urls : [{ label: LOCAL_LABEL, url: toUrl(FALLBACK_HOST) }];
}

/** URL の先頭（`http://host:port`）を置き換える。WebSocket の `ws://` も一緒に置き換える。 */
function swapBase(text: string, from: string, to: string): string {
  const ws = (url: string) => url.replace(/^http/, 'ws');
  return text.replaceAll(from, to).replaceAll(ws(from), ws(to));
}

function relayHeaders(headers: Record<string, string | string[] | undefined>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers)
      .filter(([name, value]) => value !== undefined && !HOP_BY_HOP.has(name.toLowerCase()))
      .map(([name, value]) => [name, Array.isArray(value) ? value.join(', ') : String(value)]),
  );
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

const toBuffer = (data: RawData) => (Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer));

/**
 * `dismock serve` の待ち受け。Bot のプロセスがサーバーになり、Mock が外向きに接続してくる。
 *
 * - 公開の待ち受け（`host:port`）は Mock の接続だけを受ける。Mock のトークンで互いに署名を確かめ、トークンそのものは送らない。
 * - Bot は Mock の代わりに、`127.0.0.1` の中継の窓口に接続する。REST、Gateway、テストの報告は、Mock との接続で中継する。
 *   Mock の URL を指す値（Gateway の URL、添付の URL）は、中継の窓口の URL に置き換えて Bot に渡す。
 */
export class BotTunnel {
  /** 認証が済んだ Mock との接続。 */
  private mock: WebSocket | null = null;
  /** Mock の URL。中継で置き換える。 */
  private mockBase = '';
  private relayBase = '';
  private readonly pending = new Map<string, { done: (message: Message) => void; failed: (error: Error) => void }>();
  /** Bot の WebSocket（Gateway）。 */
  private readonly sockets = new Map<string, WebSocket>();
  private session: Promise<BotSession>;
  private provideSession!: (session: BotSession) => void;
  private waiters: (() => void)[] = [];
  private readonly relayWss = new WebSocketServer({ noServer: true, maxPayload: TUNNEL_MAX_PAYLOAD });
  private readonly tunnelWss = new WebSocketServer({ noServer: true, maxPayload: TUNNEL_MAX_PAYLOAD });

  constructor(private readonly options: TunnelOptions) {
    this.session = new Promise((provide) => {
      this.provideSession = provide;
    });
  }

  /** 待ち受けを始め、Mock が接続する URL と、Bot が接続する中継の窓口の URL を返す。 */
  async start(): Promise<{ publicUrls: ServeUrl[]; relayUrl: string }> {
    const { host, port, cert, key } = this.options;
    if (Boolean(cert) !== Boolean(key)) throw new StartupError('TLS には証明書（cert）と秘密鍵（key）の両方を指定してください');
    const tls = cert && key ? { cert: readFileSync(cert), key: readFileSync(key) } : undefined;
    const secure = Boolean(tls);
    const publicServer = tls
      ? createHttpsServer(tls, (req, res) => this.refuse(req, res))
      : createHttpServer((req, res) => this.refuse(req, res));
    publicServer.on('upgrade', (req, socket, head) => this.acceptMock(req, socket, head));
    const relayServer = createHttpServer((req, res) => void this.relayHttp(req, res));
    relayServer.requestTimeout = 0;
    relayServer.on('upgrade', (req, socket, head) => this.relayUpgrade(req, socket, head));

    const publicPort = await listen(publicServer, port, host);
    const relayPort = await listen(relayServer, 0, '127.0.0.1');
    this.relayBase = `http://127.0.0.1:${relayPort}`;
    return { publicUrls: serveUrls(host, publicPort, secure), relayUrl: this.relayBase };
  }

  /** Mock が接続するまで待つ。 */
  connected(): Promise<void> {
    if (this.mock) return Promise.resolve();
    return new Promise((done) => this.waiters.push(done));
  }

  /** Bot の起動が終わり、指示を受けられるようになった。 */
  ready(session: BotSession): void {
    this.provideSession(session);
  }

  // --- 公開の待ち受け ---

  /** 接続の他のリクエストには答えない。古い Mock（HTTP の API を呼ぶ版）には、更新を促す。 */
  private refuse(_req: IncomingMessage, res: ServerResponse): void {
    res.writeHead(426, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ message: 'この Bot には WebSocket で接続します。dismock（Mock）を新しい版にしてください' }));
  }

  private acceptMock(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    // Mock は Node から接続するので Origin を送らない。ブラウザのページからの接続を拒否する。
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    if (req.headers.origin || path !== TUNNEL_PATH) {
      socket.destroy();
      return;
    }
    this.tunnelWss.handleUpgrade(req, socket, head, (ws) => this.authenticate(ws));
  }

  private authenticate(ws: WebSocket): void {
    const nonce = randomBytes(32).toString('hex');
    const timer = setTimeout(() => ws.close(TUNNEL_AUTH_FAILED, 'authentication timed out'), AUTH_TIMEOUT_MS);
    ws.once('message', (data) => {
      clearTimeout(timer);
      let message: Message;
      try {
        message = JSON.parse(toBuffer(data).toString()) as Message;
      } catch {
        ws.close(TUNNEL_AUTH_FAILED, 'invalid message');
        return;
      }
      const { token } = this.options;
      if (
        message.type !== TunnelMessage.auth ||
        message.protocol !== TUNNEL_PROTOCOL ||
        !sameProof(message.proof, signNonce(token, TUNNEL_SIGNER.mock, nonce)) ||
        typeof message.nonce !== 'string' ||
        typeof message.mockUrl !== 'string'
      ) {
        console.error('Mock の認証に失敗しました。Mock のトークンが DISMOCK_TOKEN と一致しているか確認してください');
        ws.close(TUNNEL_AUTH_FAILED, 'authentication failed');
        return;
      }
      ws.send(JSON.stringify({ type: TunnelMessage.welcome, proof: signNonce(token, TUNNEL_SIGNER.bot, message.nonce) }));
      this.attach(ws, message.mockUrl);
    });
    ws.send(JSON.stringify({ type: TunnelMessage.hello, protocol: TUNNEL_PROTOCOL, nonce }));
  }

  /** 認証が済んだ Mock に切り替える。前の接続は閉じる（Mock を起動し直したときなど）。 */
  private attach(ws: WebSocket, mockUrl: string): void {
    const previous = this.mock;
    if (previous) {
      this.detach(previous);
      previous.close(NORMAL_CLOSE, 'replaced');
    }
    this.mock = ws;
    this.mockBase = mockUrl.replace(/\/+$/, '');
    console.log(`Mock が接続しました（${this.mockBase}）`);
    ws.on('message', (data) => this.onMockMessage(ws, data));
    ws.on('close', () => {
      if (this.mock !== ws) return;
      this.detach(ws);
      console.error('Mock との接続が切れました。Mock が接続し直すのを待っています');
    });
    for (const done of this.waiters.splice(0)) done();
  }

  /** 接続が切れたら、中継中のリクエストを失敗させ、Bot の Gateway を閉じる。 */
  private detach(ws: WebSocket): void {
    if (this.mock !== ws) return;
    this.mock = null;
    for (const { failed } of this.pending.values()) failed(new Error('Mock との接続が切れました'));
    this.pending.clear();
    for (const socket of this.sockets.values()) socket.close(GOING_AWAY, 'dismock disconnected');
    this.sockets.clear();
  }

  private send(message: Message): void {
    if (this.mock?.readyState === WebSocket.OPEN) this.mock.send(JSON.stringify(message));
  }

  private onMockMessage(ws: WebSocket, data: RawData): void {
    if (this.mock !== ws) return;
    let message: Message;
    try {
      message = JSON.parse(toBuffer(data).toString()) as Message;
    } catch {
      return;
    }
    const id = String(message.id ?? '');
    if (message.type === TunnelMessage.httpResponse) {
      this.pending.get(id)?.done(message);
      this.pending.delete(id);
    } else if (message.type === TunnelMessage.wsMessage) {
      const socket = this.sockets.get(id);
      if (!socket) return;
      if (message.binary) socket.send(Buffer.from(String(message.data), 'base64'));
      else socket.send(swapBase(String(message.data), this.mockBase, this.relayBase));
    } else if (message.type === TunnelMessage.wsClose) {
      const socket = this.sockets.get(id);
      this.sockets.delete(id);
      const code = Number(message.code);
      socket?.close(RESERVED_CLOSE_CODES.has(code) || !code ? GOING_AWAY : code, String(message.reason ?? ''));
    } else if (message.type === TunnelMessage.command) {
      void this.runCommand(id, String(message.name), (message.body ?? {}) as Record<string, unknown>);
    }
  }

  private async runCommand(id: string, name: string, body: Record<string, unknown>): Promise<void> {
    try {
      const session = await this.session;
      const project = String(body.project ?? '');
      let data: unknown;
      if (name === TunnelCommand.tests) data = { tests: await session.list(project) };
      else if (name === TunnelCommand.coverage) data = { files: await session.saveCoverage(project) };
      else if (name === TunnelCommand.run) {
        const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
        const channelId = typeof body.channelId === 'string' ? body.channelId : undefined;
        const args = isRecord(body.args) ? (body.args as TestRunArgs) : undefined;
        data = { coverage: (await session.run(project, ids, channelId, args)) ?? null };
      } else throw new Error(`知らない指示です: ${name}`);
      this.send({ type: TunnelMessage.commandResult, id, ok: true, data });
    } catch (error) {
      this.send({ type: TunnelMessage.commandResult, id, ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  }

  // --- Bot の中継の窓口 ---

  private async relayHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.mock) {
      res.writeHead(503, { 'content-type': 'application/json' }).end(JSON.stringify({ message: 'Mock が接続していません', code: 0 }));
      return;
    }
    try {
      const raw = await readBody(req);
      const contentType = req.headers['content-type'];
      const body = isText(contentType) ? Buffer.from(swapBase(raw.toString(), this.relayBase, this.mockBase)) : raw;
      const id = randomUUID();
      const response = await new Promise<Message>((done, failed) => {
        this.pending.set(id, { done, failed });
        this.send({ type: TunnelMessage.http, id, method: req.method ?? 'GET', path: req.url ?? '/', headers: relayHeaders(req.headers), body: body.toString('base64') });
      });
      const headers = (response.headers ?? {}) as Record<string, string>;
      const data = Buffer.from(String(response.body ?? ''), 'base64');
      const content = isText(headers['content-type']) ? Buffer.from(swapBase(data.toString(), this.mockBase, this.relayBase)) : data;
      res.writeHead(Number(response.status), relayHeaders(headers)).end(content);
    } catch (error) {
      if (res.headersSent) return void res.destroy();
      res.writeHead(502, { 'content-type': 'application/json' }).end(JSON.stringify({ message: (error as Error).message, code: 0 }));
    }
  }

  private relayUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    if (!this.mock) {
      socket.destroy();
      return;
    }
    this.relayWss.handleUpgrade(req, socket, head, (ws) => {
      const id = randomUUID();
      this.sockets.set(id, ws);
      this.send({ type: TunnelMessage.wsOpen, id, path: req.url ?? '/' });
      ws.on('message', (data, binary) => {
        const buffer = toBuffer(data);
        this.send({
          type: TunnelMessage.wsMessage,
          id,
          binary,
          data: binary ? buffer.toString('base64') : swapBase(buffer.toString(), this.relayBase, this.mockBase),
        });
      });
      ws.on('close', (code, reason) => {
        if (this.sockets.get(id) !== ws) return;
        this.sockets.delete(id);
        this.send({ type: TunnelMessage.wsClose, id, code, reason: reason.toString() });
      });
    });
  }
}

function listen(server: Server, port: number, host: string): Promise<number> {
  return new Promise((ready, failed) => {
    server.once('error', (error: NodeJS.ErrnoException) =>
      failed(new StartupError(error.code === 'EADDRINUSE' ? `ポート ${port} は使用中です` : error.message)),
    );
    server.listen(port, host, () => {
      const address = server.address();
      ready(typeof address === 'object' && address ? address.port : port);
    });
  });
}
