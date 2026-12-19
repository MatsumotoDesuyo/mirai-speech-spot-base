// 組織のプライバシーポリシーへのリンク (#87 の M3)。
// アプリは個別のポリシーを持たず、組織のポリシーへリンクする (直下の ORGANIZATION.md の「プライバシーポリシー」の項)。
// layout に置き、全頁のサーバーの HTML に出す (地図の部品 MapView は ssr: false で、その中に置くと HTML に出ないため)。
// 場所: 右下の現在地の釦 (MapView。right 16px、下から 24px、高さ 56px) の 8px 上に、小さな字で地図の上に重ねる。
// - 下の端の帯 (下から 0〜24px) には置かない。幅 640px 以下の画面で Mapbox の帰属の表示 (i の釦) を開くと、
//   帰属の字が下の端をほぼ横切り、重なるため (#87 の PR-1 の確かめ)。
// - 下の案内の帯 (MapView。left 16px〜right 80px) は、狭い画面で 2 行に折れて上に伸びる (幅 360px で下から 72px まで)。
//   リンクは下から 88px より上なので、重ならない。
// 重なりの順は、シート (z-50)・画像の拡大 (z-[100])・位置の調整の部品 (z-20) より下 (それらを開いている間は、その下に隠れる)。
export const PRIVACY_POLICY_URL = 'https://soncho-works.com/privacy/';

export default function PrivacyPolicyLink() {
  return (
    <a
      href={PRIVACY_POLICY_URL}
      target="_blank"
      rel="noopener noreferrer"
      className="fixed right-4 z-10 whitespace-nowrap rounded bg-white/90 px-1.5 py-0.5 text-[10px] leading-4 text-zinc-600 underline underline-offset-2 shadow backdrop-blur-sm"
      style={{ bottom: 'calc(88px + env(safe-area-inset-bottom, 0px))' }}
    >
      プライバシーポリシー
    </a>
  );
}
