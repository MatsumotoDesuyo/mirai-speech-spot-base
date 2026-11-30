import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // コンテナのイメージ用 (Dockerfile)。.next/standalone に server.js と要るファイルだけを写す (#60)
  output: 'standalone',
  transpilePackages: ['react-map-gl', 'mapbox-gl'],
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: '**',
      },
    ],
  },
  turbopack: {
    // 絶対パスで書く (相対だと build が警告を出す。#60)。追跡の root (outputFileTracingRoot) もこの値になる
    root: path.resolve(__dirname),
  },
};

export default nextConfig;
