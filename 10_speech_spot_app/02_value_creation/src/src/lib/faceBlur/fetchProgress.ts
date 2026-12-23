/**
 * 受け取りの進みを知らせる fetch (R-SV-11。#23)。顔のぼかしの Worker が、onnxruntime-web の wasm とモデルの取得の進みを見るために使う。
 * 応答の本体を、受け取った分だけ onBytes に知らせながら、そのまま渡す (中身・状態・header は変えない)。
 * 読み込みが黙って止まったとき (応答が途中で来なくなる) を、画面の側が「進みが無い時間」で見分けるため
 * (PR #116 のレビュー 2 回目の必須 1)。
 */
export function withFetchProgress(fetchFn: typeof fetch, onBytes: (bytes: number) => void): typeof fetch {
  return async (input, init) => {
    const res = await fetchFn(input, init);
    onBytes(0); // header が届いた
    // 本体の無い応答と、本体を持てない状態 (2xx の外) は、そのまま返す
    if (!res.body || res.status < 200 || res.status > 299) return res;
    const reader = res.body.getReader();
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          return;
        }
        onBytes(value.byteLength);
        controller.enqueue(value);
      },
      cancel(reason) {
        return reader.cancel(reason);
      },
    });
    return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
  };
}
