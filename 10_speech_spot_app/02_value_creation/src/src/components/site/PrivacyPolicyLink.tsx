// 組織のプライバシーポリシーへのリンク (#87 の M3)。
// アプリは個別のポリシーを持たず、組織のポリシーへリンクする (直下の ORGANIZATION.md の「プライバシーポリシー」の項)。
// layout に置き、全頁のサーバーの HTML に出す (地図の部品 MapView は ssr: false で、その中に置くと HTML に出ないため)。
// 場所: 画面の下の端の中央に、小さな字で地図の上に重ねる。下の案内の帯 (MapView。下から 24px) の下で、
// 左下の Mapbox のロゴと右下の帰属の表示の間。重なりの順は、シート (z-50)・画像の拡大 (z-[100])・
// 位置の調整の部品 (z-20) より下 (それらを開いている間は、その下に隠れる)。
export const PRIVACY_POLICY_URL = 'https://soncho-works.com/privacy/';

export default function PrivacyPolicyLink() {
  return (
    <a
      href={PRIVACY_POLICY_URL}
      target="_blank"
      rel="noopener noreferrer"
      className="fixed left-1/2 z-10 -translate-x-1/2 whitespace-nowrap rounded bg-white/70 px-1.5 text-[10px] leading-4 text-zinc-600 underline underline-offset-2"
      style={{ bottom: 'calc(4px + env(safe-area-inset-bottom, 0px))' }}
    >
      プライバシーポリシー
    </a>
  );
}
