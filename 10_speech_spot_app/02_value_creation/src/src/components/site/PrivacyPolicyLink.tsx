// 組織のプライバシーポリシーへのリンク (#87 の M3)。
// アプリは個別のポリシーを持たず、組織のポリシーへリンクする (直下の ORGANIZATION.md の「プライバシーポリシー」の項)。
// layout に置き、全頁のサーバーの HTML に出す (地図の部品 MapView は ssr: false で、その中に置くと HTML に出ないため)。
// 場所: 右下の現在地の釦 (MapView。right 16px、下から 24px、高さ h-14 = 3.5rem) のすぐ上に、小さな字で地図の上に重ねる。
// - 下からの高さは rem で書く (5.5rem。既定の文字の大きさ 16px で 88px)。釦の高さは rem なので、ブラウザの文字の大きさの
//   設定を上げると釦が上に伸びる。px で書くと、そのとき釦の上の端に重なる (#92 のレビュー 1 回目の推奨 1)。
//   釦との間は 2rem - 24px (16px で 8px、20px で 16px、24px で 24px)。
// - 下の端の帯 (下から 0〜24px) には置かない。幅 640px 以下の画面で Mapbox の帰属の表示 (i の釦) を開くと、
//   帰属の字が下の端をほぼ横切り、重なるため (#87 の PR-1 の確かめ)。
// - 下の案内の帯 (MapView。left 16px〜right 80px) は、狭い画面で折れて上に伸びる。リンクはその上の端より上に来る
//   (#92 で、文字の大きさ 16・20・24px と画面の大きさ数通りで測った)。
// 重なりの順: リンクは body の直下の fixed (z-10)。
// - シート (z-50。body に portal で出る) と、その中の画像の拡大 (z-[100]) は、リンクより上。開いている間、リンクはその下に隠れる。
// - 地図の部品 (位置の調整の部品の z-20 を含む) は、どれも <main> (fixed で、重なりの文脈を作る) の中にあるので、リンクより下。
//   位置の調整の画面でもリンクは隠れない。部品とは置き場で重ならないようにしている (右下に部品を足すときは、この位置を見直す)。
export const PRIVACY_POLICY_URL = 'https://soncho-works.com/privacy/';

export default function PrivacyPolicyLink() {
  return (
    <a
      href={PRIVACY_POLICY_URL}
      target="_blank"
      rel="noopener noreferrer"
      className="fixed right-4 z-10 whitespace-nowrap rounded bg-white/90 px-1.5 py-0.5 text-[10px] leading-4 text-zinc-600 underline underline-offset-2 shadow backdrop-blur-sm"
      style={{ bottom: 'calc(5.5rem + env(safe-area-inset-bottom, 0px))' }}
    >
      プライバシーポリシー
    </a>
  );
}
