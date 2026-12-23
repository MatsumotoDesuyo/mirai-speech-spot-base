/**
 * 顔の検出のモデル (R-SV-11。#23)。アプリが自分の origin から配る (public/ の下。外の取得先を持たない)。
 * 出どころ・ライセンス・sha256 は public/models/yunet/README.md。モデルを替えるときは、名前 (版) も替える
 * (同じ URL のまま中身を替えると、ブラウザの cache が古いものを返しうるため)。
 */

/** 読むパス (自分の origin の下) */
export const YUNET_MODEL_PATH = '/models/yunet/face_detection_yunet_2026may.onnx';

/** 中身の sha256 (OpenCV Zoo の commit 48b10fa505aeb51fbd127fc60a5c660040e823b7 の Git LFS の oid と同じ) */
export const YUNET_MODEL_SHA256 = 'ebafce4e3c118d6554634be5c27ab333b4c047a9a8c3faf1d7cf93101c22f0f0';
