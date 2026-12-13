import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Json, SeedChannel, SeedGuild, SeedInput, SeedRole, SeedUser, VoiceStatus } from '@dismock/server';
import type { APIMessage } from 'discord.js';
import { Actor, type MockMessage } from './actor.js';
import { connection, StartupError, verifyConnection } from './connection.js';
import { db } from './db/index.js';
import type { SheetSeed } from './db/sheets.js';
import type { SeedData } from './db/types.js';
import { MockApi } from './mock-api.js';
import { runtime } from './runtime.js';
import { Traffic } from './traffic.js';

/** Bot が公開している Client の最小限の形。discord.js の Client を想定している。 */
export interface BotClient {
  /** Gateway に接続する。 */
  login(token?: string): Promise<string>;
  /** 接続が完了しているか。 */
  isReady(): boolean;
  /** 接続を閉じる。 */
  destroy(): Promise<void> | void;
  /** REST API の設定。 */
  rest: { options: { api: string } };
  /** サーバーのキャッシュ。 */
  guilds: { cache: Map<string, unknown> };
  /** チャンネルのキャッシュ。 */
  channels: { cache: Map<string, unknown> };
  /** ユーザーのキャッシュ。 */
  users: { cache: Map<string, unknown> };
  /** Bot のユーザー。 */
  user?: { id: string } | null;
}

/** インメモリ DB ごとの初期データ。 */
export interface DbSeed {
  /** `pg` の初期データ。 */
  pg?: SeedData;
  /** `mysql2` の初期データ。 */
  mysql?: SeedData;
  /** `better-sqlite3` の初期データ。 */
  sqlite?: SeedData;
  /** Google スプレッドシートの初期データ。 */
  sheets?: SheetSeed;
}

/** テストで投入する初期データ。 */
export interface TestSeed extends SeedInput {
  /** インメモリ DB の初期データ。 */
  db?: DbSeed;
}

/** `dismock serve` の待ち受け。Mock がこの URL に接続する。`dismock serve` の引数を指定すると、引数を優先する。 */
export interface ServeOptions {
  /** バインド先。既定は `127.0.0.1`。変更するのは、信頼できるネットワークだけにする。 */
  host?: string;
  /** ポート。既定は `6471`。 */
  port?: number;
  /** TLS の証明書のファイル。`key` と一緒に指定すると、Mock は `https://` の URL で接続する。 */
  cert?: string;
  /** TLS の秘密鍵のファイル。 */
  key?: string;
}

/** {@link testClient} のオプション。 */
export interface TestClientOptions {
  /** Mock の URL。省略すると環境変数 `DISMOCK_URL`、`data/discord-mock-state.json` の順に探す。 */
  mockUrl?: string;
  /**
   * Mock のトークン。Bot が `client.login` にトークンを渡さないときは、この指定が必須。
   * 省略すると接続先の認証には環境変数 `DISMOCK_TOKEN`、`data/discord-mock-state.json` の順に探す。
   */
  token?: string;
  /** Client を公開していない Bot のエントリーファイル。読み込むと Bot が起動する。 */
  entry?: string;
  /** 起動時に自動で登録しない Bot のためのコマンド定義。 */
  commands?: Json[];
  /** テーブルの作成など。最初のテストの前に 1 回だけ実行する。 */
  setupDb?: () => Promise<void> | void;
  /** すべてのテストの前に投入する初期データ。 */
  seed?: TestSeed;
  /**
   * `dismock serve` で起動したときの待ち受け。`dismock test` と画面からの起動では使わない。
   *
   * @example
   * ```ts
   * export const testClient = disMock.testClient(client, { serve: { port: 7000 } });
   * ```
   */
  serve?: ServeOptions;
}

