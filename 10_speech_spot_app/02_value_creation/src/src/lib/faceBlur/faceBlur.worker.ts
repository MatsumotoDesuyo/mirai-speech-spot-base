/**
 * 顔のぼかしの Worker (R-SV-11。#23)。画面を固めないよう、検出 (YuNet) とぼかし (P7) をここで行う。
 * - runtime は onnxruntime-web の wasm の道。wasm は、束ねた JS の隣 (自分の origin) から読む (外の CDN を指さない)。
 * - 1 thread (本番は cross-origin isolation が無く、SharedArrayBuffer を使えないため)。
 * - 頼みの形は protocol.ts。1 度に 1 つの頼みだけが来る (画面の側が順に並べる)。
 */
import * as ort from 'onnxruntime-web/wasm';
import { applyP7 } from './p7';
import { decodeYunet, faceToBlurRegion, toYunetInput, type YunetOutputs } from './yunet';
import type { FaceBlurRequest, FaceBlurResponse } from './protocol';

ort.env.wasm.numThreads = 1;
ort.env.logLevel = 'error';

// Worker の中の self (型は DOM の lib のままにするので、要るところだけを書く)
const scope = self as unknown as {
  onmessage: ((event: MessageEvent<FaceBlurRequest>) => void) | null;
  postMessage(message: FaceBlurResponse, transfer?: Transferable[]): void;
};

let session: ort.InferenceSession | null = null;

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function handle(req: FaceBlurRequest): Promise<void> {
  if (req.type === 'init') {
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
    if (!session) throw new Error('model is not loaded');
    const pixels = new Uint8ClampedArray(req.pixels);
    const input = toYunetInput(pixels, req.width, req.height);
    const outputs = await session.run({
      [session.inputNames[0]]: new ort.Tensor('float32', input.data, [1, 3, input.height, input.width]),
    });
    const faces = decodeYunet(outputs as unknown as YunetOutputs, input.width, input.height);
    applyP7(pixels, req.width, req.height, faces.map(faceToBlurRegion));
    scope.postMessage({ type: 'done', id: req.id, pixels: pixels.buffer, faces: faces.length }, [pixels.buffer]);
  } catch (e) {
    scope.postMessage({ type: 'error', id: req.id, message: messageOf(e) });
  }
}

scope.onmessage = (event) => {
  void handle(event.data);
};
