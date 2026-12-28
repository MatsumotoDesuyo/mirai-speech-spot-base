// Google アナリティクス (GA4) のタグの中身 (#87 の M1・M2)。部品は src/components/analytics/GoogleAnalytics.tsx。
//
// - 測定 ID と公開のホストは、直下の ORGANIZATION.md の値 (platform の写し) と同じにする。
//   測定 ID は「計測の識別子」の表の、このアプリの行。公開のホストは「カタログ」の表の、このアプリの行。
//   どちらも頁の HTML で誰でも読める値で、秘密ではない。食い違えば、テスト
//   (src/__tests__/behavior/analytics/googleAnalytics.test.ts) が ORGANIZATION.md を読んで落ちる。
// - 公開のホストのときだけ送る。手元の開発 (localhost) や試しのコンテナでは、dataLayer も作らず、
//   Google のローダーも読まない。ローダーを next/script の src で渡さないのは、Next が src の script に
//   preload を HTML に出し、ホストによらず Google から読み込んでしまうため。
// - 同意の既定 (組織のポリシーの 6。ORGANIZATION.md の「同意」の項) を、config より前に置く。
//   EEA の 30 と英国・スイスの 32 の地域では、4 つとも denied (Google アナリティクスの Cookie を使わない)。
//   ほかの地域は、広告の 3 つを denied、analytics_storage を granted (このアプリは広告を出さない)。
//   同意を尋ねる画面 (バナー) は置かない (組織の形は「その地域では既定で Cookie を使わない」)。
// - page_view をコードから送らない。送るのは config の既定の初回の 1 回 (頁を開いたとき) だけ。
//   画面の遷移は、プロパティの拡張計測 (ブラウザの履歴に基づく頁の変更) が拾う。コードからも送ると二重に数える。
// - イベントを足さない。個人を識別できる情報 (メール・名前など) を、イベント・頁の URL・頁の題に載せない
//   (Google アナリティクスの規約)。

/** GA4 の測定 ID (ORGANIZATION.md の「計測の識別子」の表の、このアプリの行) */
export const GA_MEASUREMENT_ID = 'G-ELC8PRSL76';

/** タグを読み込む、本番の公開のホスト (ORGANIZATION.md の「カタログ」の表の、このアプリの行) */
export const GA_PRODUCTION_HOSTNAME = 'speech-spots.soncho-works.com';

/** 同意の既定を 4 つとも denied にする地域 (32)。EEA の 30 (EU の 27 と IS・LI・NO) と、GB・CH */
export const CONSENT_DENIED_REGIONS = [
  'AT',
  'BE',
  'BG',
  'HR',
  'CY',
  'CZ',
  'DK',
  'EE',
  'FI',
  'FR',
  'DE',
  'GR',
  'HU',
  'IE',
  'IT',
  'LV',
  'LT',
  'LU',
  'MT',
  'NL',
  'PL',
  'PT',
  'RO',
  'SK',
  'SI',
  'ES',
  'SE',
  'IS',
  'LI',
  'NO',
  'GB',
  'CH',
] as const;

/** 32 の地域の既定 (4 つとも denied) */
const CONSENT_DEFAULT_DENIED_REGIONS = {
  ad_storage: 'denied',
  ad_user_data: 'denied',
  ad_personalization: 'denied',
  analytics_storage: 'denied',
  region: CONSENT_DENIED_REGIONS,
};

/** ほかの地域の既定 (広告の 3 つは denied、計測は granted) */
const CONSENT_DEFAULT_OTHER_REGIONS = {
  ad_storage: 'denied',
  ad_user_data: 'denied',
  ad_personalization: 'denied',
  analytics_storage: 'granted',
};

/** ローダーの URL */
export const GA_LOADER_URL = `https://www.googletagmanager.com/gtag/js?id=${GA_MEASUREMENT_ID}`;

/**
 * インラインの script の文。next/script に渡す (layout で全頁に置く)。
 * 公開のホストのときだけ、dataLayer に「同意の既定 (32 の地域) → 同意の既定 (ほかの地域) → js → config」の順で積み、
 * その後にローダーを足す。gtag はこの関数の中だけで使い、window には出さない。
 */
export function gtagInlineScript(): string {
  const s = JSON.stringify;
  return [
    '(function () {',
    `  if (window.location.hostname !== ${s(GA_PRODUCTION_HOSTNAME)}) return;`,
    '  window.dataLayer = window.dataLayer || [];',
    '  function gtag() { window.dataLayer.push(arguments); }',
    `  gtag('consent', 'default', ${s(CONSENT_DEFAULT_DENIED_REGIONS)});`,
    `  gtag('consent', 'default', ${s(CONSENT_DEFAULT_OTHER_REGIONS)});`,
    "  gtag('js', new Date());",
    `  gtag('config', ${s(GA_MEASUREMENT_ID)});`,
    "  var loader = document.createElement('script');",
    '  loader.async = true;',
    `  loader.src = ${s(GA_LOADER_URL)};`,
    '  document.head.appendChild(loader);',
    '})();',
  ].join('\n');
}
