export const DEFAULT_HOST = '127.0.0.1';

/** 画面からのリクエストの印。画面で作ったものは、Mock を起動し直しても残す。 */
export const WEB_ORIGIN_HEADER = 'x-dismock-origin';
export const WEB_ORIGIN = 'web';

/** 状態を保存する JSON のファイル名。 */
export const STATE_FILE_NAME = 'discord-mock-state.json';
/** 起動したときに画面の URL を出力する行の先頭。配布版のウインドウが読み取って開く。 */
export const URL_LINE_PREFIX = 'dismock: ';
/** 親のプロセスが IPC で Mock の停止を指示するメッセージ。 */
export const MOCK_STOP_MESSAGE = 'dismock:stop';

/** ターミナル、画面、ドキュメントに表示する、非公式であることと商標の表示。 */
export const LEGAL_NOTICE = 'dismock は Discord Inc. とは関係のない非公式のツールです。Discord は Discord Inc. の商標です。';
export const DEFAULT_PORT = 6470;

/** `dismock serve` の testClient の API の既定のポート。 */
export const DEFAULT_SERVE_PORT = 6471;

/**
 * `dismock serve` の Bot と Mock の接続。Bot のプロセスがサーバーとして待ち受け、Mock が外向きに WebSocket で接続する。
 * Bot の Discord の通信、テストの指示、結果の報告は、すべてこの接続で中継する。
 */
export const TUNNEL_PATH = '/dismock/tunnel';

/** 接続の取り決めの版。合わないときは接続しない。 */
export const TUNNEL_PROTOCOL = 1;

/** 接続で送り合うメッセージの種類。 */
export const TunnelMessage = {
  /** Bot → Mock: 認証の問いかけ。 */
  hello: 'hello',
  /** Mock → Bot: 問いかけへの答えと、Mock からの問いかけ。 */
  auth: 'auth',
  /** Bot → Mock: Mock の問いかけへの答え。これで接続が完了する。 */
  welcome: 'welcome',
  /** Bot → Mock: Bot の HTTP のリクエスト。 */
  http: 'http',
  /** Mock → Bot: HTTP のレスポンス。 */
  httpResponse: 'http-response',
  /** Bot → Mock: Bot の WebSocket（Gateway）の接続。 */
  wsOpen: 'ws-open',
  /** WebSocket のメッセージ。どちらの向きにも送る。 */
  wsMessage: 'ws-message',
  /** WebSocket の切断。どちらの向きにも送る。 */
  wsClose: 'ws-close',
  /** Mock → Bot: テストの指示。 */
  command: 'command',
  /** Bot → Mock: 指示の結果。 */
  commandResult: 'command-result',
} as const;

/** Mock から Bot への指示。 */
export const TunnelCommand = {
  /** テストケースの一覧。 */
  tests: 'tests',
  /** テストの実行。終わるまで結果を返さない。 */
  run: 'run',
  /** 最後に実行したテストのカバレッジの HTML。 */
  coverage: 'coverage',
} as const;

/** 認証の署名に付ける、送り手の印。同じ問いかけへの答えを、向きを変えて使い回せないようにする。 */
export const TUNNEL_SIGNER = { mock: 'dismock-mock', bot: 'dismock-bot' } as const;

/** 1 つのメッセージの上限。添付（1 メッセージに 10MB を 10 個）を base64 で送れる大きさにする。 */
export const TUNNEL_MAX_PAYLOAD = 256 * 1024 * 1024;

/** 認証に失敗したときの close code。Gateway のトークンの不一致と同じ値。 */
export const TUNNEL_AUTH_FAILED = 4004;

/** エージェントが起動エラーを出力するときの接頭辞。画面に表示するために Mock が読み取る。 */
export const STARTUP_ERROR_PREFIX = '起動エラー: ';

/** チャンネルの種類と、Discord API の値の対応。 */
export const ChannelType = {
  text: 0,
  dm: 1,
  voice: 2,
  group_dm: 3,
  category: 4,
  announcement: 5,
  announcement_thread: 10,
  public_thread: 11,
  private_thread: 12,
  stage: 13,
  directory: 14,
  forum: 15,
  media: 16,
} as const;

