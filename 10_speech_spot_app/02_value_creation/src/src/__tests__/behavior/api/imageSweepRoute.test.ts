/**
 * 振る舞いテスト: 画像の掃除の口 (POST /api/internal/image-sweep。#123) と、置き場の一覧と消し (src/lib/r2/client.ts)
 *
 * 仕様根拠:
 *   - ImageManagement.md の「置き場から消す」(IS-06〜IS-09)
 *   - CICD.md の「画像の掃除の口」(秘密・同時の 2 つ目・モード・応答の失敗の定義・出すもの)
 *
 * 置き場は SDK (`@aws-sdk/client-s3`) を偽物にする (送られた命令を記録し、一覧と消しに決めた答えを返す)。
 * DB の参照は、リポジトリの取り出し口を偽物に差し替える (helpers/inMemoryRepositories.ts)。
 */
import { createHash } from 'node:crypto';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { repos, resetRepositories } from '../../helpers/inMemoryRepositories';

// --- Mocks ---
type Sent = { command: string; input: Record<string, unknown>; signal: boolean };
const s3 = vi.hoisted(() => ({
  sent: [] as Sent[],
  /** 一覧の頁 (順に返す) */
  pages: [] as Array<{
    Contents?: { Key?: string; LastModified?: Date }[];
    IsTruncated?: boolean;
    NextContinuationToken?: string;
  }>,
  /** 送られたら投げる命令の名と key (key が null なら、その命令は全部) */
  failing: [] as Array<{ command: string; key: string | null }>,
  /** 一覧を返す前に待たせる */
  gate: null as Promise<void> | null,
  /** true なら、一覧は答えずに、渡された時間切れの合図で止まる (AbortError) */
  hang: false,
  /** 消しで答えずに、渡された時間切れの合図で止まる key */
  hangKeys: [] as string[],
}));
const sentry = vi.hoisted(() => ({ reportToSentry: vi.fn<(...args: unknown[]) => string>(() => 'send') }));
vi.mock('@/lib/observability/sentry', () => ({
  reportToSentry: (...args: unknown[]) => sentry.reportToSentry(...args),
}));

vi.mock('@aws-sdk/client-s3', () => {
  class Command {
    constructor(public readonly input: Record<string, unknown>) {}
  }
  class PutObjectCommand extends Command {}
  class ListObjectsV2Command extends Command {}
  class DeleteObjectCommand extends Command {}
  class S3Client {
    async send(command: Command, options?: { abortSignal?: AbortSignal }) {
      const name = command.constructor.name;
      s3.sent.push({ command: name, input: command.input, signal: options?.abortSignal instanceof AbortSignal });
      const hangs = s3.hang || (name === 'DeleteObjectCommand' && s3.hangKeys.includes(String(command.input.Key)));
      if (hangs && options?.abortSignal) {
        const signal = options.abortSignal;
        await new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))),
        );
      }
      // 本物の SDK の誤りの文言は、口 (bucket と口のホスト) を含みうる。出さないことを見るため、文言に入れておく
      const fail = s3.failing.find((f) => f.command === name && (f.key === null || f.key === command.input.Key));
      if (fail)
        throw Object.assign(new Error(`AccessDenied at https://acct.r2.cloudflarestorage.com/${BUCKET}`), {
          name: 'AccessDenied',
        });
      if (name === 'ListObjectsV2Command') {
        if (s3.gate) await s3.gate;
        return s3.pages.shift() ?? { Contents: [], IsTruncated: false };
      }
      return {};
    }
  }
  return { S3Client, PutObjectCommand, ListObjectsV2Command, DeleteObjectCommand };
});
vi.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: vi.fn() }));
vi.mock('@/infrastructure/repositories', async () =>
  (await import('../../helpers/inMemoryRepositories')).repositoriesModuleMock(),
);

