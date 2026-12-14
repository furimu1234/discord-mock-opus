# コマンド

## リポジトリのコマンド

| コマンド | 動作 |
|---|---|
| `pnpm web` | Mock を起動する |
| `pnpm test` | 起動中の Mock に testClient を接続し、画面からの実行を待つ |
| `pnpm app` | ビルドして Mock を起動する。Bot は管理画面のボタンで起動する。Ctrl+C で終了する |
| `pnpm test:run` | 起動中の Mock に対して全テストを実行して終了する。CI などに使う |
| `pnpm desktop` | 配布版と同じ 2 つのウインドウで Mock を起動する |
| `pnpm dist [ターゲット...]` | 配布用の Mock を `release/` に作る。[配布用のビルド](#配布用のビルド)を参照 |

`pnpm web` と `pnpm app` は、起動のたびに、画面で作ったサーバー、チャンネル、ロール、ユーザーなどと初期データを残し、それ以外（テストで作ったもの、メッセージ、添付など）を消去します。

`pnpm test:run` は testClient と Bot が重ならないよう、`pnpm web` だけを起動した状態で実行してください。

## dismock-server

Mock を起動します。

| オプション | 既定値 | 内容 |
|---|---|---|
| `--host` | `127.0.0.1` | バインド先 |
| `--port` | `6470` | ポート |
| `--data` | `data/discord-mock-state.json` | 状態を保存する JSON |
| `--token` | `DISMOCK_TOKEN` の値 | Mock のトークン |
| `--media` | 起動したファイルと同じディレクトリの `media` | 添付ファイルの保存先 |
| `--coverage` | 起動したファイルと同じディレクトリの `coverage` | 画面から保存したカバレッジの HTML の保存先 |
| `--web` | リポジトリの `apps/web/dist` | 画面のビルド結果。配布版が指定する |
| `--open` | なし | 起動後に画面をブラウザで開く |

`--host` を変更する前に、[セキュリティ](./security.md)を読んでください。

起動するとトークンを発行して JSON に保存します。JSON に値があるときは、そのトークンを使い回します。

トークンは自分で決めることもできます。指定した値は JSON に保存され、次回からは指定しなくても使われます。

```sh
pnpm web --token my-mock-token-0001
pnpm app --token my-mock-token-0001
DISMOCK_TOKEN=my-mock-token-0001 pnpm web
```

値は英数字、`-`、`_`、`.` で 16 文字以上にしてください。本物の Bot のトークンと同じ形式の値は起動エラーになります。

## dismock

```text
dismock test [ファイル名の一部...] [-t テスト名] [--setup testClient.ts] [--coverage]
dismock serve [--host 127.0.0.1] [--port 6471] [--cert 証明書 --key 秘密鍵] [--setup testClient.ts] [--watch]
dismock agent <プロジェクトのディレクトリ...>
```

### dismock test

カレントディレクトリのテストを実行して終了します。

| 引数 | 内容 |
|---|---|
| ファイル名の一部 | 名前に含むテストファイルだけを実行する |
| `-t`, `--testNamePattern` | 名前が正規表現に一致するテストだけを実行する |
| `--arg 名前=値` | テストの引数（`args`）を上書きする。何度でも指定でき、その名前の引数を定義したすべてのテストに使う。省略した引数は既定値 |
| `--setup` | `testClient.ts` のパス |
| `--coverage` | 実行の後に、カバレッジの表をターミナルに出力し、HTML を `coverage/` に書き出す |

テストが失敗すると 0 以外の終了コードを返します。起動エラーは別の終了コードで区別します。

### dismock serve

Bot をサーバーとして待ち受けさせ、Mock から接続します。管理画面の「Bot プロジェクト」で種類を「URL」にして、表示された URL を追加し、「接続」を押すと、画面からテストを実行できます。Mock は Bot のプロセスを起動しないので、開発中の Bot を自分のターミナルや別のマシン（開発サーバー）で動かしたまま、画面からテストできます。

| オプション | 既定値 | 内容 |
|---|---|---|
| `--host` | `127.0.0.1` | 待ち受けるアドレス。別のマシンの Mock から接続するときは `0.0.0.0` など |
| `--port` | `6471` | 待ち受けるポート |
| `--cert`, `--key` | なし | TLS の証明書と秘密鍵のファイル。指定すると `https://` の URL になる |
| `--setup` | 自動で探す | `testClient.ts` のパス |
| `--watch` | なし | Bot やテストのファイルが変わると、Bot を起動し直す（Node の `--watch`）。DB は空になる |

```sh
DISMOCK_TOKEN=<Mock のトークン> npx dismock serve --watch
```

`--host`、`--port`、`--cert`、`--key` は、testClient の `serve` オプションでも指定できます。両方を指定すると引数を優先します。`--watch` は Bot を読み込む前に決まるので、引数でだけ指定できます。

```ts
export const testClient = disMock.testClient(client, { serve: { port: 7000 } });
```

`--host` に `0.0.0.0` か `::` を指定すると、すべてのアドレスで待ち受け、このマシンの外部向けの IP の URL をすべて表示します。`0.0.0.0` は IPv4、`::` は IPv4 と IPv6（リンクローカルの `fe80::` を除く）です。LAN、Tailscale、Docker など、ネットワークが複数あるときは、Mock の PC から届く URL を 1 つ選んで登録します。外部向けの IP がないときは `127.0.0.1` を表示します。`127.0.0.1` や IP、ホスト名を指定したときは、その値だけを表示します。

```
dismock serve:
  eth0:       http://192.168.0.10:6471
  tailscale0: http://100.64.0.5:6471
```

#### 接続のしくみ

```
Mock（PC） ──WebSocket（Mock から接続）──▶ dismock serve（Bot のプロセス）
                                              └ Bot の REST、Gateway、テストの報告もこの接続で Mock へ
```

- Mock から Bot へ接続するので、Mock の PC のポートを開ける必要はありません。Bot が別のマシンにあるときは、そのマシンの待ち受けのポートに Mock の PC から届くようにします。
- Bot は Mock に直接接続しません。`DISMOCK_URL` は要らず、`DISMOCK_TOKEN`（Mock のトークン）だけを指定します。トークンは `dismock test` と同じ順に探します（[接続先](./test-client.md#接続先)）。
- 認証は、Mock と Bot が互いに Mock のトークンで署名して確かめます。トークンそのものは送りません。トークンが一致しないと接続しません。
- Bot は Mock が接続してから起動します。Mock との接続が切れると、Mock が接続し直すのを待ちます。Mock は 2 秒ごとに接続し直し、`--watch` で Bot が起動し直したときも、つながるとテストの一覧を取得し直します。
- インターネットを通るときは、`--cert` と `--key` で TLS にするか、ファイアウォールで Mock の PC だけを許可してください。TLS にしないと、テストのメッセージなどの内容は暗号化されません。
- テストファイルは実行と一覧の取得のたびに探し直すので、後から追加したファイルも一覧に出ます。
- ボイスの音声（UDP）は中継しないので、`dismock serve` の Bot の音声は流れません。

### dismock agent

指定したプロジェクトのテストケースを Mock に登録し、画面の指示を受けて実行します。Mock の再起動を検知すると再接続し、Bot を起動し直します。

## カバレッジ

テストで実行した Bot のコードの割合（行、文、関数、分岐）を、ターミナルの表と HTML で確認できます。テストのコード、`testClient.ts`、依存パッケージは含めません。TypeScript は元のファイルの行で数えます。

- **CLI:** `dismock test --coverage`、またはリポジトリのルートで `pnpm test:run --coverage` を実行します。
- **画面:** 「全て実行」の後に、カバレッジを保存するかを尋ねるモーダルが開きます。保存すると、Mock を起動したファイル（配布版は exe）と同じ場所の `coverage/<プロジェクト名>/` に HTML を書き出し、`pnpm test` や `pnpm app` のターミナルに表を出力します。`index.html` をブラウザで開くと、ファイルごとに実行した行を確認できます。配布版では、モーダルの「HTML を開く」で既定のブラウザで開きます。保存するたびに、そのプロジェクトの前回の HTML を置き換えます。Bot が WSL の中で動いていても、HTML は Mock の側に書き出します。

画面から実行したときのカバレッジは、Bot の起動と、そのとき実行したテストで動いたコードです。テストの合間に画面から操作した分は含めません。テストで一度も読み込まれなかったファイルは表に出ません。

## 配布用のビルド

`pnpm dist` で、リポジトリなしで動く Mock を `release/` に作ります。ターゲットを省略するとすべて作ります。

| ターゲット | 作るもの | 起動 |
|---|---|---|
| `linux-x64`, `linux-arm64` | `dismock-<版>-<ターゲット>.tar.gz` | 展開した `dismock/dismock` を実行する |
| `windows-x64`, `windows-arm64` | `dismock-<版>-<ターゲット>-setup.exe`（インストーラー）と `dismock-<版>-<ターゲット>.zip` | インストーラーを実行し、スタートメニューの `dismock` から起動する。zip は展開した `dismock.exe` をダブルクリックする |
| `mac-x64`, `mac-arm64` | `dismock-<版>-<ターゲット>.zip` | `dismock.app` を開く |

```sh
pnpm dist                       # すべて
pnpm dist linux-x64 windows-x64 # 指定したものだけ
```

### ウインドウ

配布版はブラウザを使わず、画面とターミナルの 2 つのウインドウを開きます（Electron）。

- ターミナルのウインドウには、Mock と、管理画面から起動した Bot の出力を表示します。
- どちらかのウインドウを手前に出すと、もう一方も手前に出ます。2 つが重なっているときは、クリックしたほうが上になります。
- ウインドウの大きさは、上下左右の辺と四隅をドラッグして変えられます。
- どちらかのウインドウを閉じると終了します。Mock は Bot に `RECONNECT` を送ってから止まります。
- 管理画面の「ウインドウ」で、ウインドウを表示するディスプレイを選べます。終了したときのディスプレイと位置を保存し、次の起動で使います。「位置をリセット」で、メインのディスプレイの既定の位置に戻します。この項目はブラウザで開いた画面には表示しません。
- 管理画面の「アップデート」で、新しい版を確認できます。GitHub に問い合わせるのは「アップデートを確認」を押したときだけです。
  - Windows では「アップデートして再起動」を押すと、配布物をダウンロードして GitHub が示す SHA-256 と照合し、dismock を終了して新しい版に入れ替え、起動し直します。インストールした版は新しい版のインストーラーを画面なしで実行し、zip の版は exe のフォルダーを上書きします。どちらも状態と添付は残ります。zip の版は、exe のフォルダーに書き込めないとき（Program Files など）は使えません。
  - Mac と Linux では「Release のページを開く」から入手してください。

### OS ごとの違い

- **Linux:** 展開したディレクトリに、起動スクリプト、Electron、Node を入れます。状態は `data/`、添付は `media/`、画面から保存したカバレッジは `coverage/` に保存します。
  - 同梱の Electron が動かない環境（NixOS など）では、PATH の `electron` を使い、なければ `nix-shell -p electron` で用意します。日本語のフォントがないときは、nixpkgs の Noto Sans CJK を加えます。
  - ウインドウの位置を指定できるよう、Wayland でも X11（XWayland）で開きます。
  - ユーザー名前空間が使えない環境（Ubuntu 24.04 など）では、Chromium のサンドボックスを使わずに起動します。
  - 画面のない環境では `./dismock --no-window` で起動し、表示された URL をブラウザで開きます。同梱の Node を使い、動かないときは PATH の Node か `nix-shell -p nodejs_<版>` を使います。
- **Windows:** インストーラー（`setup.exe`）と zip があります。どちらも署名がないので、初回は SmartScreen の確認が出ます（「詳細情報」→「実行」）。
  - **インストーラー:** 管理者の権限は要りません。`%LOCALAPPDATA%\Programs\dismock` にインストールし、スタートメニューに登録します。スタートの検索で「dismock」と入力して起動できます。状態、添付、画面から保存したカバレッジは `%APPDATA%\dismock\` の `data\`、`media\`、`coverage\` に保存します。アンインストールは「設定」→「アプリ」→「インストールされているアプリ」から行い、データを消すかはそのときに選べます。
  - **zip から移るとき:** 前のフォルダーの `data\` を `%APPDATA%\dismock\data\` にコピーすると、画面で作ったサーバーやユーザー、トークンを引き継げます。
  - **zip:** インストールせずに使えます。状態、添付、画面から保存したカバレッジは exe と同じフォルダーの `data\`、`media\`、`coverage\` に保存します。管理画面の「スタートメニュー」で「スタートメニューに追加」を押すと、スタートの検索で「dismock」と入力して起動できます。ショートカットは今のユーザーのスタートメニューに置き、管理者の権限は要りません。フォルダーを移したときは、次の起動でショートカットを今の exe に向け直します。
- **Mac:** 状態、添付、画面から保存したカバレッジは `~/Library/Application Support/dismock/` に保存します。アドホック署名だけで公証を受けていないので、初回は「システム設定」→「プライバシーとセキュリティ」で許可するか、`xattr -dr com.apple.quarantine dismock.app` を実行します。

### ビルド

- Electron は `apps/desktop` の `electron` と同じ版を使い、`@electron/packager` がダウンロードします。
- Linux の `--no-window` で使う Node は、ビルドに使った Node と同じ版です。nodejs.org からダウンロードして `SHASUMS256.txt` のハッシュと照合し、`.local/node-dist/` に保存します。
- Mac の署名には `rcodesign`、Windows のインストーラーには NSIS の `makensis` を使うので、`nix-shell` の中で実行してください。

### Bot の実行

配布版の Mock は、管理画面から Bot を起動するときに、インストールされた Node.js を使います。

Windows の Mock では、WSL のフォルダー（`\\wsl.localhost\Ubuntu\home\...` など）の Bot も起動できます。Windows からは pnpm の `node_modules` のシンボリックリンクをたどれず、依存も Linux 向けなので、Mock は `wsl.exe` で WSL の中で Bot を起動します。

- Node.js は WSL の `PATH` にあるものを使います。なければ、フォルダーから親へ順に探した `shell.nix` を `nix-shell` で読み込んで使います。
- Bot は WSL の中から Windows の Mock（`127.0.0.1`）に接続します。WSL のネットワークを mirrored にしてください（`%UserProfile%\.wslconfig` の `[wsl2]` に `networkingMode=mirrored`）。
- 一緒に起動できるのは、同じディストリビューションのフォルダーだけです。

Bot のプロジェクトからは、配布版の状態の JSON を探せません。`pnpm test` などを別に実行するときは、`DISMOCK_URL` と `DISMOCK_TOKEN` を指定してください。
