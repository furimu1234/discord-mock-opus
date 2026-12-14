import { useCallback, useState, type FormEvent } from 'react';
import { api, LEGAL_NOTICE, type Json } from '../api';
import { canStartProjects, defaultProjectLabel, isActiveProject, isLaunched } from '../projects';
import { ConfirmDialog } from './ConfirmDialog';
import { DesktopSection } from './DesktopSection';
import { StartMenuSection } from './StartMenuSection';
import { UpdateSection } from './UpdateSection';
import { FolderDialog } from './FolderDialog';
import { Select } from './Select';

interface AdminPageProps {
  state: Json;
  tests: Json | null;
  onError: (message: string) => void;
  /** サーバーの画面へ移動する。 */
  onOpenGuild: (guildId: string) => void;
}

interface Confirmation {
  title: string;
  message: string;
  confirmLabel: string;
  path?: string;
  /** 確認した後に実行する処理。省略すると `path` を削除する。 */
  action?: () => Promise<unknown>;
}

function AddForm({ placeholder, onSubmit, children }: {
  placeholder: string;
  onSubmit: (name: string) => Promise<unknown>;
  children?: React.ReactNode;
}) {
  const [name, setName] = useState('');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) return;
    void onSubmit(name.trim()).then(() => setName(''));
  };
  return (
    <form className="add-form" onSubmit={submit}>
      <input value={name} placeholder={placeholder} aria-label={placeholder} onChange={(event) => setName(event.target.value)} />
      {children}
      <button className="button primary">追加</button>
    </form>
  );
}

function ProjectsSection({ state, tests, call, onConfirm }: {
  state: Json;
  tests: Json | null;
  call: (action: Promise<unknown>) => Promise<unknown>;
  onConfirm: (confirmation: Confirmation) => void;
}) {
  const [label, setLabel] = useState('');
  const [kind, setKind] = useState<'dir' | 'url'>('dir');
  const [location, setLocation] = useState('');
  const [browsing, setBrowsing] = useState(false);
  const closeBrowsing = useCallback(() => setBrowsing(false), []);
  const projects = state.projects as Json[];
  const launcher = (tests?.launcher ?? {}) as Json;
  const remote = (launcher.remote ?? {}) as Json;
  const connected = Boolean(tests?.agentConnected);
  const launched = isLaunched(tests);
  const folders = projects.filter((project) => project.dir);
  // 全起動はフォルダーのプロジェクトを起動し、フォルダーがなければ先頭の URL のプロジェクトに接続する。
  const startAllTarget = folders[0] ?? projects[0];
  const status = remote.label
    ? (remote.connected ? `${remote.label} に接続済み` : `${remote.label} に接続中…`)
    : !connected
      ? (launcher.running ? '起動中…' : '停止中')
      : (launcher.running ? '起動済み' : '`pnpm test` の testClient が接続中');
  const isUrl = kind === 'url';

  const add = (event: FormEvent) => {
    event.preventDefault();
    const value = location.trim();
    if (!value) return;
    const name = label.trim() || defaultProjectLabel(value, isUrl);
    onConfirm({
      title: 'Bot プロジェクトの追加',
      message: isUrl
        ? `接続すると、この URL の Bot に Mock から接続し、Bot の通信を中継します。自分で起動した \`dismock serve\` の URL だけを追加してください（${value}）`
        : `起動するとこのフォルダーのコードを PC 上で実行します。信頼できるフォルダーだけを追加してください（${value}）`,
      confirmLabel: '追加',
      action: () => api.post('/projects', isUrl ? { label: name, url: value } : { label: name, dir: value }).then(() => {
        setLabel('');
        setLocation('');
      }),
    });
  };

  return (
    <section className="admin-section">
      <div className="admin-section-header">
        <h2>Bot プロジェクト</h2>
        <small>{status}</small>
        <button className="button primary" disabled={!startAllTarget || !canStartProjects(tests, startAllTarget)}
          onClick={() => void call(api.post('/projects/start'))}>全起動</button>
        <button className="button secondary" disabled={!launched || Boolean(tests?.runningProject)}
          onClick={() => void call(api.post('/projects/stop'))}>全停止</button>
      </div>
      {launcher.enabled === false && <div className="notice">フォルダーのプロジェクトは 127.0.0.1 で起動した Mock でのみ使えます。</div>}
      {launcher.error && <div className="notice">{launcher.error}</div>}
      {remote.error && <div className="notice">{remote.error}</div>}
      <form className="add-form" onSubmit={add}>
        <input className="project-label" value={label} placeholder="ラベル（省略可）" aria-label="ラベル" onChange={(event) => setLabel(event.target.value)} />
        <select className="select project-kind" value={kind} aria-label="プロジェクトの種類" onChange={(event) => {
          setKind(event.target.value as 'dir' | 'url');
          setLocation('');
        }}>
          <option value="dir">フォルダー</option>
          <option value="url">URL</option>
        </select>
        <input value={location} placeholder={isUrl ? 'dismock serve の URL（http://127.0.0.1:6471）' : 'フォルダーの絶対パス'}
          aria-label={isUrl ? 'dismock serve の URL' : 'フォルダーの絶対パス'} onChange={(event) => setLocation(event.target.value)} />
        {!isUrl && <button type="button" className="button secondary" disabled={launcher.enabled === false} onClick={() => setBrowsing(true)}>参照</button>}
        <button className="button primary" disabled={!isUrl && launcher.enabled === false}>追加</button>
      </form>
      <ul className="admin-list">
        {projects.map((project) => {
          const active = isActiveProject(tests, project);
          const remoteRow = Boolean(project.url) && remote.label === project.label;
          const stoppable = project.url ? remoteRow : Boolean(launcher.running) && active;
          return (
            <li key={project.id}>
              <button className="project-delete" aria-label={`${project.label} を削除`} title="削除"
                disabled={project.url ? remoteRow : Boolean(launcher.running)}
                onClick={() => onConfirm({
                  title: 'Bot プロジェクトの削除',
                  message: project.url
                    ? `「${project.label}」を一覧から削除しますか？Bot は停止しません。`
                    : `「${project.label}」を一覧から削除しますか？フォルダーは削除しません。`,
                  confirmLabel: '削除',
                  path: `/projects/${project.id}`,
                })}>×</button>
              <span>{project.label}</span>
              {active && <small>接続中</small>}
              {remoteRow && !remote.connected && <small>接続し直しています</small>}
              <code className="project-dir">{project.dir ?? project.url}</code>
              <button className="card-button" aria-label={`${project.label} を${project.url ? '接続' : '起動'}`}
                disabled={!canStartProjects(tests, project) || active}
                onClick={() => void call(api.post('/projects/start', { id: project.id }))}>{project.url ? '接続' : '起動'}</button>
              <button className="card-button secondary" aria-label={`${project.label} を${project.url ? '切断' : '停止'}`}
                disabled={!stoppable || Boolean(tests?.runningProject)}
                onClick={() => void call(api.post('/projects/stop', { id: project.id }))}>{project.url ? '切断' : '停止'}</button>
            </li>
          );
        })}
      </ul>
      {browsing && (
        <FolderDialog initialPath={location.trim()} onClose={closeBrowsing} onSelect={(path) => {
          setLocation(path);
          setBrowsing(false);
        }} />
      )}
    </section>
  );
}

