/**
 * R-SV-09: 画像の公開の URL (#73)。
 * 投稿・編集で受けた画像の URL が、この URL の下にあるかを確かめる。
 * 値は NEXT_PUBLIC_R2_PUBLIC_URL (上がる画像の URL も src/lib/r2/client.ts の getPublicUrl がこの値で作る)。
 *
 * 「下にある」とは、次のすべてを満たすこと。
 * - 字 (string) である
 * - 字のままで、公開の URL の字 + `/` で始まる (末尾の / の有無は問わない。getPublicUrl は `${公開の URL}/${key}` を作る)。
 *   host を字で固めるので、読み手 (ブラウザの URL の読み方か、RFC 3986 の読み方か) によって host が変わる字を通さない
 * - 制御文字と `\` を含まない (読み手によって、捨てる・`/` と読む、が分かれる字)
 * - http か https の URL として読め、利用者の名前と合言葉を持たず、origin (protocol・host・port) が公開の URL と同じで、
 *   path が公開の URL の path の下にある
 *
 * 空白・日本語・`#`・`?`・`%`・`@` などは、公開の URL + `/` の後ろにあるなら受ける (host は前の字で決まるので、host を守るのに字を絞る要が無い)。
 * 広く受けるのは、今ある画像の URL がこれらの字を含むからではない。今ある画像の key は、英数字・`.`・`_`・`-` だけ:
 * どの上げ方も、ファイルの名前の英数字と `.`・`-` のほかの字を `_` に替えてから key にしていた (昔のサーバーを通す上げ方は呼ぶ側で替え、
 * 受けた uploadImage が key にした。uploadImage は使われなくなり #63 で消した。今の presigned URL の道は generatePresignedUploadUrl の中で替える)。
 * 本番の公開の一覧の画像の URL 810 本にも、ほかの字を含む key は無かった (2026-12-23 に PM が数えた。PR #122 のコメント 7990117534)。
 */
export class ImagePublicUrl {
  private constructor(
    /** 公開の URL の字 (末尾の / を除いたもの) */
    private readonly baseText: string,
    private readonly origin: string,
    private readonly basePath: string,
  ) {}

  /** 公開の URL を読む。無いか、http・https の URL でないときは null */
  static parse(value: string | undefined | null): ImagePublicUrl | null {
    if (typeof value !== 'string' || hasUnsafeChar(value)) return null;
    const url = parseHttpUrl(value);
    if (!url) return null;
    return new ImagePublicUrl(value.replace(/\/+$/, ''), url.origin, url.pathname.replace(/\/+$/, ''));
  }

  /** 画像の URL が、この公開の URL の下にあるか (字でない値は、下に無いとみなす) */
  contains(imageUrl: unknown): boolean {
    if (typeof imageUrl !== 'string') return false;
    if (hasUnsafeChar(imageUrl)) return false;
    if (!imageUrl.startsWith(`${this.baseText}/`)) return false;
    const url = parseHttpUrl(imageUrl);
    if (!url || url.username || url.password) return false;
    if (url.origin !== this.origin) return false;
    const prefix = `${this.basePath}/`;
    return url.pathname.startsWith(prefix) && url.pathname.length > prefix.length;
  }

  /**
   * 画像の URL が、この公開の URL の下にあれば、公開の URL + `/` の後ろの字 (置き場の key) を返す。無ければ null (#123 の掃除)。
   * 上がる画像の URL は `${公開の URL}/${key}` (getPublicUrl) なので、後ろの字が key になる。字は直さない (デコードしない)
   */
  keyOf(imageUrl: unknown): string | null {
    if (!this.contains(imageUrl)) return null;
    return (imageUrl as string).slice(this.baseText.length + 1);
  }
}

// 制御文字 (C0 と DEL) と \ 。ブラウザの URL の読み方はタブ・改行を捨て、\ を / と読む。ほかの読み方はそうしない
function hasUnsafeChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || code === 0x5c) return true;
  }
  return false;
}

function parseHttpUrl(value: string): URL | null {
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
}
