/**
 * 画像の掃除の口 (POST /api/internal/image-sweep。#123)。platform のタイマーが毎時、秘密 (IMAGE_SWEEP_TOKEN) を添えて叩く
 * (DEPLOYMENT.md の定期処理の「HTTP エンドポイント」の形。2xx が成功、400 以上が失敗)。
 *
 * - 秘密が設定されていない (32 字より短いを含む) ときは、口は無いのと同じ (404)。秘密の無い・違う頼みには何もしない (401)。
 *   比べは時間を一定にする (sha256 にしてから timingSafeEqual)。
 * - 同じプロセスで同時に 2 つは走らない (2 つ目は 409)。
 * - IMAGE_SWEEP_MODE が `delete` のときだけ消す。無い・ほかの値は数えるだけ (置き場にも DB にも書かない)。
 * - 応答 (失敗の定義。CICD.md の「画像の掃除の口」):
 *   - 数えるだけ: 流せたら 200 (止める照らしに当たっても、数を出すだけ。毎時の失敗で知らせが鳴り続けないように)。
 *   - 消す: 止める照らしに当たったか、引き直しで決まった形でない URL を見つけて止めたら 503、消せなかった object があるか
 *     引き直せなかったか、消しが時間切れになって止めたら 500、ほかは 200。
 *   - 置き場や DB を読めない・設定が無いときは、どちらのモードでも 500 (stdout に毎回 1 行、Sentry には 1 日 1 件。alert=p2 は付けない)。
 * - 出すもの: stdout に要約の 1 行と、消したときは消した key の 1 行 (PM の決め P4。#25 の後に上がった key は乱数の名。
 *   ホストと bucket は含まない)。消しが時間切れになったときは、消えたか分からない key の 1 行 (消した key の行と sha256 には入れない)。
 *   応答の本文は数だけ。URL・ホスト・bucket・鍵は、どこにも出さない。
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import {
  SweepImagesUseCase,
  type ImageSweepMode,
  type ImageSweepResult,
} from '@/application/usecases/SweepImagesUseCase';
import { getImageReferenceRepository } from '@/infrastructure/repositories';
import { r2ImageObjectStore } from '@/lib/r2/client';
import { reportImageSweepError } from '@/lib/observability/unexpectedError';

// build の時に静的に固めず、頼まれるたびにサーバーが答える
export const dynamic = 'force-dynamic';

const WHERE = '[POST /api/internal/image-sweep]';
/** 秘密の最短の長さ (API_ADMIN_PASSCODE と同じ) */
const MIN_TOKEN_LENGTH = 32;

const NO_STORE = { 'Cache-Control': 'no-store' };
let running = false;

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

/** Authorization: Bearer <秘密> が、設定の秘密と同じか (時間を一定にして比べる) */
function authorized(header: string | null, token: string): boolean {
  const match = /^Bearer (.+)$/.exec(header ?? '');
  return match !== null && timingSafeEqual(digest(match[1]), digest(token));
}

function summaryLine(result: ImageSweepResult, ms: number): string {
  const c = result.counts;
  return (
    `${WHERE} mode=${result.mode} listed=${c.listed} referencedUrls=${c.referencedUrls} referencedObjects=${c.referencedObjects}` +
    ` missingReferenced=${c.missingReferenced} unmappableReferences=${c.unmappableReferences} noncanonicalReferences=${c.noncanonicalReferences}` +
    ` withinGrace=${c.withinGrace} candidates=${c.candidates} (neverReferenced=${c.candidatesNeverReferenced} removed=${c.candidatesRemoved}` +
    ` deleted=${c.candidatesDeleted}) aborts=${result.aborts.join(',') || '-'} deleted=${c.deleted} skippedRecheck=${c.skippedRecheck}` +
    ` failed=${c.failed} uncertain=${c.uncertain} recheckFailed=${result.recheckFailed} recheckStopped=${result.recheckStopped} deletedKeysSha256=${result.deletedKeysSha256} ms=${ms}`
  );
}

function statusOf(result: ImageSweepResult): number {
  if (result.mode === 'count') return 200;
  if (result.aborts.length > 0 || result.recheckStopped) return 503;
  if (result.counts.failed > 0 || result.counts.uncertain > 0 || result.recheckFailed) return 500;
  return 200;
}

export async function POST(request: Request) {
  const token = process.env.IMAGE_SWEEP_TOKEN ?? '';
  if (token.length < MIN_TOKEN_LENGTH) {
    return NextResponse.json({ error: 'not found' }, { status: 404, headers: NO_STORE });
  }
  if (!authorized(request.headers.get('authorization'), token)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401, headers: NO_STORE });
  }
  if (running) {
    return NextResponse.json({ error: 'already running' }, { status: 409, headers: NO_STORE });
  }
  running = true;
  const started = Date.now();
  try {
    const mode: ImageSweepMode = process.env.IMAGE_SWEEP_MODE === 'delete' ? 'delete' : 'count';
    const result = await new SweepImagesUseCase(
      getImageReferenceRepository(),
      r2ImageObjectStore,
      process.env.NEXT_PUBLIC_R2_PUBLIC_URL,
      mode,
    ).execute();
    console.log(summaryLine(result, Date.now() - started));
    if (result.deletedKeys.length > 0) console.log(`${WHERE} 消した key: ${result.deletedKeys.join(' ')}`);
    if (result.uncertainKeys.length > 0) {
      console.log(
        `${WHERE} 消えたか分からない key (消しが時間切れ。この回はここで止めた): ${result.uncertainKeys.join(' ')}`,
      );
    }
    // 本文は数だけ (消した key は stdout にだけ出す)
    const body = {
      mode: result.mode,
      aborts: result.aborts,
      counts: result.counts,
      recheckFailed: result.recheckFailed,
      recheckStopped: result.recheckStopped,
      deletedKeysSha256: result.deletedKeysSha256,
    };
    return NextResponse.json(body, { status: statusOf(result), headers: NO_STORE });
  } catch (err) {
    reportImageSweepError(err);
    return NextResponse.json({ error: 'internal error' }, { status: 500, headers: NO_STORE });
  } finally {
    running = false;
  }
}