/** メッセージとモーダルのコンポーネントの `type`。9 以降は Components V2。 */
export const ComponentType = {
  actionRow: 1,
  button: 2,
  stringSelect: 3,
  textInput: 4,
  userSelect: 5,
  roleSelect: 6,
  mentionableSelect: 7,
  channelSelect: 8,
  section: 9,
  textDisplay: 10,
  thumbnail: 11,
  mediaGallery: 12,
  file: 13,
  separator: 14,
  container: 17,
  label: 18,
} as const;

/** Bot がインタラクションに時間内に応答しなかったときに、`/api/mock/interact` が返す HTTP のステータス。 */
export const INTERACTION_TIMEOUT_STATUS = 408;

/** Bot が Gateway に接続していないときに、`/api/mock/interact` が待たずに返す HTTP のステータス。 */
export const BOT_NOT_CONNECTED_STATUS = 503;

/** テストの操作の `beforeMs`（操作の前に、操作する部品を画面に見せておく時間）の上限。 */
export const MAX_BEFORE_MS = 60_000;

/** モーダルの入力欄の `style`。`paragraph` は複数行。 */
export const TextInputStyle = { short: 1, paragraph: 2 } as const;

const includes = (types: readonly number[]) => (type: number) => types.includes(type);

export const isThreadType = includes([ChannelType.announcement_thread, ChannelType.public_thread, ChannelType.private_thread]);
export const isVoiceType = includes([ChannelType.voice, ChannelType.stage]);
/** 投稿をスレッドとして持つチャンネル。チャンネルに直接メッセージを送信できない。 */
export const isForumType = includes([ChannelType.forum, ChannelType.media]);
/** スレッドを作成できるチャンネル。 */
export const hasThreads = includes([ChannelType.text, ChannelType.announcement, ChannelType.forum, ChannelType.media]);
/** メッセージを送信できないチャンネル。 */
export const isWithoutMessages = includes([ChannelType.category, ChannelType.directory, ChannelType.forum, ChannelType.media]);

/** 招待とウェブフックを作成できるチャンネル。 */
export const isInvitable = includes([
  ChannelType.text, ChannelType.voice, ChannelType.announcement, ChannelType.stage, ChannelType.forum, ChannelType.media,
]);

/** 招待のリンクの形式。コードを後ろに付ける。 */
export const INVITE_URL = 'https://discord.gg';

/** メッセージの `flags` のビット。Discord の公開ドキュメントの値。 */
export const MessageFlag = {
  crossposted: 1 << 0,
  isCrosspost: 1 << 1,
  suppressEmbeds: 1 << 2,
  hasThread: 1 << 5,
  ephemeral: 1 << 6,
  loading: 1 << 7,
  suppressNotifications: 1 << 12,
  isVoiceMessage: 1 << 13,
  isComponentsV2: 1 << 15,
} as const;

/**
 * メッセージの作成とウェブフックの実行で指定できるフラグ。
 * ほかのフラグ（エフェメラルなど）は、Discord と同じく無視する。エフェメラルにできるのはインタラクションの応答だけ。
 */
export const CREATABLE_MESSAGE_FLAGS =
  MessageFlag.suppressEmbeds | MessageFlag.suppressNotifications | MessageFlag.isVoiceMessage | MessageFlag.isComponentsV2;

/** 指定できるフラグだけを残す。 */
export const creatableMessageFlags = (flags: unknown) => (Number(flags) || 0) & CREATABLE_MESSAGE_FLAGS;

export const WebhookType = { incoming: 1, channelFollower: 2 } as const;

/** 監査ログの種類。Discord の公開ドキュメントの値。 */
export const AuditLogEvent = {
  guildUpdate: 1,
  channelCreate: 10,
  channelUpdate: 11,
  channelDelete: 12,
  channelOverwriteCreate: 13,
  channelOverwriteUpdate: 14,
  channelOverwriteDelete: 15,
  memberKick: 20,
  memberPrune: 21,
  memberBanAdd: 22,
  memberBanRemove: 23,
  memberUpdate: 24,
  memberRoleUpdate: 25,
  memberMove: 26,
  memberDisconnect: 27,
  roleCreate: 30,
  roleUpdate: 31,
  roleDelete: 32,
  inviteCreate: 40,
  inviteDelete: 42,
  webhookCreate: 50,
  webhookUpdate: 51,
  webhookDelete: 52,
  emojiCreate: 60,
  emojiUpdate: 61,
  emojiDelete: 62,
  messageDelete: 72,
  messageBulkDelete: 73,
  messagePin: 74,
  messageUnpin: 75,
  integrationDelete: 82,
  stickerCreate: 90,
  stickerUpdate: 91,
  stickerDelete: 92,
  guildScheduledEventCreate: 100,
  guildScheduledEventUpdate: 101,
  guildScheduledEventDelete: 102,
  threadCreate: 110,
  threadUpdate: 111,
  threadDelete: 112,
  applicationCommandPermissionUpdate: 121,
  soundboardSoundCreate: 130,
  soundboardSoundUpdate: 131,
  soundboardSoundDelete: 132,
  autoModerationRuleCreate: 140,
  autoModerationRuleUpdate: 141,
  autoModerationRuleDelete: 142,
  autoModerationBlockMessage: 143,
  autoModerationFlagToChannel: 144,
  autoModerationUserCommunicationDisabled: 145,
  voiceChannelStatusUpdate: 192,
  voiceChannelStatusDelete: 193,
} as const;

