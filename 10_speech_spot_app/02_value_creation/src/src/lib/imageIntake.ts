/**
 * 投稿の画面が、選んだ画像・撮った写真を受け取る流れ (R-SV-10・R-SV-11。#23)。React に頼らない形にして、テストで留める。
 *
 * - 1 枚ずつ順に処理する (描き直しと顔のぼかし。ぼかしは memory を多く使うため)。処理できなかった画像だけを付けない (#23 の G)。
 * - 「中身の区切り」(session) を持つ。画面を閉じたとき (位置の調整の往復は除く) と、画面が新しい中身になったとき
 *   (新規・別のスポットの編集) に区切りが変わる。前の区切りの流れは、次の画像を処理せずに止まり、結果を捨てる (null を返す)。
 *   前の区切りの画像が、次に開いた画面に入らないようにするため (PR #116 のレビュー 1 回目の必須 1)。
 * - 閉じたら、ぼかしの道具 (Worker) を手放す。止まった流れは、ぼかしの道具に頼まない (Worker を作り直さない)。
 * - 位置の調整の往復 (画面が一時的に閉じる) では、区切りを変えず、道具も手放さない (処理を続け、戻ったら画像がある)。
 * - 道具の読み込みを待つ間は、投稿者が「やめる」でき (cancel)、その組の画像は付けずに、画面を使える状態に戻す。
 *   読み込みは裏で続ける (次に画像を選んだときに使う)。遅い回線で数分かかることがあるため (PR #116 のレビュー 2 回目の必須 1)。
 * - 自動でぼかせなかった画像 (道具が読めない・1 枚の時間切れなど。isBlurFailure が真のもの) は、自動の組の後に、
 *   1 枚ずつ手でぼかす道 (processManually) に回す (#23 の G (改め)。PR-3)。読めない画像・書き出しの失敗は回さない。
 *   「やめる」は手でぼかす道に入らない (MO の答え G1。src/lib/manualBlur/policy.ts)。自動のぼかしは、画面の操作では飛ばせない。
 */

/** 画面に出す処理の段 */
export type IntakePhase =
  /** ぼかしの道具を読み込んでいる (初めての 1 回は数 MB を取る) */
  | { kind: 'loading' }
  /** total 枚のうち current 枚目を処理している */
  | { kind: 'processing'; current: number; total: number }
  /** 自動でぼかせなかった total 枚のうち、current 枚目を手でぼかしている */
  | { kind: 'manual'; current: number; total: number };

/** 同じ文言の失敗の数 */
export interface IntakeFailure {
  message: string;
  count: number;
}

export interface IntakeResult {
  added: File[];
  failures: IntakeFailure[];
}

export interface ImageIntakeDeps {
  /**
   * 1 枚を処理する (描き直しと顔のぼかし)。失敗は reject (Error の message を画面に出す)。
   * ぼかしの道具に頼む直前に guard() を呼ぶ (区切りが変わっていたら投げ、道具に頼まない)
   */
  processFile: (file: File, guard: () => void) => Promise<File>;
  /** ぼかしの道具の読み込みを、裏で始める */
  preload: () => void;
  /** ぼかしの道具の読み込みを待つ (読み込めなければ reject。その message を、どの画像の失敗としても出す) */
  whenReady: () => Promise<void>;
  /** ぼかしの道具を手放す */
  release: () => void;
  /**
   * 自動でぼかせなかった画像を、手でぼかす (PR-3)。画面に出す直前に numbering を 1 回呼び、何枚目か (1 から) と、手でぼかす画像の数を得る
   * (画面に出す前に失敗した画像 (読めない画像など) は数えない。PR #127 のレビュー 1 回目の任意 2)。
   * 投稿者が付けないと選んだときは、isManualSkip が真の誤りで reject する (rest が真なら残りも付けない)。省くと、手でぼかす道は無い
   */
  processManually?: (file: File, guard: () => void, numbering: () => { index: number; total: number }) => Promise<File>;
  /** 自動のぼかしの失敗か (手でぼかす道に回すか) */
  isBlurFailure?: (e: unknown) => boolean;
  /** 投稿者が付けないと選んだ誤りか。rest が真なら、残りも付けない */
  isManualSkip?: (e: unknown) => { rest: boolean } | null;
  /** 区切りが変わったときに、手でぼかす画面への頼みを止める */
  cancelManual?: () => void;
  /** 読み込みを待つ間の「やめる」で、手でぼかす道に入るか (MO の答え G1 は false) */
  manualOnLoadCancel?: boolean;
}

export interface ImageIntake {
  /** 画面を開いた: 裏で読み込みを始める */
  open(): void;
  /** 画面を閉じた (位置の調整の往復は除く): 区切りを変え、流れを止め、道具を手放す */
  close(): void;
  /** 画面が新しい中身になった (新規・別のスポットの編集): 区切りを変える (道具は手放さない) */
  newSession(): void;
  /**
   * 画像を 1 枚ずつ処理する。区切りが変わったら、残りを処理せず null を返す (結果を捨てる)。
   * 投げない約束: 読み込み・1 枚の処理・手でぼかす所の誤りは、画像ごとに受けて failures で返す
   * (投稿の画面はこれに頼り、受け手を置かずに待たない。#10)
   */
  add(files: readonly File[], onPhase: (phase: IntakePhase) => void): Promise<IntakeResult | null>;
  /** 読み込みを待っている組をやめる (その組の画像は付けず、やめた文言を失敗として返す)。処理に入った組には効かない */
  cancel(): void;
}

