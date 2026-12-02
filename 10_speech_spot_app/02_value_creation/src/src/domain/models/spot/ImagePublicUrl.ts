/**
 * R-SV-09: 画像の公開の URL (#73)。
 * 投稿・編集で受けた画像の URL が、この URL の下にあるかを確かめる。
 * 値は NEXT_PUBLIC_R2_PUBLIC_URL (上がる画像の URL も src/lib/r2/client.ts の getPublicUrl がこの値で作る)。
 *
 * 「下にある」とは、次のすべてを満たすこと。
 * - http か https の URL で、利用者の名前と合言葉を持たない
 * - origin (protocol・host・port) が公開の URL と同じ
 * - path が公開の URL の path の下 (末尾の / の有無は問わない。getPublicUrl は `${公開の URL}/${key}` を作る)
 */
export class ImagePublicUrl {
  private constructor(
    private readonly origin: string,
    private readonly basePath: string,
  ) {}

  /** 公開の URL を読む。無いか、http・https の URL でないときは null */
  static parse(value: string | undefined | null): ImagePublicUrl | null {
    const url = parseHttpUrl(value);
    if (!url) return null;
    return new ImagePublicUrl(url.origin, url.pathname.replace(/\/+$/, ''));
  }

  /** 画像の URL が、この公開の URL の下にあるか */
  contains(imageUrl: string): boolean {
    const url = parseHttpUrl(imageUrl);
    if (!url || url.username || url.password) return false;
    if (url.origin !== this.origin) return false;
    const prefix = `${this.basePath}/`;
    return url.pathname.startsWith(prefix) && url.pathname.length > prefix.length;
  }
}

function parseHttpUrl(value: string | undefined | null): URL | null {
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
}