/** システムメッセージの抑制。`system_channel_flags` のビット。 */
export const SystemChannelFlag = {
  suppressJoinNotifications: 1 << 0,
  suppressPremiumSubscriptions: 1 << 1,
  suppressGuildReminderNotifications: 1 << 2,
  suppressJoinNotificationReplies: 1 << 3,
} as const;

/** ブーストのないサーバーの、1 つのメッセージの添付の上限。 */
export const MAX_ATTACHMENTS = 10;
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

/** ブーストのないサーバーの、絵文字とスタンプの上限。 */
export const GUILD_EMOJI_LIMIT = 50;
export const GUILD_STICKER_LIMIT = 5;

export const AutoModTrigger = { keyword: 1, spam: 3, keywordPreset: 4, mentionSpam: 5, memberProfile: 6 } as const;
export const AutoModAction = { blockMessage: 1, sendAlertMessage: 2, timeout: 3 } as const;

/** アプリケーションコマンドの種類のうち、ユーザーの右クリックから実行するもの。 */
export const USER_COMMAND_TYPE = 2;

/** アプリケーションコマンドの種類のうち、メッセージの右クリックから実行するもの。 */
export const MESSAGE_COMMAND_TYPE = 3;

/** アプリケーションコマンドの種類のうち、スラッシュコマンド。 */
export const CHAT_INPUT_COMMAND_TYPE = 1;

/** 画面へ配信する音声の形式。 */
export const VOICE_SAMPLE_RATE = 48000;
export const VOICE_CHANNELS = 2;
export const AUDIO_LENGTH_SIZE = 2;

/**
 * 既定のダミーユーザー。テストの `users` で指定できるよう ID を固定する。
 * `alice` は管理者、`bob` は権限のないユーザー。
 */
export const DEFAULT_USERS = [
  { id: '1000000000000000101', username: 'alice' },
  { id: '1000000000000000102', username: 'bob' },
] as const;

/** テストの引数（`test` の `args`）の選択肢。`label` を省略すると `value` を表示する。 */
export interface TestArgOption {
  /** テストに渡す値。 */
  value: string;
  /** 画面に表示する名前。 */
  label?: string;
}

/** テストの引数の、種類によらない項目。 */
export interface TestArgBase {
  /** 画面の入力欄の名前。省略すると引数の名前を表示する。 */
  label?: string;
  /** 画面の入力欄の下に表示する説明。 */
  description?: string;
}

/** 数値の引数。既定値がなければ、実行のたびに入力が必要。 */
export interface NumberTestArg extends TestArgBase {
  /** 引数の種類。 */
  type: 'number';
  /** 既定値。まとめて実行したときと CLI で使い、画面の入力欄に最初から入れる。 */
  default?: number;
  /** 最小値（含む）。 */
  min?: number;
  /** 最大値（含む）。 */
  max?: number;
  /** `true` にすると整数だけを受け付ける。 */
  integer?: boolean;
}

/** 文字列の引数。既定値を省略すると空の文字列。 */
export interface StringTestArg extends TestArgBase {
  /** 引数の種類。 */
  type: 'string';
  /** 既定値。まとめて実行したときと CLI で使い、画面の入力欄に最初から入れる。 */
  default?: string;
  /** 画面の入力欄が空のときに表示する文字。 */
  placeholder?: string;
}

/** 真偽値の引数。既定値を省略すると `false`。 */
export interface BooleanTestArg extends TestArgBase {
  /** 引数の種類。 */
  type: 'boolean';
  /** 既定値。まとめて実行したときと CLI で使い、画面の入力欄に最初から入れる。 */
  default?: boolean;
}

