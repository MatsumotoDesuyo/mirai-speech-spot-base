/**
 * スポットの詳しい表示 (src/components/spot/SpotDetailSheet.tsx) の、共有のリンクのコピーの流れ (#154)。
 * React に頼らない形にして、テストで留める。仕様は 01_design/01_behaviors/SpotDetail.md の「共有」。
 *
 * - 手は 2 つ。まず navigator.clipboard、だめなら見えない入力欄を選んで execCommand('copy')。「できた」と言うのは、
 *   1 つ目が通ったときと、2 つ目が true を返したときだけ。どちらの失敗の形 (無い・投げる・断る・false を返す) もここで受け、投げない。
 * - 状態は画面が持つ。「コピーしました！」の印と失敗の知らせは 1 つの状態なので、同時には出ない。
 * - 状態は、どの回 (visit。画面が、スポットが替わるか閉じるたびに 1 つ進める番号) のものかを持ち、画面は今の回のものだけを出す (shownShare)。
 *   替わった・閉じたときに状態を書き換えて消す形にはしない。描画の中で入れた更新は、待ち列に飛ばされた更新 (2 秒の時計の、何も変えない
 *   更新など) が残っていると次の描画で失われ、前のスポットの知らせとリンクが、次のスポットの画面に戻ってくる (React 19。#154)。
 * - 答えを待つ間に、押し直したか、回が進んだら、先の押しは古いものになる。古い押しは、2 つ目の手に移らず (後の押しがコピーした字を、
 *   前のリンクで書き替えないため)、結果も出さない (PR #157 のレビュー 1 回目の任意 2)。
 */

/** 共有の画面の状態 */
export type ShareView = { visit: number } & (
  | { kind: 'idle' }
  /** コピーできた印を出している */
  | { kind: 'copied' }
  /** コピーできなかった知らせと、コピーしようとしたリンクを出している。attempt は続けて失敗した回数 (読み上げ直しに使う) */
  | { kind: 'failed'; url: string; attempt: number }
);

export interface SpotShareDeps {
  /** クリップボードに書く (書けなければ reject か、その場で投げる) */
  writeText: (text: string) => Promise<void>;
  /** 2 つ目の手。コピーできたら true */
  copyBySelection: (text: string) => boolean;
  /** いちばん新しい押しの番号 (画面の ref)。押すたびにここで進め、回が進んだときは画面が進める */
  latestPress: { current: number };
  /** 画面の状態を、今の状態から作り直す */
  update: (next: (view: ShareView) => ShareView) => void;
}

/** コピーできなかったときの文言 (MO の決め。#154) */
export const COPY_FAILED_MESSAGE = 'コピーできませんでした。下のリンクを選んでコピーしてください';
/** コピーできた印を出しておく時間 (ミリ秒) */
export const COPIED_MARK_MS = 2000;

/** 何も出していない状態 (画面の初めの値) */
export const IDLE_SHARE: ShareView = { visit: 0, kind: 'idle' };

/** 画面に出す状態。前の回 (前のスポット・閉じる前) の印と知らせは出さない */
export function shownShare(view: ShareView, visit: number): ShareView {
  return view.visit === visit ? view : IDLE_SHARE;
}

/** 2 つの手で順にコピーする。できたかを返し、投げない。1 つ目の手を待つ間に古い押しになったら、2 つ目の手には移らない */
async function copyText(text: string, deps: SpotShareDeps, isLatest: () => boolean): Promise<boolean> {
  const errors: unknown[] = [];
  try {
    await deps.writeText(text);
    return true;
  } catch (err) {
    errors.push(err);
  }
  if (!isLatest()) return false;
  try {
    if (deps.copyBySelection(text)) return true;
  } catch (err) {
    errors.push(err);
  }
  console.error('Share link copy error:', ...errors);
  return false;
}

/** 共有のリンクをコピーし、結果を画面の状態にする。投げないので、画面は void で呼べる */
export async function shareSpot(visit: number, url: string, deps: SpotShareDeps): Promise<void> {
  deps.latestPress.current += 1;
  const press = deps.latestPress.current;
  const isLatest = () => deps.latestPress.current === press;

  const copied = await copyText(url, deps, isLatest);
  if (!isLatest()) return;
  deps.update((view) => {
    if (copied) return { visit, kind: 'copied' };
    return {
      visit,
      kind: 'failed',
      url,
      attempt: view.visit === visit && view.kind === 'failed' ? view.attempt + 1 : 1,
    };
  });
  if (!copied) return;
  // 消すのは印だけ。2 秒の内に押し直して失敗したときの知らせは残す
  setTimeout(() => {
    deps.update((view) => (view.visit === visit && view.kind === 'copied' ? { visit, kind: 'idle' } : view));
  }, COPIED_MARK_MS);
}

/**
 * 2 つ目の手: 入力欄を作って字を選び、execCommand('copy') でコピーする。入力欄は同じ処理の内に外すので、画面には出ない。
 * host は詳しい表示の中の要素にする。下からのシート (modal) は焦点を中に閉じ込めるので、body に置くと選びがすぐ外れ、
 * 何もコピーできない (#154)。
 */
export function copyBySelection(text: string, host: HTMLElement): boolean {
  const doc = host.ownerDocument;
  const focused = doc.activeElement as HTMLElement | null;
  const textArea = doc.createElement('textarea');
  textArea.value = text;
  // 焦点が来ても、スマートフォンの文字盤を出さない
  textArea.readOnly = true;
  host.appendChild(textArea);
  try {
    textArea.focus({ preventScroll: true });
    textArea.select();
    textArea.setSelectionRange(0, text.length);
    // 焦点が来ていないか、字の全部が選ばれていなければ、ほかの字をコピーしうるので、呼ばない
    const selected = textArea.selectionStart === 0 && textArea.selectionEnd === text.length;
    return doc.activeElement === textArea && selected && doc.execCommand('copy');
  } finally {
    // 外す前に焦点を戻す (焦点のある要素が消えると、シートは焦点を枠に移す)
    focused?.focus({ preventScroll: true });
    textArea.remove();
  }
}
