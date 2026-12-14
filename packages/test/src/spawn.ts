import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, globSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';

const SETUP_CANDIDATES = ['testClient', '__tests__/testClient', 'tests/testClient', 'test/testClient'];
const EXTENSIONS = ['ts', 'mts', 'js', 'mjs'];
const IGNORED = ['node_modules', 'dist', '.local', '.git'];

export function findSetup(cwd: string): string | undefined {
  for (const base of SETUP_CANDIDATES) {
    for (const extension of EXTENSIONS) {
      if (existsSync(join(cwd, `${base}.${extension}`))) return `${base}.${extension}`;
    }
  }
  return undefined;
}

export function findTests(cwd: string, patterns: string[] = []): string[] {
  const files = globSync('**/*.test.{ts,mts,js,mjs}', {
    cwd,
    exclude: (name) => IGNORED.includes(String(name)),
  }).sort();
  if (patterns.length === 0) return files;
  return files.filter((file) => patterns.some((pattern) => file.includes(pattern)));
}

/** テストのあるパッケージのディレクトリを返す。モノレポでは testClient のあるパッケージがプロジェクトになる。 */
export function findProjectDir(cwd: string): string {
  if (findSetup(cwd)) return cwd;
  for (const file of findTests(cwd)) {
    const parts = dirname(file).split(sep);
    for (let depth = 1; depth <= parts.length; depth += 1) {
      const dir = join(cwd, ...parts.slice(0, depth));
      if (findSetup(dir)) return dir;
    }
  }
  return cwd;
}

export interface RunnerConfig {
  mode?: 'run' | 'list' | 'bot' | 'serve';
  files: string[];
  setup?: string;
  filter?: string;
  ids?: string[];
  project?: string;
  coverage?: boolean;
  host?: string;
  port?: number;
  cert?: string;
  key?: string;
  /** Bot やテストのファイルが変わると、Node の `--watch` でプロセスを起動し直す。 */
  watch?: boolean;
  /** `dismock test --arg 名前=値` の値。 */
  cliArgs?: Record<string, string>;
}

/** Bot のコードを差し替えるフックを読み込んだ Node でランナーを起動する。 */
export function spawnRunner(cwd: string, config: RunnerConfig, stdout: 'inherit' | 'pipe'): ChildProcess {
  return spawn(
    process.execPath,
    [
      '--disable-warning=ExperimentalWarning',
      ...(config.watch ? ['--watch', '--watch-preserve-output'] : []),
      '--import',
      import.meta.resolve('tsx'),
      '--import',
      import.meta.resolve('@dismock/client/register'),
      new URL('./run.js', import.meta.url).pathname,
    ],
    {
      cwd,
      stdio: config.mode === 'bot' ? ['ignore', stdout, 'inherit', 'ipc'] : ['ignore', stdout, 'inherit'],
      env: { ...process.env, DISMOCK_TEST_CONFIG: JSON.stringify(config) },
    },
  );
}