const BUCKET = 'sweep-test-bucket';
const TOKEN = 'sweep-test-token-0123456789abcdef-0123'; // 32 字以上
const BASE = 'https://img.example.com';
vi.stubEnv('R2_ACCOUNT_ID', 'acct');
vi.stubEnv('R2_ACCESS_KEY_ID', 'sweep-test-access-key-id');
vi.stubEnv('R2_SECRET_ACCESS_KEY', 'sweep-test-secret-access-key');
vi.stubEnv('R2_BUCKET_NAME', BUCKET);
vi.stubEnv('NEXT_PUBLIC_R2_PUBLIC_URL', BASE);

const { POST } = await import('@/app/api/internal/image-sweep/route');
const { deleteSpotObject, listSpotObjects } = await import('@/lib/r2/client');
const { IMAGE_SWEEP_SENT_DAY_KEY } = await import('@/lib/observability/unexpectedError');

const HOUR = 60 * 60 * 1000;
const LIVE = 'spots/1766600000000-live.jpg';
const ORPHAN_A = 'spots/1766400000000-a.jpg';
const ORPHAN_B = 'spots/1766400000001-b.jpg';
const old = new Date(Date.now() - 48 * HOUR);

function request(authorization: string | null = `Bearer ${TOKEN}`) {
  return new Request('http://localhost/api/internal/image-sweep', {
    method: 'POST',
    headers: authorization === null ? {} : { authorization },
  });
}

let log: ReturnType<typeof vi.spyOn>;
let error: ReturnType<typeof vi.spyOn>;
const printed = () => [...log.mock.calls, ...error.mock.calls].map((c) => c.join(' ')).join('\n');

beforeEach(() => {
  resetRepositories();
  s3.sent.length = 0;
  s3.failing.length = 0;
  s3.gate = null;
  s3.hang = false;
  s3.hangKeys.length = 0;
  sentry.reportToSentry.mockClear();
  delete (globalThis as Record<string, unknown>)[IMAGE_SWEEP_SENT_DAY_KEY];
  s3.pages = [
    {
      Contents: [
        { Key: LIVE, LastModified: old },
        { Key: ORPHAN_B, LastModified: old },
        { Key: ORPHAN_A, LastModified: old },
      ],
      IsTruncated: false,
    },
  ];
  repos.imageReference.snapshot = {
    readAt: '2026-12-25 12:00:00.000000',
    currentUrls: [`${BASE}/${LIVE}`],
    historyRefs: [],
  };
  vi.stubEnv('IMAGE_SWEEP_TOKEN', TOKEN);
  vi.stubEnv('IMAGE_SWEEP_MODE', '');
  log = vi.spyOn(console, 'log').mockImplementation(() => {});
  error = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  log.mockRestore();
  error.mockRestore();
});

