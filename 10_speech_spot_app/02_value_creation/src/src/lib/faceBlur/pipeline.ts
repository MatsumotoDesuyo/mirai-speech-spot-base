/**
 * 顔のぼかしの手順 (R-SV-11。#23) を 1 つにまとめた純な関数。画素 → モデルの入力 → 推論 → 顔の箱 → P7。
 *
 * 新しく上がる画像の Worker (faceBlur.worker.ts) と、既にある画像を描き直す道具 (tools/existing-images。#24・#26) の両方が、
 * この関数を呼ぶ。同じ手順を 2 か所に書かないため (道具の出力が、投稿の画面と同じぼかしになることの土台)。
 * モデルを走らせる所 (onnxruntime-web の session) は、呼ぶ側が run で渡す (この関数は runtime を読み込まない)。
 */
import { applyP7 } from './p7';
import { decodeYunet, faceToBlurRegion, toYunetInput, type FaceBox, type YunetInput, type YunetOutputs } from './yunet';

/** モデルの入力 (1 × 3 × height × width の float32) を受けて、出力 (名前 → 値の並び) を返す */
export type RunYunet = (input: YunetInput) => Promise<YunetOutputs>;

/**
 * 画素 (RGBA、幅 width、高さ height) の中の顔を見つけ、P7 でぼかす。pixels をその場で書き換え、見つけた顔の箱 (score の高い順) を返す。
 * 推論か出力の読みが失敗したら投げる (そのときは pixels を変えない)
 */
export async function blurFacesInPixels(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  run: RunYunet,
): Promise<FaceBox[]> {
  const input = toYunetInput(pixels, width, height);
  const outputs = await run(input);
  const faces = decodeYunet(outputs, input.width, input.height);
  applyP7(pixels, width, height, faces.map(faceToBlurRegion));
  return faces;
}
