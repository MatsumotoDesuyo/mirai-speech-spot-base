import path from "node:path";
import type { NextConfig } from "next";

type RemotePattern = Exclude<
  NonNullable<NonNullable<NextConfig["images"]>["remotePatterns"]>[number],
  URL
>;

// 画像の最適化 (next/image の /_next/image) が取りに行ってよい host を、画像の公開の URL
// (NEXT_PUBLIC_R2_PUBLIC_URL。上がる画像の URL も src/lib/r2/client.ts の getPublicUrl がこの値で作る) の 1 つだけにする (#61)。
// - 値は build の時に読まれ、build の出力に固まる。替えるときは、値を替えて build し直す。
// - 値が無いか http(s) の URL でないときは、設定の読み込みで止める (どの画像も出ない版を作らない)。
// - host に glob の字 (* など) があるときも止める。hostname は picomatch の glob として照らされ、
//   new URL() は host の * などを通すため (値が https://** だと、どの host も許してしまう)。
// - path では絞らない (値に path や末尾の / があっても、getPublicUrl の出す URL が当たる)。
function imageRemotePatterns(publicUrl: string | undefined): RemotePattern[] {
  const name = "NEXT_PUBLIC_R2_PUBLIC_URL";
  if (!publicUrl) {
    throw new Error(`${name} (画像の公開の URL) が設定されていません。例: https://images.example.com`);
  }
  let url: URL;
  try {
    url = new URL(publicUrl);
  } catch {
    throw new Error(`${name} (画像の公開の URL) が URL の形ではありません。例: https://images.example.com`);
  }
  const protocol = url.protocol.replace(/:$/, "");
  if (protocol !== "http" && protocol !== "https") {
    throw new Error(`${name} (画像の公開の URL) は http か https の URL にしてください。`);
  }
  if (/[*?[\]{}()!@+|^,\\]/.test(url.hostname)) {
    throw new Error(`${name} (画像の公開の URL) の host に、使えない字 (* などの glob の字) があります。`);
  }
  return [{ protocol, hostname: url.hostname, port: url.port, pathname: "/**" }];
}

const nextConfig: NextConfig = {
  // コンテナのイメージ用 (Dockerfile)。.next/standalone に server.js と要るファイルだけを写す (#60)
  output: 'standalone',
  transpilePackages: ['react-map-gl', 'mapbox-gl'],
  // DB の driver (mysql2) は束ねず、node_modules から読む (#73)。Next の既定の外出しの一覧に mysql2 は無い。
  // standalone の出力には、追跡で node_modules/mysql2 が入る
  serverExternalPackages: ['mysql2'],
  images: {
    remotePatterns: imageRemotePatterns(process.env.NEXT_PUBLIC_R2_PUBLIC_URL),
  },
  // 投稿の画像を Google 検索に載せない (#16)。画像の最適化の応答 (/_next/image) にだけ X-Robots-Tag: noindex を付ける。
  // 投稿の顔の写った写真の直しが済むまで。
  // - 頁は layout.tsx の metadata の robots (meta の noindex) で外している。頁と API には、ここでは付けない。
  // - 画像の公開のホスト (NEXT_PUBLIC_R2_PUBLIC_URL) の元の URL の分は、platform がそのホストの応答に付ける (#108)。
  // - robots.txt で塞がない (塞ぐと Google はこの見出しを読めない)。
  // - 戻すとき (写真の直しが済んだら): この headers() を消す。画像の公開のホストの分 (#108) と同じ時に外す。
  async headers() {
    return [
      {
        source: '/_next/image',
        headers: [{ key: 'X-Robots-Tag', value: 'noindex' }],
      },
    ];
  },
  turbopack: {
    // 絶対パスで書く (相対だと build が警告を出す。#60)。追跡の root (outputFileTracingRoot) もこの値になる
    root: path.resolve(__dirname),
  },
};

export default nextConfig;
