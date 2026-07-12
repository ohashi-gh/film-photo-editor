# film-photo-editor

フィルムをスキャンした写真データに、撮影日時・カメラ機種・フィルム種類・位置情報をEXIFとして書き込むためのNext.jsアプリ。

## ローカル環境なしでのデプロイ手順

1. GitHubで新しいリポジトリを作成する(例: `film-photo-editor`)
2. このフォルダの中身をそのリポジトリにpushする
3. https://vercel.com にログインし、「Add New Project」からこのリポジトリを選択
4. 設定はデフォルトのまま「Deploy」
5. 数十秒〜数分でビルドが完了し、`https://film-photo-editor-xxxx.vercel.app` のようなURLが発行される
6. そのURLをXcodeプロジェクトの `ContentView.swift` 内 `webURL` に設定する

Vercel側のサーバーが `npm install` と `npm run build` を自動で実行するため、
手元のMacにNode.jsをインストールしなくてもデプロイ・動作確認が可能。