/** 区切りが変わったので止めた印 (画面には出さない) */
export class IntakeClosedError extends Error {
  constructor() {
    super('image intake session ended');
    this.name = 'IntakeClosedError';
  }
}

const FALLBACK_MESSAGE = '画像の処理に失敗しました';
/** 読み込みを待つのをやめたときの文言 */
export const INTAKE_CANCELLED_MESSAGE = '準備を待つのをやめたため、画像を付けませんでした';

const messageOf = (e: unknown) => (e instanceof Error && e.message ? e.message : FALLBACK_MESSAGE);

function countFailures(messages: readonly string[]): IntakeFailure[] {
  const out: IntakeFailure[] = [];
  for (const message of messages) {
    const f = out.find((x) => x.message === message);
    if (f) f.count++;
    else out.push({ message, count: 1 });
  }
  return out;
}

/**
 * 失敗の文言 (画面に出す)。1 枚だけ選んで 1 枚が失敗したときは文言だけ、ほかは文言ごとに枚数を付けて並べる
 * (例: 「画像を読み込めませんでした（2 枚）／顔をぼかせなかったため、画像を付けませんでした（1 枚）」)
 */
export function formatFailures(failures: readonly IntakeFailure[], total: number): string {
  if (total === 1 && failures.length === 1 && failures[0].count === 1) return failures[0].message;
  return failures.map((f) => `${f.message}（${f.count} 枚）`).join('／');
}

export function createImageIntake(deps: ImageIntakeDeps): ImageIntake {
  let session = 0;
  /** 読み込みを待っている組の、やめる手 */
  const cancels = new Set<() => void>();

  return {
    open() {
      deps.preload();
    },
    close() {
      session++;
      deps.cancelManual?.();
      deps.release();
    },
    newSession() {
      session++;
      deps.cancelManual?.();
    },
    cancel() {
      for (const c of [...cancels]) c();
    },
    async add(files, onPhase) {
      const mine = session;
      const current = () => session === mine;
      const guard = () => {
        if (!current()) throw new IntakeClosedError();
      };
      const added: File[] = [];
      const failed: string[] = [];
      if (files.length === 0) return { added, failures: [] };

      onPhase({ kind: 'loading' });
      let notReady: unknown = null;
      let cancelled = false;
      let stop = () => {};
      const cancel = new Promise<void>((resolve) => {
        stop = resolve;
      });
      const onCancel = () => {
        cancelled = true;
        stop();
      };
      cancels.add(onCancel);
      try {
        // race は whenReady にも受け手を付けるので、やめた後に読み込みが失敗しても、拾われない誤りにはならない
        await Promise.race([deps.whenReady(), cancel]);
      } catch (e) {
        notReady = e;
      } finally {
        cancels.delete(onCancel);
      }
      if (!current()) return null;
      const manualAvailable = deps.processManually !== undefined;
      const isBlurFailure = deps.isBlurFailure ?? (() => false);
      /** 手でぼかす道に回す画像 (選んだ順) */
      const manual: File[] = [];
      if (cancelled) {
        if (!(manualAvailable && deps.manualOnLoadCancel)) {
          return { added, failures: countFailures(files.map(() => INTAKE_CANCELLED_MESSAGE)) };
        }
        manual.push(...files);
      } else if (notReady !== null) {
        // 道具を読み込めなければ、どの画像も自動ではぼかせない (1 枚ずつ読み直して待たせない)
        if (!(manualAvailable && isBlurFailure(notReady))) {
          return { added, failures: countFailures(files.map(() => messageOf(notReady))) };
        }
        manual.push(...files);
      } else {
        for (let i = 0; i < files.length; i++) {
          if (!current()) return null;
          onPhase({ kind: 'processing', current: i + 1, total: files.length });
          try {
            added.push(await deps.processFile(files[i], guard));
          } catch (e) {
            if (!current()) return null;
            if (manualAvailable && isBlurFailure(e)) {
              manual.push(files[i]);
              continue;
            }
            console.error('Image processing error:', messageOf(e));
            failed.push(messageOf(e));
          }
        }
      }

      // 自動でぼかせなかった画像を、1 枚ずつ手でぼかす (投稿者が確定した画像だけを足す)
      // 数は、画面に出した画像で数える。画面に出す前に失敗した画像は、全体の数から除く
      let shownCount = 0;
      let dropped = 0;
      let lastPhase = '';
      const manualPhase = (n: number, total: number) => {
        if (lastPhase === `${n}/${total}`) return;
        lastPhase = `${n}/${total}`;
        onPhase({ kind: 'manual', current: n, total });
      };
      for (let i = 0; i < manual.length && deps.processManually; i++) {
        if (!current()) return null;
        manualPhase(shownCount + 1, manual.length - dropped);
        let numbered = false;
        const numbering = () => {
          if (!numbered) {
            numbered = true;
            shownCount++;
          }
          const n = { index: shownCount, total: manual.length - dropped };
          manualPhase(n.index, n.total);
          return n;
        };
        try {
          added.push(await deps.processManually(manual[i], guard, numbering));
        } catch (e) {
          if (!current()) return null;
          if (!numbered) dropped++;
          const skip = deps.isManualSkip?.(e) ?? null;
          if (skip) {
            if (skip.rest) break;
            continue; // 投稿者の選び。文言は出さない
          }
          console.error('Image processing error:', messageOf(e));
          failed.push(messageOf(e));
        }
      }
      if (!current()) return null;
      return { added, failures: countFailures(failed) };
    },
  };
}
