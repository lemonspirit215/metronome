# データ構造定義

## 概要

本アプリは以下のデータを管理する。

- 曲データ
- イベントデータ
- アプリ設定

保存形式は JSON とする。

---

# 曲データ

## Song

1曲を表すデータ

```json
{
  "id": "song-001",
  "title": "Fly Me To The Moon",
  "countIn": 4,
  "endMeasure": 64,
  "events": []
}
```

|項目|型|説明|
|---|---|---|
|id|string|曲ID|
|title|string|曲名|
|countIn|number|カウントイン拍数|
|endMeasure|number|終了小節|
|events|array|イベント一覧|

---

# イベントデータ

## Event

指定小節から有効となる設定

```json
{
  "measure": 17,
  "section": "Solo",
  "bpm": 140,
  "timeSignature": "4/4"
}
```

|項目|型|必須|説明|
|---|---|---|---|
|measure|number|〇|開始小節|
|section|string||セクション名|
|bpm|number||BPM|
|timeSignature|string||拍子|

---

## イベント例

```json
[
  {
    "measure": 1,
    "section": "Intro",
    "bpm": 120,
    "timeSignature": "4/4"
  },
  {
    "measure": 17,
    "section": "A",
    "bpm": 120,
    "timeSignature": "4/4"
  },
  {
    "measure": 33,
    "section": "Solo",
    "bpm": 140,
    "timeSignature": "4/4"
  },
  {
    "measure": 49,
    "section": "Shout",
    "bpm": 160,
    "timeSignature": "4/4"
  }
]
```

---

# メトロノーム設定

## MetronomeSettings

通常メトロノームモード用設定

```json
{
  "bpm": 120,
  "timeSignature": "4/4",
  "sound": "woodblock",
  "countIn": 4
}
```

|項目|型|説明|
|---|---|---|
|bpm|number|テンポ|
|timeSignature|string|拍子|
|sound|string|音色|
|countIn|number|カウントイン|

---

# 音色

使用可能な音色ID

```json
[
  "click",
  "woodblock",
  "cowbell"
]
```

|値|説明|
|---|---|
|click|標準クリック音|
|woodblock|ウッドブロック|
|cowbell|カウベル|

---

# 演奏状態

## PlayerState

演奏中の状態管理

```json
{
  "songId": "song-001",
  "currentMeasure": 17,
  "currentBeat": 2,
  "currentBpm": 140,
  "currentTimeSignature": "4/4",
  "isPlaying": true
}
```

|項目|型|説明|
|---|---|---|
|songId|string|曲ID|
|currentMeasure|number|現在小節|
|currentBeat|number|現在拍|
|currentBpm|number|現在BPM|
|currentTimeSignature|string|現在拍子|
|isPlaying|boolean|再生中フラグ|

---

# 再開設定

## ResumePosition

停止後の再開位置

```json
{
  "measure": 17,
  "countIn": true
}
```

|項目|型|説明|
|---|---|---|
|measure|number|開始小節|
|countIn|boolean|再開時にカウントインを行う|

---

# モード

アプリは以下のモードを持つ

## NormalMode

通常メトロノーム

```json
{
  "mode": "normal"
}
```

---

## SongMode

曲進行モード

```json
{
  "mode": "song"
}
```

---

# 今後拡張予定

将来的に Event に以下を追加可能とする

```json
{
  "measure": 65,
  "section": "Ending",
  "bpm": 180,
  "timeSignature": "4/4",
  "color": "red",
  "announcement": "Shout Chorus"
}
```

## 追加候補

- color
- announcement
- midiProgram
- midiTempo
- notification
- vibration
- voiceGuide

---

# 設計方針

- 小節番号は 1 始まり
- イベントは measure 昇順で管理
- BPM変更はイベント単位
- 拍子変更はイベント単位
- 再開時は必ず Count In を実施
- JSON は GitHub で差分管理可能な形式とする
- 通常メトロノームと曲モードは同じ再生エンジンを利用する