/** @internal */
export interface PrepareOptions {
  /**
   * テストを実行するユーザー。`'login'` はログイン中のユーザーで、ID かユーザー名、そのリストも指定できる。
   * 省略すると `'login'` として扱う。
   */
  users?: string | string[];
  seed?: TestSeed;
  /** チャンネルに表示するテストの区切りの名前。 */
  label?: string;
  /** テストを実行するチャンネル。画面で開いているチャンネルが渡される。 */
  channelId?: string;
}

/** @internal */
export interface Prepared {
  user: Json;
  actor: Actor;
  /** `users` にリストを指定したときの、すべてのユーザーの `Actor`。 */
  actors: Actor[];
  guild: Json;
  channel: Json;
  seeded: Json;
  /** テストが始まってからの Bot の通信。 */
  traffic: Traffic;
}

const READY_TIMEOUT_MS = 5000;
const LOGIN_POLL_MS = 5;
const TEXT_CHANNEL = 0;
const LOGIN_USER = 'login';

function isOptions(value: unknown): value is TestClientOptions {
  return typeof (value as BotClient | undefined)?.login !== 'function';
}

/**
 * 本物の Client をラップし、Mock の操作と Client のメソッドを同じインスタンスから呼び出せるようにする。
 *
 * @remarks
 * 名前が重なる `users` などは Mock の操作を優先する。本物の Client のものは {@link TestClient.client} から使う。
 * Bot 固有の操作は、このクラスを継承してメソッドを追加する。
 *
 * @example
 * ```ts
 * import * as disMock from '@dismock/client';
 * import { client } from '../src/bot.ts';
 *
 * class MyTestBotClient extends disMock.TestClient {
 *   greetings() {
 *     return disMock.db.pg().rows('greetings');
 *   }
 * }
 *
 * export const testClient = new MyTestBotClient(client, { token: disMock.connection().token });
 * ```
 *
 * `greetings` を読み取るだけなので、実行の前後で内容は変わらない。
 *
 * 実行前と実行後（`greetings`）
 *
 * ```table
 * | name |
 * |---|
 * | alice |
 * ```
 */
export class TestClient {
  private bot?: BotClient;
  private api?: MockApi;
  private readonly options: TestClientOptions;
  private dbReady = false;
  private verified?: Promise<void>;
  private defaultChannelId?: string;
  private defaultGuildId?: string;
  private loggedInUserId?: string | null;

  /** インメモリ DB。 */
  readonly db = db;

  /** ダミーユーザーを追加する。 */
  readonly users = {
    create: async (input: SeedUser): Promise<Json> => (await this.seed({ users: [input] })).users[0],
  };

  /** チャンネルを追加する。 */
  readonly channels = {
    create: async (input: SeedChannel): Promise<Json> => (await this.seed({ channels: [input] })).channels[0],
  };

  /** ロールを追加する。 */
  readonly roles = {
    create: async (input: SeedRole): Promise<Json> => (await this.seed({ roles: [input] })).roles[0],
  };

  /** サーバーを追加する。 */
  readonly guilds = {
    create: async (input: SeedGuild): Promise<Json> => (await this.seed({ guilds: [input] })).guilds[0],
  };

  /**
   * @param client - 本物の Client またはオプション。
   * @param options - `client` に本物の Client を渡したときのオプション。
   */
  constructor(client?: BotClient | TestClientOptions, options?: TestClientOptions) {
    this.bot = isOptions(client) ? undefined : client;
    this.options = isOptions(client) ? (client ?? {}) : (options ?? {});
    if (this.options.mockUrl) runtime.overrides.url = this.options.mockUrl;
    if (this.options.token) runtime.overrides.token = this.options.token;

    // Mock の操作を優先し、それ以外は本物の Client の持つプロパティを返す。
    const proxy = new Proxy(this, {
      get(target, key) {
        if (key in target) return Reflect.get(target, key, target);
        const value = target.bot?.[key as keyof BotClient] as unknown;
        return typeof value === 'function' ? value.bind(target.bot) : value;
      },
    });
    runtime.testClient = proxy;
    return proxy;
  }

