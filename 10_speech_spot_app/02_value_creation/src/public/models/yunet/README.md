# 顔の検出のモデル (YuNet)

投稿の画面が、上げる画像の顔をぼかすために使う (R-SV-11。#23)。アプリが自分の origin から配る (外の取得先を持たない)。

| 項目 | 値 |
|---|---|
| ファイル | `face_detection_yunet_2026may.onnx` |
| 出どころ | OpenCV Zoo (GitHub の opencv の組織) の `models/face_detection_yunet/`、commit `48b10fa505aeb51fbd127fc60a5c660040e823b7` (Git LFS) |
| 取った URL | https://github.com/opencv/opencv_zoo/raw/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/face_detection_yunet/face_detection_yunet_2026may.onnx |
| 大きさ | 229,738 B |
| sha256 | `ebafce4e3c118d6554634be5c27ab333b4c047a9a8c3faf1d7cf93101c22f0f0` (Git LFS の oid と同じ) |
| ライセンス | MIT (同じフォルダの `LICENSE`。出どころの同じフォルダの `LICENSE` の写し) |
| 取った日 | 2026-12-23 |

- 入力の大きさは自由 (1 × 3 × 高さ × 幅。BGR、0〜255)。出力の読み方は `src/lib/faceBlur/yunet.ts`。
- 中身が変わっていないことは、テスト `src/__tests__/behavior/spot/faceBlurDetect.test.ts` が sha256 で確かめる。
- 替えるときは、ファイルの名前 (版) も替え、`src/lib/faceBlur/model.ts` のパスと sha256 を直す。
