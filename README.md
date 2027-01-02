<p align="center">
  <img src="docs/images/hero.webp" alt="YTM Immersion — YouTube Music を Apple Music のような歌詞プレイヤーに" width="100%">
</p>

<h1 align="center">YTM Immersion</h1>

<p align="center">
  YouTube Music を、Apple Music のような没入プレイヤーに。<br>
  <sub>Chrome / Edge 拡張機能 ・ v3.1.0 ・ MIT License</sub>
</p>

<p align="center">
  <a href="#インストール"><b>はじめる</b></a>
  &nbsp;·&nbsp;
  <a href="https://github.com/Hayato040404/YouTube_Music-Moden-UI/issues"><b>不具合を報告</b></a>
</p>

<br>

## 特徴

<table>
  <tr>
    <td width="50%"><img src="docs/images/lyrics.webp" alt="歌詞の単語同期表示"></td>
    <td width="50%"><img src="docs/images/lan-sync.webp" alt="LAN 同期でスマホに表示した画面"></td>
  </tr>
  <tr>
    <td>
      <b>声に寄り添う歌詞</b><br>
      <sub>単語単位で流れる同期表示。翻訳、デュエット、LRC の読み込みにも対応します。</sub>
    </td>
    <td>
      <b>手元の端末でも、同じ画面で。</b><br>
      <sub>同じ Wi-Fi のスマホや別 PC から、歌詞の表示と再生操作ができます。</sub>
    </td>
  </tr>
</table>

- **フルスクリーンプレイヤー** — ジャケットの色が溶け合う流体背景、Up Next、PiP、歌詞カード。
- **正確な歌詞取得** — 再生中の曲を videoId で特定。YouTube Music・LRCHub・SimpMusic・LyricsPlus・LRCLIB に対応。
- **自分らしい表示** — 歌詞の遅延調整、文字サイズ、低負荷モード、動きを減らす設定。
- **そのほか** — 曲ごとの歌詞オフセット、歌詞カードの書き出し、Discord の Now Playing 表示。

<br>

## インストール

1. リポジトリを取得します。

   ```bash
   git clone https://github.com/Hayato040404/YouTube_Music-Moden-UI
   ```

   または、GitHub の **Code → Download ZIP** からダウンロードして解凍します。

2. ブラウザで `chrome://extensions` を開き、右上の **デベロッパーモード** をオンにします。
3. **パッケージ化されていない拡張機能を読み込む** から、フォルダ全体を選択します。
4. YouTube Music で曲を再生し、右下の **IMMERSION** をクリックします。`Alt+Shift+I`（Mac は `Option+Shift+I`）でも切り替えられます。

ビルドは不要です。ソースをそのまま読み込みます。

<br>

## LAN 同期

同じ Wi-Fi のスマホや別 PC を、リモコン兼プレイヤーにできます。既定ではオフです。

```bash
node scripts/lan-server.mjs
```

1. 拡張機能の設定で **連携 → LAN 同期** をオンにします。
2. 設定に表示される `http://<PCのIP>:17890/` を端末のブラウザで開きます。

信頼できるネットワークでのみ使用してください。詳細は [開発者説明書.md](開発者説明書.md) を参照してください。

<br>

## 開発

```bash
# 構文チェック
for f in src/js/*.js src/js/module/*.js src/js/vendor/*.js; do node --check "$f"; done

# テスト
node --test tests/*.test.mjs
```

デバッグログを有効にするには、YouTube Music のコンソールで次を実行してページを再読み込みします。この値は `chrome.storage.local` にも写されるので、background のログも同じ操作で出ます。

```js
localStorage.setItem('ytm_debug', '1')
```

詳しい構成や注意点は [開発者説明書.md](開発者説明書.md) にまとめています。

<br>

## プライバシーとライセンス

- 個人情報やパスワードを収集しません。通信先と扱いは [Privacy.md](Privacy.md) に記載しています。
- 本拡張機能は非公式の個人制作物であり、Google LLC とは関係ありません。
- **MIT License** のもとで公開しています。
- 歌詞の折り返し判定に [BudouX](https://github.com/google/budoux)（Apache License 2.0）の日本語モデルを同梱しています。