  /**
   * `serve` オプション。
   *
   * @internal
   */
  get serveOptions(): ServeOptions {
    return this.options.serve ?? {};
  }

  /** 本物の Client。`bot.users` などの名前が重なるものはこちらから使う。 */
  get client(): BotClient {
    if (!this.bot) throw new Error('dismock: Bot がまだ起動していません');
    return this.bot;
  }

  private async mock(): Promise<MockApi> {
    await this.connect();
    this.api ??= new MockApi(connection());
    return this.api;
  }

  /** Mock に接続でき、トークンが一致することを確認する。 */
  connect(): Promise<void> {
    this.verified ??= verifyConnection();
    return this.verified;
  }

  /** Bot を Mock の Gateway にログインさせ、準備が完了するまで待つ。 */
  async login(): Promise<void> {
    const api = await this.mock();
    if (this.options.commands) await api.registerCommands(this.options.commands);
    if (this.options.entry) await this.loadEntry();
    const bot = this.client;
    if (!bot.isReady() && !this.options.entry) {
      bot.rest.options.api = `${connection().url}/api`;
      await bot.login();
    }
    await this.waitUntilReady(bot);
    await this.waitForCommands();
  }

  private async loadEntry(): Promise<void> {
    if (this.bot) return;
    await import(pathToFileURL(resolve(this.options.entry!)).href);
    this.bot = await this.waitForLogin();
  }

