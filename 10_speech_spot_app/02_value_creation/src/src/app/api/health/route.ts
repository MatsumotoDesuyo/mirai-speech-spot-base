/**
 * health のエンドポイント (GET /api/health)。platform がコンテナの起動の後と常時に HTTP で確かめる。
 *
 * 失敗の定義 (CICD.md の「コンテナのイメージ」の「health のエンドポイント」):
 * プロセスが頼みに答えるかだけを見る。DB・R2・Mapbox には触れない
 * (外のサービスの不調は、直前のタグに戻しても直らないため)。だから、このファイルは DB と外部の部品を import しない。
 */

// build の時に静的に固めず、頼まれるたびにサーバーの処理が答える
export const dynamic = 'force-dynamic';

export function GET() {
  return Response.json(
    { status: 'ok' },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