/** 選択肢から選ぶ引数。既定値を省略すると最初の選択肢。 */
export interface SelectTestArg extends TestArgBase {
  /** 引数の種類。 */
  type: 'select';
  /** 選択肢。文字列だけを並べると、値と表示が同じになる。 */
  options: readonly (string | TestArgOption)[];
  /** 既定値（選択肢の値）。まとめて実行したときと CLI で使い、画面の入力欄に最初から入れる。 */
  default?: string;
}

/** テストの引数の定義。 */
export type TestArgDefinition = NumberTestArg | StringTestArg | BooleanTestArg | SelectTestArg;

/** テストの引数の名前と定義。 */
export type TestArgDefinitions = Readonly<Record<string, TestArgDefinition>>;

/** テストの引数の値。 */
export type TestArgValue = number | string | boolean;

/** 実行するテストの ID と、そのテストの引数の入力。 */
export type TestRunArgs = Record<string, Record<string, unknown>>;

/** {@link resolveTestArgs} の結果。`errors` が空なら、`values` にすべての引数の値が入る。 */
export interface ResolvedTestArgs {
  values: Record<string, TestArgValue>;
  /** 引数の名前と、値が正しくない理由。 */
  errors: Record<string, string>;
}

/** `select` の引数の選択肢を、値と表示の組にそろえる。 */
export const testArgOptions = (definition: SelectTestArg): Required<TestArgOption>[] =>
  definition.options.map((option) =>
    typeof option === 'string' ? { value: option, label: option } : { value: option.value, label: option.label ?? option.value },
  );

/** 1 つの引数の値を、定義の種類の値にそろえて確かめる。 */
function resolveTestArg(definition: TestArgDefinition, raw: unknown): { value: TestArgValue } | { error: string } {
  switch (definition.type) {
    case 'number': {
      if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) return { error: '入力してください' };
      const value = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw.trim()) : Number.NaN;
      if (!Number.isFinite(value)) return { error: '数値を入力してください' };
      if (definition.integer && !Number.isInteger(value)) return { error: '整数を入力してください' };
      if (definition.min !== undefined && value < definition.min) return { error: `${definition.min} 以上にしてください` };
      if (definition.max !== undefined && value > definition.max) return { error: `${definition.max} 以下にしてください` };
      return { value };
    }
    case 'string':
      if (raw === undefined || raw === null) return { value: '' };
      return typeof raw === 'string' ? { value: raw } : { error: '文字列を入力してください' };
    case 'boolean':
      if (raw === undefined || raw === null) return { value: false };
      if (typeof raw === 'boolean') return { value: raw };
      if (raw === 'true' || raw === 'false') return { value: raw === 'true' };
      return { error: 'true か false を指定してください' };
    case 'select': {
      const options = testArgOptions(definition);
      const value = raw ?? options[0]?.value;
      if (typeof value === 'string' && options.some((option) => option.value === value)) return { value };
      return { error: `次のどれかを選んでください: ${options.map((option) => option.value).join(', ')}` };
    }
    default:
      return { error: '対応していない種類の引数です' };
  }
}

/**
 * テストの引数の入力（画面の値、CLI の `--arg` の文字列、JSON の値）を定義の種類の値にそろえ、正しいかを確かめる。
 * 入力にない引数は既定値を使う。数値と真偽値は文字列でも受け付ける。定義にない名前の入力はエラーにする。
 */
export function resolveTestArgs(definitions: TestArgDefinitions | undefined, input: Readonly<Record<string, unknown>> = {}): ResolvedTestArgs {
  const values: Record<string, TestArgValue> = {};
  const errors: Record<string, string> = {};
  for (const name of Object.keys(input)) {
    if (!definitions || !Object.hasOwn(definitions, name)) errors[name] = '定義されていない引数です';
  }
  for (const [name, definition] of Object.entries(definitions ?? {})) {
    const result = resolveTestArg(definition, Object.hasOwn(input, name) ? input[name] : definition.default);
    if ('error' in result) errors[name] = result.error;
    else values[name] = result.value;
  }
  return { values, errors };
}

/** 引数のエラーを 1 行の文にする。 */
export const formatTestArgErrors = (errors: Readonly<Record<string, string>>): string =>
  Object.entries(errors)
    .map(([name, error]) => `${name}: ${error}`)
    .join('、');