  /** Sapphire は `ready` の後でコマンドを登録するので、完了を待ってからテストを始める。 */
  private async waitForCommands(): Promise<void> {
    if (!runtime.commandsRegistered) return;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`dismock: コマンドの登録が ${READY_TIMEOUT_MS}ms 以内に完了しませんでした`)),
        READY_TIMEOUT_MS,
      );
    });
    await Promise.race([runtime.commandsRegistered, timeout]).finally(() => clearTimeout(timer));
  }

  /** Sapphire のように、エントリーの読み込みが終わった後で login する Bot を待つ。 */
  private async waitForLogin(): Promise<BotClient> {
    const deadline = Date.now() + READY_TIMEOUT_MS;
    while (Date.now() <= deadline) {
      if (runtime.loginError) throw runtime.loginError;
      const client = runtime.loginClients.at(-1) as BotClient | undefined;
      if (client) return client;
      await new Promise((done) => setTimeout(done, LOGIN_POLL_MS));
    }
    throw new Error(`dismock: ${this.options.entry} は ${READY_TIMEOUT_MS}ms 以内に client.login を呼び出しませんでした`);
  }

  private async waitUntilReady(bot: BotClient): Promise<void> {
    const deadline = Date.now() + READY_TIMEOUT_MS;
    while (!bot.isReady()) {
      if (Date.now() > deadline) throw new Error(`dismock: Bot が ${READY_TIMEOUT_MS}ms 以内に準備完了になりませんでした`);
      await new Promise((done) => setTimeout(done, LOGIN_POLL_MS));
    }
  }

  /**
   * ダミーデータと DB を初期データとして投入する。
   *
   * @param input - 投入するデータ。ロールやチャンネルは名前で参照できる。
   * @returns 追加されたサーバー、ロール、チャンネル、ユーザー。
   */
  async seed(input: TestSeed): Promise<Json> {
    const { db: dbSeed, ...rest } = input;
    const discord = { ...rest, users: rest.users?.map((user) => ({ temporary: true, ...user })) };
    if (dbSeed?.pg) await db.pg().seed(dbSeed.pg);
    if (dbSeed?.mysql) db.mysql().seed(dbSeed.mysql);
    if (dbSeed?.sqlite) db.sqlite().seed(dbSeed.sqlite);
    if (dbSeed?.sheets) db.sheets().seed(dbSeed.sheets);
    return (await this.mock()).seed({ defaultGuild: this.defaultGuildId, ...discord });
  }

  /**
   * テストの準備をする。状態は初期化せず、今のデータの上でテストを実行する。
   * 操作するユーザーは `users` の指定がなければログイン中のユーザーで、`seed` で追加したユーザーは操作に使わない。
   * チャンネルは `seed` の指定がなければ、画面で開いているチャンネルを使う。
   *
   * @internal
   */
  async prepare(options: PrepareOptions = {}): Promise<Prepared> {
    const api = await this.mock();
    await this.start();
    const target = options.channelId ? (await api.state()).channels[options.channelId] : undefined;
    this.defaultGuildId = target?.guild_id;
    const seeded = await this.seed(this.merge(this.options.seed, options.seed));

    const users = await this.resolveUsers(api, options.users);
    const channel = await this.pickChannel(api, seeded, target);
    const guildId = channel.guild_id as string;
    const state = await api.state();
    for (const user of users) {
      if (!state.guilds[guildId].members[user.id]) await api.join(guildId, user.id);
    }
    const user = users[0]!;
    await api.switchUser(user.id);
    if (options.label) await api.mark(channel.id, options.label);
    this.defaultChannelId = channel.id;
    const guild = (await api.state()).guilds[guildId];
    // 準備の通信を含めないよう、最後に今の位置を記録する。テストごとに記録し直すので、前のテストの通信も含まない。
    const { cursor } = await api.traffic();
    return {
      user,
      actor: this.as(user),
      actors: users.map((item) => this.as(item)),
      guild,
      channel,
      seeded,
      traffic: new Traffic(async () => (await api.traffic(cursor)).entries),
    };
  }

  /** `users` の指定をユーザーに変換する。ID とユーザー名のどちらでも指定できる。 */
  private async resolveUsers(api: MockApi, users: PrepareOptions['users'] = LOGIN_USER): Promise<Json[]> {
    const state = await api.state();
    const all = Object.values<Json>(state.users);
    return Promise.all(
      [users].flat().map(async (ref) => {
        if (ref === LOGIN_USER) {
          const loggedIn = state.users[this.loggedInUserId ?? state.activeUserId] as Json | undefined;
          return loggedIn ?? (await this.seed({ users: [{ username: 'test-user' }] })).users[0];
        }
        const found = all.find((user) => user.id === ref || user.username === ref);
        if (!found) throw new Error(`dismock: ダミーユーザーが見つかりません: ${ref}`);
        return found;
      }),
    );
  }

  private async pickChannel(api: MockApi, seeded: Json, target?: Json): Promise<Json> {
    const seededChannel = seeded.channels.find((channel: Json) => channel.type === TEXT_CHANNEL) as Json | undefined;
    if (seededChannel) return seededChannel;
    if (target) return target;
    const state = await api.state();
    const guild = (seeded.guilds[0] ?? Object.values<Json>(state.guilds)[0]) as Json | undefined;
    const channels = Object.values<Json>(state.channels)
      .filter((channel) => channel.guild_id === guild?.id && channel.type === TEXT_CHANNEL)
      .sort((a, b) => a.position - b.position);
    return channels[0] ?? (await this.seed({ channels: [{ name: 'general', guild: guild?.id }] })).channels[0];
  }

  /** Bot のログインと DB の準備に失敗すると、どのテストも実行できない。 */
  private async start(): Promise<void> {
    try {
      if (!this.bot?.isReady()) await this.login();
      if (!this.dbReady) {
        this.dbReady = true;
        await this.options.setupDb?.();
      }
    } catch (error) {
      if (error instanceof StartupError) throw error;
      throw new StartupError(`Bot を起動できません: ${(error as Error).message}`, { cause: error });
    }
  }

  private merge(base: TestSeed = {}, extra: TestSeed = {}): TestSeed {
    return {
      guilds: [...(base.guilds ?? []), ...(extra.guilds ?? [])],
      roles: [...(base.roles ?? []), ...(extra.roles ?? [])],
      channels: [...(base.channels ?? []), ...(extra.channels ?? [])],
      users: [...(base.users ?? []), ...(extra.users ?? [])],
      db: { ...base.db, ...extra.db },
    };
  }

  /**
   * テストの前後で、画面でログインしているユーザーを維持する。
   *
   * @internal
   */
  async beginTestSession(): Promise<void> {
    this.loggedInUserId = (await (await this.mock()).state()).activeUserId;
  }

  /** @internal */
  async endTestSession(): Promise<void> {
    if (this.loggedInUserId) await (await this.mock()).switchUser(this.loggedInUserId);
  }

  /**
   * テストを実行せず Bot を起動したままにする。画面からの手動操作に使う。
   *
   * @internal
   */
  async serve(): Promise<void> {
    await this.mock();
    await this.start();
  }

  /**
   * 指定したユーザーとして操作する {@link Actor} を返す。
   *
   * @param user - ユーザーまたはユーザーの ID。
   */
  as(user: Json | string): Actor {
    const target = typeof user === 'string' ? { id: user } : user;
    if (!this.api) throw new Error('dismock: テストの実行中に呼び出してください');
    return new Actor(this.api, target, () => this.defaultChannelId);
  }

  /**
   * Bot のボイスチャンネルへの接続状態を返す。
   *
   * @param guildId - サーバーの ID。
   * @returns 接続状態。Bot が接続していなければ `null`。
   */
  async voiceStatus(guildId: string): Promise<VoiceStatus | null> {
    return (await this.mock()).voiceStatus(guildId);
  }

  /**
   * メッセージの履歴を返す。DM は {@link Actor.dms} で取得する。
   *
   * @param channelId - チャンネルの ID。省略するとすべてのチャンネル。
   */
  async messages(channelId?: string): Promise<MockMessage[]> {
    return (await this.mock()).messages(channelId);
  }

  /**
   * Bot が送信したメッセージだけを返す。
   *
   * @param channelId - チャンネルの ID。省略するとすべてのチャンネル。
   */
  async botMessages(channelId?: string): Promise<MockMessage[]> {
    const state = await (await this.mock()).state();
    const messages = await this.messages(channelId);
    return messages.filter((message) => message.author.id === state.botUserId);
  }

  /**
   * インタラクションの応答に続けて送信されたフォローアップを、古い順に返す。
   *
   * @param reply - {@link Actor.command} などの応答。
   * @returns フォローアップのメッセージ。
   *
   * @example
   * ```ts
   * const reply = await actor.command('report');
   * await expect.poll(() => bot.followUps(reply)).toHaveLength(1);
   * ```
   */
  async followUps(reply: Pick<APIMessage, 'id' | 'channel_id'>): Promise<MockMessage[]> {
    const messages = await this.botMessages(reply.channel_id);
    return messages.filter((message) => message.interaction_metadata?.original_response_message_id === reply.id);
  }


  /** Mock の状態を返す。DM の内容は含まない。 */
  async state(): Promise<Json> {
    return (await this.mock()).state();
  }

  /** 本物の Client の接続を閉じる。 */
  async destroy(): Promise<void> {
    await this.bot?.destroy();
  }
}

/**
 * 本物の Client をラップし、Mock と Client の両方のメソッドを持つ {@link TestClient} を返す。
 *
 * @param client - 本物の Client またはオプション。Client を公開していない Bot は `entry` を指定する。
 * @param options - `client` に本物の Client を渡したときのオプション。
 *
 * @example
 * ```ts
 * import * as disMock from '@dismock/client';
 *
 * export const testClient = disMock.testClient({ entry: 'src/index.ts', token: disMock.connection().token });
 * ```
 */
export function testClient(client: BotClient | TestClientOptions, options?: TestClientOptions): TestClient & BotClient {
  return new TestClient(client, options) as TestClient & BotClient;
}
