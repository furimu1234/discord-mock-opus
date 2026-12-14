import type { Json } from './api';

/**
 * 画面から Bot プロジェクトを起動できるか。`project` を省略すると全起動。
 * 画面から起動した testClient は起動し直せる。起動の途中、テストの実行中、別の testClient（`pnpm test`）が接続している間は起動できない。
 * URL のプロジェクトは Mock が Bot のプロセスを起動しないので、127.0.0.1 以外で起動した Mock でも接続できる。
 */
export function canStartProjects(tests: Json | null, project?: Json): boolean {
  const launcher = (tests?.launcher ?? {}) as Json;
  const remote = (launcher.remote ?? {}) as Json;
  if (tests?.runningProject) return false;
  if (!project?.url && !launcher.enabled) return false;
  const external = Boolean(tests?.agentConnected) && !launcher.running && !remote.label;
  const launching = Boolean(launcher.running) && !tests?.agentConnected;
  return !external && !launching;
}

/** 画面から起動した testClient か、URL で接続した Bot がある。 */
export function isLaunched(tests: Json | null): boolean {
  const launcher = (tests?.launcher ?? {}) as Json;
  return Boolean(launcher.running) || Boolean((launcher.remote as Json | undefined)?.label);
}

/** プロジェクトの Bot が接続中か。 */
export function isActiveProject(tests: Json | null, project: Json): boolean {
  return tests?.activeBot === project.label;
}

/**
 * ラベルを空のまま追加したときのラベル。URL はホストとポート、フォルダーは最後のフォルダーの名前。
 * 求められなければ入力した値をそのまま使う。
 */
export function defaultProjectLabel(location: string, isUrl: boolean): string {
  if (isUrl) {
    try {
      return new URL(location).host || location;
    } catch {
      return location;
    }
  }
  return location.split(/[\\/]+/).filter(Boolean).pop() ?? location;
}