describe('画像の掃除の口 (POST /api/internal/image-sweep)', () => {
  describe('IS-08: 口の守り', () => {
    it('秘密が設定されていない・32 字より短いときは、口は無いのと同じ (404)。置き場にも DB にも触れない', async () => {
      for (const token of ['', 'short-token']) {
        vi.stubEnv('IMAGE_SWEEP_TOKEN', token);
        const res = await POST(request(`Bearer ${token}`));
        expect(res.status).toBe(404);
      }
      expect(s3.sent).toEqual([]);
    });

    it('秘密の無い・違う・形の違う頼みには何もしない (401)', async () => {
      for (const authorization of [
        null,
        `Bearer ${TOKEN}x`,
        `Bearer ${TOKEN.slice(1)}`,
        TOKEN,
        `bearer ${TOKEN}`,
        'Bearer ',
      ]) {
        const res = await POST(request(authorization));
        expect(res.status).toBe(401);
      }
      expect(s3.sent).toEqual([]);
      expect(repos.imageReference.rechecks).toEqual([]);
    });

    it('同じプロセスで同時に 2 つは走らない (2 つ目は 409)。1 つ目が終われば、次は走る', async () => {
      let open!: () => void;
      s3.gate = new Promise<void>((resolve) => {
        open = resolve;
      });
      const first = POST(request());
      await vi.waitFor(() => expect(s3.sent).toHaveLength(1));
      const second = await POST(request());
      open();

      expect(second.status).toBe(409);
      expect((await first).status).toBe(200);
      s3.pages = [{ Contents: [], IsTruncated: false }];
      expect((await POST(request())).status).toBe(200);
    });
  });

  describe('IS-07: モード', () => {
    it('IMAGE_SWEEP_MODE が無い・delete でないときは数えるだけ (200)。一覧は spots/ の頭で読み、消す命令を送らない', async () => {
      for (const mode of ['', 'Delete', 'true', 'delete ']) {
        vi.stubEnv('IMAGE_SWEEP_MODE', mode);
        s3.pages = [
          {
            Contents: [
              { Key: LIVE, LastModified: old },
              { Key: ORPHAN_A, LastModified: old },
            ],
            IsTruncated: false,
          },
        ];
        const res = await POST(request());
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body).toMatchObject({ mode: 'count', aborts: [], counts: { listed: 2, candidates: 1, deleted: 0 } });
      }
      expect(s3.sent.map((s) => s.command)).toEqual(Array(4).fill('ListObjectsV2Command'));
      expect(s3.sent[0].input).toEqual({ Bucket: BUCKET, Prefix: 'spots/', ContinuationToken: undefined });
      expect(repos.imageReference.rechecks).toEqual([]);
    });

    it('delete のときだけ消す (200)。候補ごとに 1 本ずつ、bucket と key だけを送る', async () => {
      vi.stubEnv('IMAGE_SWEEP_MODE', 'delete');
      const res = await POST(request());
      const body = await res.json();

      expect(res.status).toBe(200);
      expect(s3.sent.slice(1)).toEqual([
        { command: 'DeleteObjectCommand', input: { Bucket: BUCKET, Key: ORPHAN_A }, signal: true },
        { command: 'DeleteObjectCommand', input: { Bucket: BUCKET, Key: ORPHAN_B }, signal: true },
      ]);
      expect(body).toMatchObject({
        mode: 'delete',
        aborts: [],
        recheckFailed: false,
        counts: { deleted: 2, failed: 0 },
      });
      expect(body.deletedKeysSha256).toMatch(/^[0-9a-f]{64}$/);
    });
  });

  describe('応答 (失敗の定義)', () => {
    it('数えるだけのときは、止める照らしに当たっても 200 (数を出すだけ)。消すときは 503 で、1 本も消さない', async () => {
      repos.imageReference.snapshot.currentUrls.push('https://other.example.org/spots/x.jpg');
      const counted = await POST(request());
      vi.stubEnv('IMAGE_SWEEP_MODE', 'delete');
      s3.pages = [
        {
          Contents: [
            { Key: LIVE, LastModified: old },
            { Key: ORPHAN_A, LastModified: old },
          ],
          IsTruncated: false,
        },
      ];
      const deleting = await POST(request());

      expect(counted.status).toBe(200);
      expect((await counted.json()).aborts).toEqual(['unmappable-reference']);
      expect(deleting.status).toBe(503);
      expect((await deleting.json()).aborts).toEqual(['unmappable-reference']);
      expect(s3.sent.filter((s) => s.command === 'DeleteObjectCommand')).toEqual([]);
    });

    it('消せなかった object があれば 500 (残りは消す)。SDK の誤りの文言は出さない', async () => {
      vi.stubEnv('IMAGE_SWEEP_MODE', 'delete');
      s3.failing.push({ command: 'DeleteObjectCommand', key: ORPHAN_A });
      const res = await POST(request());
      const body = await res.json();

      expect(res.status).toBe(500);
      expect(body.counts).toMatchObject({ deleted: 1, failed: 1 });
      expect(printed()).toContain(`消した key: ${ORPHAN_B}`);
      expect(printed()).not.toContain('AccessDenied at');
    });

    it('引き直しで DB を読めなければ 500 (そこで止め、それまでに消した key は出す)', async () => {
      vi.stubEnv('IMAGE_SWEEP_MODE', 'delete');
      repos.imageReference.failingRecheck = true;
      const res = await POST(request());

      expect(res.status).toBe(500);
      expect((await res.json()).recheckFailed).toBe(true);
      expect(s3.sent.filter((s) => s.command === 'DeleteObjectCommand')).toEqual([]);
    });

    it('置き場の一覧か DB を読めないときは、どちらのモードでも 500。stdout に種類だけの 1 行 (文言・口は出さない)', async () => {
      s3.failing.push({ command: 'ListObjectsV2Command', key: null });
      const listFailed = await POST(request());
      s3.failing.length = 0;
      vi.stubEnv('IMAGE_SWEEP_MODE', 'delete');
      repos.imageReference.failing = true;
      const dbFailed = await POST(request());

      expect(listFailed.status).toBe(500);
      expect(dbFailed.status).toBe(500);
      expect(await listFailed.json()).toEqual({ error: 'internal error' });
      expect(printed()).toContain('[POST /api/internal/image-sweep] 想定外の誤り (image-sweep): ImageObjectStoreError');
      expect(printed()).toContain(
        '[POST /api/internal/image-sweep] 想定外の誤り (image-sweep): ImageReferenceReadError',
      );
      expect(printed()).not.toContain('AccessDenied at');
      expect(s3.sent.filter((s) => s.command === 'DeleteObjectCommand')).toEqual([]);
    });
  });

  describe('必須 1・推奨 3 (レビュー 1 回目)', () => {
    it('決まった形でない参照があれば、消すモードでも 503 で 1 本も消さない (数えるだけは 200 と数)', async () => {
      repos.imageReference.snapshot.currentUrls.push(`${BASE}/${ORPHAN_A}?v=1`);
      const counted = await POST(request());
      vi.stubEnv('IMAGE_SWEEP_MODE', 'delete');
      s3.pages = [
        {
          Contents: [
            { Key: LIVE, LastModified: old },
            { Key: ORPHAN_A, LastModified: old },
          ],
          IsTruncated: false,
        },
      ];
      const deleting = await POST(request());

      expect(counted.status).toBe(200);
      expect((await counted.json()).counts.noncanonicalReferences).toBe(1);
      expect(deleting.status).toBe(503);
      expect((await deleting.json()).aborts).toEqual(['noncanonical-reference']);
      expect(s3.sent.filter((s) => s.command === 'DeleteObjectCommand')).toEqual([]);
    });

    it('引き直しで決まった形でない URL (読んだ後に入った) を見つけたら 503 で止める', async () => {
      vi.stubEnv('IMAGE_SWEEP_MODE', 'delete');
      repos.imageReference.addedCurrentUrls.push(`${BASE}/${ORPHAN_A}?v=1`);
      const res = await POST(request());

      expect(res.status).toBe(503);
      expect((await res.json()).recheckStopped).toBe(true);
      expect(s3.sent.filter((s) => s.command === 'DeleteObjectCommand')).toEqual([]);
    });

    it('同じ失敗が続いても、Sentry には UTC の 1 日に 1 件だけ送る (stdout には毎回 1 行)', async () => {
      repos.imageReference.failing = true;
      for (let i = 0; i < 3; i++) expect((await POST(request())).status).toBe(500);

      expect(sentry.reportToSentry).toHaveBeenCalledTimes(1);
      expect(sentry.reportToSentry).toHaveBeenCalledWith('image-sweep', expect.any(Error), { alertP2: false });
      const lines = (error.mock.calls as unknown[][])
        .map((c) => String(c[0]))
        .filter((l) => l.includes('想定外の誤り (image-sweep)'));
      expect(lines).toHaveLength(3);
      expect(lines.slice(1).every((l: string) => l.endsWith('(Sentry へは送らない: この種類は 1 日 1 件)'))).toBe(true);
    });
  });

  describe('IS-09: 出すもの', () => {
    it('stdout に要約の 1 行と、消した key の 1 行。応答の本文は数と sha256 だけ。URL・ホスト・bucket・鍵・秘密は、どこにも出さない', async () => {
      vi.stubEnv('IMAGE_SWEEP_MODE', 'delete');
      const res = await POST(request());
      const bodyText = JSON.stringify(await res.json());
      const out = printed();

      expect(log.mock.calls).toHaveLength(2);
      expect(String(log.mock.calls[0][0])).toMatch(
        /^\[POST \/api\/internal\/image-sweep\] mode=delete listed=3 referencedUrls=1 referencedObjects=1 missingReferenced=0 unmappableReferences=0 noncanonicalReferences=0 .* candidates=2 .* deleted=2 skippedRecheck=0 failed=0 uncertain=0 recheckFailed=false recheckStopped=false deletedKeysSha256=[0-9a-f]{64} ms=\d+$/,
      );
      expect(String(log.mock.calls[1][0])).toBe(`[POST /api/internal/image-sweep] 消した key: ${ORPHAN_A} ${ORPHAN_B}`);
      for (const secret of [
        BASE,
        'img.example.com',
        BUCKET,
        TOKEN,
        'sweep-test-access-key-id',
        'sweep-test-secret-access-key',
        'acct.r2',
      ]) {
        expect(out).not.toContain(secret);
        expect(bodyText).not.toContain(secret);
      }
      expect(bodyText).not.toContain(ORPHAN_A);
    });

    it('消しが時間切れになったら、その回はそこで止め (残りを消さない)、その key を「消えたか分からない」の行に出す (500。レビュー 2 回目の任意 2)', async () => {
      vi.stubEnv('IMAGE_SWEEP_MODE', 'delete');
      const controllers: AbortController[] = [];
      const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
        const controller = new AbortController();
        controllers.push(controller);
        return controller.signal;
      });
      try {
        s3.hangKeys.push(ORPHAN_A);
        const pending = POST(request());
        await vi.waitFor(() =>
          expect(s3.sent.map((s) => s.command)).toEqual(['ListObjectsV2Command', 'DeleteObjectCommand']),
        );
        controllers.at(-1)!.abort(); // 消しの時間切れ
        const res = await pending;
        const body = await res.json();

        expect(res.status).toBe(500);
        expect(s3.sent.slice(1).map((s) => s.input.Key)).toEqual([ORPHAN_A]); // ORPHAN_B は消しに行かない
        expect(body.counts).toMatchObject({ candidates: 2, deleted: 0, failed: 0, uncertain: 1 });
        expect(body.deletedKeysSha256).toBe(createHash('sha256').update('').digest('hex')); // 消した key に入れない
        expect(log.mock.calls).toHaveLength(2);
        expect(String(log.mock.calls[0][0])).toContain(' deleted=0 skippedRecheck=0 failed=0 uncertain=1 ');
        expect(String(log.mock.calls[1][0])).toBe(
          `[POST /api/internal/image-sweep] 消えたか分からない key (消しが時間切れ。この回はここで止めた): ${ORPHAN_A}`,
        );
        expect(printed()).not.toContain('消した key:');
        expect(sentry.reportToSentry).not.toHaveBeenCalled(); // 想定外の誤りではない (知らせは platform の見張りが 500 で出す)
      } finally {
        timeout.mockRestore();
      }
    });

    it('数えるだけのときは、消した key の行を出さない', async () => {
      await POST(request());

      expect(log.mock.calls).toHaveLength(1);
      expect(String(log.mock.calls[0][0])).toContain('mode=count');
      expect(String(log.mock.calls[0][0])).toContain('deleted=0');
    });
  });
});

