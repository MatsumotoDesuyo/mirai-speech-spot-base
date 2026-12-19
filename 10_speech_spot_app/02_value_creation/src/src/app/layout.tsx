import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import GoogleAnalytics from "@/components/analytics/GoogleAnalytics";
import PrivacyPolicyLink from "@/components/site/PrivacyPolicyLink";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "みらい街頭演説Base",
  description: "街頭演説の「知」をオープンにし、政治参入障壁を破壊する",
  manifest: "/manifest.json",
  // Google 検索に載せない (#16、#87 の M4)。投稿の顔の写った写真の直しが済むまで。全頁の <head> に
  // <meta name="robots" content="noindex"> が出る。戻すとき (写真の直しが済んだら) は、この項を消す。
  // robots.txt で頁を塞がない (塞ぐと Google は頁を読まず、この noindex も読まれない)。
  robots: { index: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover", // iOSセーフエリア対応
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ja">
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased`}
      >
        {children}
        <PrivacyPolicyLink />
        <GoogleAnalytics />
      </body>
    </html>
  );
}
