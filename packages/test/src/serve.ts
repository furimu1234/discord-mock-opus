import { randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { connection, StartupError } from '@dismock/client';
import { SERVE_PATHS } from '#server-constants';

/** Mock からの指示を Bot のプロセスで実行する。`project` は Mock の画面でのプロジェクトのラベル。 */
export interface BotSession {
  list(project: string): Promise<unknown[]>;
  /** テストを実行し、カバレッジの要約を返す。 */
  run(project: string, ids: string[], channelId?: string): Promise<unknown>;
  /** 最後に実行したテストのカバレッジの HTML。実行していなければ `null`。 */
  saveCoverage(project: string): Promise<Record<string, string> | null>;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function sameToken(header: string | undefined, token: string): boolean {
  const given = Buffer.from(header?.replace(/^Bot\s+/i, '') ?? '');
  const expected = Buffer.from(token);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (!req.headers['content-type']?.startsWith('application/json')) throw new HttpError(415, 'application/json が必要です');
  let text = '';
  for await (const chunk of req) text += chunk;
  const body = JSON.parse(text || '{}') as unknown;
  if (!body || typeof body !== 'object') throw new HttpError(400, 'JSON のオブジェクトが必要です');
  return body as Record<string, unknown>;
}

function requireProject(body: Record<string, unknown>): string {
  if (typeof body.project !== 'string' || !body.project) throw new HttpError(400, 'project が必要です');
  return body.project;
}

/**
 * testClient の API を待ち受ける。Mock のトークンで認証し、ブラウザからの呼び出しは拒否する。
 * 指示は 1 つずつ処理し、実行中に届いた指示は 409 で拒否する。
 */
export function listen(session: BotSession, host: string, port: number): Promise<string> {
  // `--watch` で起動し直したことを Mock が知り、テストの一覧を取得し直せるようにする。
  const instance = randomUUID();
  let busy = false;
  const exclusive = async <T>(task: () => Promise<T>): Promise<T> => {
    if (busy) throw new HttpError(409, 'テストの実行中です');
    busy = true;
    try {
      return await task();
    } finally {
      busy = false;
    }
  };

  const handle = async (req: IncomingMessage): Promise<unknown> => {
    // Mock は Node から呼び出すので Origin を送らない。ブラウザのページからの呼び出しを拒否する。
    if (req.headers.origin) throw new HttpError(403, 'ブラウザからは呼び出せません');
    if (!sameToken(req.headers.authorization, connection().token)) throw new HttpError(401, '401: Unauthorized');
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    if (req.method === 'GET' && path === SERVE_PATHS.health) return { ok: true, busy, instance };
    if (req.method !== 'POST') throw new HttpError(404, '404: Not Found');
    const body = await readJson(req);
    if (path === SERVE_PATHS.tests) return exclusive(async () => ({ tests: await session.list(requireProject(body)) }));
    if (path === SERVE_PATHS.coverage) return exclusive(async () => ({ files: await session.saveCoverage(requireProject(body)) }));
    if (path === SERVE_PATHS.run) {
      const ids = body.ids;
      if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string')) throw new HttpError(400, 'ids が必要です');
      const channelId = typeof body.channelId === 'string' ? body.channelId : undefined;
      return exclusive(async () => ({ coverage: (await session.run(requireProject(body), ids as string[], channelId)) ?? null }));
    }
    throw new HttpError(404, '404: Not Found');
  };

  const respond = (res: ServerResponse, status: number, data: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(data));
  };

  const server = createServer((req, res) => {
    handle(req).then(
      (data) => respond(res, 200, data),
      (error: unknown) => {
        const status = error instanceof HttpError ? error.status : error instanceof SyntaxError ? 400 : 500;
        respond(res, status, { message: error instanceof Error ? error.message : String(error) });
      },
    );
  });
  // テストの実行は長くかかるので、応答を待つ間に接続を切らない。
  server.requestTimeout = 0;
  return new Promise((ready, failed) => {
    server.once('error', (error: NodeJS.ErrnoException) =>
      failed(new StartupError(error.code === 'EADDRINUSE' ? `ポート ${port} は使用中です` : error.message)),
    );
    server.listen(port, host, () => {
      const address = server.address();
      const bound = typeof address === 'object' && address ? address.port : port;
      ready(`http://${host.includes(':') ? `[${host}]` : host}:${bound}`);
    });
  });
}
