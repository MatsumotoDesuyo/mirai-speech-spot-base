import Script from 'next/script';
import { gtagInlineScript } from '@/lib/analytics/googleAnalytics';

// Google アナリティクス (GA4) のタグ (#87 の M1・M2)。中身と決めごとは src/lib/analytics/googleAnalytics.ts。
// インラインの 1 本だけを置く (src は渡さない)。公開のホストのときだけ、その中で Google のローダーを足す。
// 頁の表示の後 (afterInteractive) に 1 回だけ走る。画面の遷移では走り直さない (root の layout は作り直されない)。
export default function GoogleAnalytics() {
  return (
    <Script id="google-analytics" strategy="afterInteractive">
      {gtagInlineScript()}
    </Script>
  );
}
