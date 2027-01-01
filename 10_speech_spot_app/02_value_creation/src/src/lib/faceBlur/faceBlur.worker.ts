/**
 * 顔のぼかしの Worker (R-SV-11。#23)。画面を固めないよう、検出 (YuNet) とぼかし (P7) をここで行う。
 * - runtime は onnxruntime-web の wasm の道。wasm は、束ねた JS の隣 (自分の origin) から読む (外の CDN を指さない)。
 * - 1 thread (本番は cross-origin isolation が無く、SharedArrayBuffer を使えないため)。
 * - 頼みの形は protocol.ts。1 度に 1 つの頼みだけが来る (画面の側が順に並べる)。
 * - 読み込みの進み: この Worker の fetch を包み、wasm とモデルを受け取るたびに progress を送る (1 秒に 1 回まで)。
 *   画面の側は、progress が 30 秒来なければ、読み込みが止まったとみなす (PR #116 のレビュー 2 回目の必須 1)。
 */
import * as ort from 'onnxruntime-web/wasm';
import { blurFacesInPixels } from './pipeline';
import type { YunetOutputs } from './yunet';
import type { FaceBlurRequest, FaceBlurResponse } from './protocol';
import { withFetchProgress } from './fetchProgress';

ort.env.wasm.numThreads = 1;
ort.env.logLevel = 'error';

// Worker の中の self (型は DOM の lib のままにするので、要るところだけを書く)
const scope = self as unknown as {
  onmessage: ((event: MessageEvent<FaceBlurRequest>) => void) | null;
  postMessage(message: FaceBlurResponse, transfer?: Transferable[]): void;
  fetch: typeof fetch;
};

// 読み込みの進みを知らせる (1 秒に 1 回まで)。onnxruntime-web は wasm とモデルを、この Worker の fetch で取る
let lastProgress = 0;
function progress(): void {
  const now = Date.now();
  if (now - lastProgress < 1000) return;
  lastProgress = now;
  scope.postMessage({ type: 'progress' });
}
scope.fetch = withFetchProgress(scope.fetch.bind(scope), progress);

let session: ort.InferenceSession | null = null;

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function handle(req: FaceBlurRequest): Promise<void> {
  if (req.type === 'init') {
    progress(); // Worker が動き出した
    try {
      if (!session) {
        session = await ort.InferenceSession.create(req.modelUrl, { executionProviders: ['wasm'] });
      }
      scope.postMessage({ type: 'ready' });
    } catch (e) {
      session = null;
      scope.postMessage({ type: 'initError', message: messageOf(e) });
    }
    return;
  }

  try {
    const s = session;
    if (!s) throw new Error('model is not loaded');
    const pixels = new Uint8ClampedArray(req.pixels);
    // 手順は pipeline.ts (既にある画像を描き直す道具と同じ関数。#24)
    const faces = await blurFacesInPixels(
      pixels,
      req.width,
      req.height,
      async (input) =>
        (await s.run({
          [s.inputNames[0]]: new ort.Tensor('float32', input.data, [1, 3, input.height, input.width]),
        })) as unknown as YunetOutputs,
    );
    scope.postMessage({ type: 'done', id: req.id, pixels: pixels.buffer, faces: faces.length }, [pixels.buffer]);
  } catch (e) {
    scope.postMessage({ type: 'error', id: req.id, message: messageOf(e) });
  }
}

scope.onmessage = (event) => {
  // handle は、誤りを中で受けて initError・error の知らせで返す (投げない) ので、待たない (#10)
  void handle(event.data);
};
