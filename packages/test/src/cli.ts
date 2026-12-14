import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { DEFAULT_SERVE_PORT } from '#server-constants';
import { runAgent } from './agent.js';
import { findProjectDir, findSetup, findTests, spawnRunner } from './spawn.js';

const USAGE = `使い方:
  dismock test [ファイル名の一部...] [-t テスト名] [--arg 名前=値...] [--setup testClient.ts] [--coverage]
  dismock serve [--host 127.0.0.1] [--port ${DEFAULT_SERVE_PORT}] [--cert 証明書 --key 秘密鍵] [--setup testClient.ts] [--watch]
  dismock agent [--label 表示名...] <プロジェクトのディレクトリ...>`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    testNamePattern: { type: 'string', short: 't' },
    setup: { type: 'string' },
    coverage: { type: 'boolean' },
    label: { type: 'string', multiple: true },
    host: { type: 'string' },
    cert: { type: 'string' },
    key: { type: 'string' },
    port: { type: 'string' },
    watch: { type: 'boolean' },
    arg: { type: 'string', multiple: true },
  },
});

const [command, ...rest] = positionals;

/** `--arg 名前=値` を名前と値にする。値の型は、テストの定義に合わせてランナーがそろえる。 */
function parseArgFlags(flags: string[]): Record<string, string> {
  const args: Record<string, string> = {};
  for (const flag of flags) {
    const separator = flag.indexOf('=');
    if (separator <= 0) {
      console.error(`--arg は 名前=値 の形で指定してください: ${flag}`);
      process.exit(1);
    }
    args[flag.slice(0, separator)] = flag.slice(separator + 1);
  }
  return args;
}

if (command === 'agent' && rest.length > 0) {
  await runAgent(rest, values.label);
} else if (command === 'test') {
  const cwd = findProjectDir(process.cwd());
  const files = findTests(cwd, rest);
  if (files.length === 0) {
    console.error('テストファイルが見つかりません');
    process.exit(1);
  }
  const cliArgs = parseArgFlags(values.arg ?? []);
  const child = spawnRunner(
    cwd,
    { files, setup: values.setup ?? findSetup(cwd), filter: values.testNamePattern, coverage: values.coverage, cliArgs },
    'inherit',
  );
  child.on('exit', (code) => process.exit(code ?? 1));
} else if (command === 'serve') {
  const cwd = findProjectDir(process.cwd());
  // 省略した値は testClient の `serve` オプション、それもなければ既定値を使う。
  const port = values.port === undefined ? undefined : Number(values.port);
  if (port !== undefined && (!Number.isInteger(port) || port < 0)) {
    console.error(`ポートが正しくありません: ${values.port}`);
    process.exit(1);
  }
  const host = values.host;
  const child = spawnRunner(
    cwd,
    { mode: 'serve', files: findTests(cwd), setup: values.setup ?? findSetup(cwd), host, port, cert: values.cert && resolve(values.cert), key: values.key && resolve(values.key), watch: values.watch },
    'inherit',
  );
  // `dismock serve` を止めたときに、Bot のプロセスを残さない。
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => child.kill(signal));
  child.on('exit', (code) => process.exit(code ?? 1));
} else {
  console.log(USAGE);
  process.exit(command ? 1 : 0);
}