describe('置き場の一覧と消し (src/lib/r2/client.ts)', () => {
  it('一覧は、続きの印で頁送りして全部読む', async () => {
    s3.pages = [
      { Contents: [{ Key: 'spots/1.jpg', LastModified: old }], IsTruncated: true, NextContinuationToken: 'next-1' },
      { Contents: [{ Key: 'spots/2.jpg', LastModified: old }], IsTruncated: false },
    ];
    const objects = await listSpotObjects();

    expect(objects).toEqual([
      { key: 'spots/1.jpg', lastModifiedMs: old.getTime() },
      { key: 'spots/2.jpg', lastModifiedMs: old.getTime() },
    ]);
    expect(s3.sent.map((s) => s.input.ContinuationToken)).toEqual([undefined, 'next-1']);
  });

  it('続きがあるのに印が無い・key か時刻の欠けた行があるときは投げる (途中までの一覧で決めない)', async () => {
    s3.pages = [{ Contents: [{ Key: 'spots/1.jpg', LastModified: old }], IsTruncated: true }];
    await expect(listSpotObjects()).rejects.toThrow('置き場の一覧が途中で切れた');
    s3.pages = [{ Contents: [{ Key: 'spots/1.jpg' }], IsTruncated: false }];
    await expect(listSpotObjects()).rejects.toThrow('key か時刻の欠けた行');
    s3.pages = [{ Contents: [{ LastModified: old }], IsTruncated: false }];
    await expect(listSpotObjects()).rejects.toThrow('key か時刻の欠けた行');
  });

  it('置き場の呼び出しには、1 回 30 秒の時間切れの合図を付ける。答えが返らなければ、合図で止まり投げる (任意 3)', async () => {
    const controller = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => controller.signal);
    try {
      s3.hang = true;
      const listing = listSpotObjects();
      await vi.waitFor(() => expect(s3.sent).toHaveLength(1));
      controller.abort();
      await expect(listing).rejects.toThrow('置き場の一覧を読めなかった');
      expect(timeout).toHaveBeenCalledWith(30_000);
      expect(s3.sent[0].signal).toBe(true);
    } finally {
      timeout.mockRestore();
    }
  });

  it('消しが時間切れの合図で止まったら、時間切れの誤りを投げる。ほかの誤りは「消せなかった」(レビュー 2 回目の任意 2)', async () => {
    const controller = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => controller.signal);
    try {
      s3.hangKeys.push('spots/1766400000000-a.jpg');
      const deleting = deleteSpotObject('spots/1766400000000-a.jpg');
      await vi.waitFor(() => expect(s3.sent).toHaveLength(1));
      controller.abort();
      await expect(deleting).rejects.toMatchObject({
        name: 'ImageObjectDeleteTimeoutError',
        message: '置き場の object の消しが時間切れになった',
      });
      expect(timeout).toHaveBeenCalledWith(30_000);
    } finally {
      timeout.mockRestore();
    }
    s3.failing.push({ command: 'DeleteObjectCommand', key: null });
    await expect(deleteSpotObject('spots/1766400000001-b.jpg')).rejects.toMatchObject({
      name: 'ImageObjectStoreError',
      message: '置き場の object を消せなかった',
    });
  });

  it('消すのは spots/ の下の 1 本だけ。ほかの key は置き場に送らずに投げる', async () => {
    for (const key of [
      'other/x.jpg',
      'spots/',
      'spots/../x.jpg',
      'spots/./x.jpg',
      'spots/a\\b.jpg',
      'spots/a\nb.jpg',
      '',
    ]) {
      await expect(deleteSpotObject(key)).rejects.toThrow('spots/ の下の key ではない');
    }
    expect(s3.sent).toEqual([]);
    await deleteSpotObject('spots/1766400000000-a.jpg');
    expect(s3.sent).toEqual([
      { command: 'DeleteObjectCommand', input: { Bucket: BUCKET, Key: 'spots/1766400000000-a.jpg' }, signal: true },
    ]);
  });
});