export function AdminPage({ state, tests, onError, onOpenGuild }: AdminPageProps) {
  const guilds = Object.values<Json>(state.guilds);
  const [guildId, setGuildId] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const closeConfirmation = useCallback(() => setConfirmation(null), []);
  const guild = guilds.find((g) => g.id === guildId) ?? guilds[0];
  const users = Object.values<Json>(state.users).filter((u) => u.id !== state.botUserId);

  const call = (action: Promise<unknown>) => action.catch((error: Error) => onError(error.message));

  /** 確認してから、ダミーデータを削除する。 */
  const confirmDelete = (kind: string, name: string, path: string) =>
    setConfirmation({ title: `${kind}の削除`, message: `「${name}」を削除しますか？元に戻せません。`, confirmLabel: '削除', path });

  const rename = (user: Json) => {
    const username = window.prompt('ユーザー名', user.username);
    if (username) void call(api.patch(`/users/${user.id}`, { username }));
  };

  return (
    <main className="page admin-page">
      <header className="page-header">
        <h1>管理</h1>
        <div className="page-actions">
          <button className="button danger" disabled={Boolean(tests?.runningProject)} onClick={() => setConfirmation({
            title: 'すべてリセット',
            message: 'すべてのダミーデータを削除しますか？元に戻せません。',
            confirmLabel: 'リセット',
          })}>すべてリセット</button>
        </div>
      </header>

      <ProjectsSection state={state} tests={tests} call={call} onConfirm={setConfirmation} />
      <DesktopSection onError={onError} />
      <StartMenuSection onError={onError} />
      <UpdateSection onError={onError} />

      <section className="admin-section">
        <h2>サーバー</h2>
        <AddForm placeholder="サーバー名" onSubmit={(name) => call(api.post('/seed', { guilds: [{ name }] }))} />
        <ul className="admin-list">
          {guilds.map((g) => (
            <li key={g.id}>
              <span>{g.name}</span><code>{g.id}</code>
              <button className="card-button" onClick={() => onOpenGuild(g.id)}>サーバーへ移動</button>
              <button className="link-danger" onClick={() => confirmDelete('サーバー', g.name, `/guilds/${g.id}`)}>削除</button>
            </li>
          ))}
        </ul>
      </section>

      <section className="admin-section">
        <h2>ユーザー</h2>
        <AddForm placeholder="ユーザー名" onSubmit={(username) => call(api.post('/seed', { users: [{ username, guild: guild?.id }] }))}>
          <Select label="追加先のサーバー" value={guild?.id ?? ''} onChange={setGuildId} options={guilds.map((g) => ({ value: g.id, label: g.name }))} />
        </AddForm>
        <table className="admin-table">
          <thead><tr><th>名前</th><th>ID</th><th>Bot</th><th /></tr></thead>
          <tbody>
            {users.map((user) => (
              <tr key={user.id}>
                <td><button className="link" onClick={() => rename(user)}>{user.username}</button></td>
                <td><code>{user.id}</code></td>
                <td><input type="checkbox" aria-label={`${user.username} は Bot`} checked={user.bot}
                  onChange={(event) => void call(api.patch(`/users/${user.id}`, { bot: event.target.checked }))} /></td>
                <td><button className="link-danger" onClick={() => confirmDelete('ユーザー', user.username, `/users/${user.id}`)}>削除</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {confirmation && (
        <ConfirmDialog {...confirmation} onClose={closeConfirmation} onConfirm={() => {
          const { action, path } = confirmation;
          void call(action ? action() : path ? api.delete(path) : api.post('/reset'));
        }} />
      )}
      <p className="legal-notice">{LEGAL_NOTICE}</p>
    </main>
  );
}
