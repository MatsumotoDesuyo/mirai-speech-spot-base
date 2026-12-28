'use client';

/**
 * 手でぼかす画面 (R-SV-11。#23 の PR-3)。自動でぼかせなかった画像を、投稿者が示した所に P7 を当ててから付ける。
 * - 取り込みの流れが、controller に 1 枚ずつ頼む。この画面は今の頼みを読み、答え (ぼかして付ける・付けない・残りを付けない) を返す。
 * - 示す手: 触れる (顔の大きさの範囲を置く。大きさは 3 段。顔 / ナンバーで形を替える)、引いて囲む (矩形。人だかりはまとめて 1 つで囲める)、
 *   1 つ戻す、選んだ所を消す。拡大は入れない。指の扱いは gesture.ts (1 本の指だけを見る。少し動いた触れは触れる)。
 * - 見本は、縮めた写し (長辺 720px まで) に P7 を当てて出す。ぼかしは示した所が替わったときだけ計り、引いている間は枠だけを描き直す
 *   (PR #127 のレビュー 1 回目の推奨 1)。元の大きさへの当ては、確定の後に 1 回だけ (controller.ts)。
 * - 答えのボタンは、画像が見えてから少しの間 (MANUAL_ANSWER_GUARD_MS) 押せない。答えは、この画面のボタンで始まった押しのものだけを渡す
 *   (前の画像の確定の二度押し・押しっぱなしが、次の画像の答えにならない。同じレビューの必須 1。受けるかは controller が決める)。
 * - 「ぼかして付ける」は、示した所が 0 の間は押せない。示さずに付ける (G2) のは、上の端 (題の行) に置いた「ぼかさずに付ける」(見た目も別)。
 *   「ぼかさずに付ける」は、画像が見えてから MANUAL_EMPTY_ANSWER_GUARD_MS (1.5 秒) は押せない (G2 は、投稿者が画像を見て選ぶ形のため)。
 *   下の答えのボタンの並びは、画像ごとに変えない (最後の画像でも「残りを付けない」の場所を空ける)。下のボタンの所を続けて押しても、
 *   示していない画像は付かない (付けない側にしか届かない)。
 * - Worker・onnxruntime-web・モデルに頼らない (P7 は純な関数)。自動の道具が動かない端末でも動く。
 * - 閉じる (Esc) は「この画像を付けない」と同じ。
 * - 手でぼかす流れの間 (画像と画像の間) と、流れが終わった後の少しの間は、shield が真で、透明な覆いを投稿の画面の上に置く。
 *   答えのボタンの二度押し・押しっぱなし・連打の後ろの押しは、覆いが受け止める (投稿の画面の中の物を押さない。
 *   投稿の画面を外側の押し・Esc で閉じないのは、投稿の画面の側。PR #127 のレビュー 2 回目の必須 1)。
 *   覆いが押しを受け止めたら onShieldPress で知らせる (投稿の画面が、覆いを外す時を、そこから延ばす。同じレビューの 3 回目の推奨 2)。
 * - 高さの小さな画面 (640px 以下) では、説明の字を読み上げだけにし、ボタンを 40px にして、画像を出す所を広げる (同じレビューの推奨 2)。
 *   代わりに、何をする画面かを 1 行の短い字で見せる (同じレビューの 3 回目の推奨 1)。
 */
import { useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { applyP7, type BlurShape } from '@/lib/faceBlur/p7';
import {
  EMPTY_REGIONS,
  dragRegion,
  hitTest,
  overlapsImage,
  regionsReducer,
  scaleRegion,
  tapRegion,
  toImagePoint,
  type TapSize,
} from '@/lib/manualBlur/regions';
import {
  GESTURE_IDLE,
  gestureCancel,
  gestureDown,
  gestureMove,
  gestureUp,
  type GestureDrag,
  type GesturePoint,
  type GestureResult,
} from '@/lib/manualBlur/gesture';
import {
  MANUAL_ANSWER_GUARD_MS,
  MANUAL_EMPTY_ANSWER_GUARD_MS,
  type ManualBlurAnswer,
  type ManualBlurController,
  type ManualBlurImage,
  type ManualBlurRequest,
} from '@/lib/manualBlur/controller';
import { MANUAL_BLUR_POLICY } from '@/lib/manualBlur/policy';

/** 見本の長辺 (px)。元の大きさで当てると、大きな範囲で 1 秒ほどかかるため (PR-3 の計画) */
const PREVIEW_LONG_SIDE = 720;

const SIZE_LABEL: Record<TapSize, string> = { small: '小', medium: '中', large: '大' };

/** 道具のボタン (触れる的として 44px の高さ。PR #127 のレビュー 1 回目の任意 6)。高さの小さな画面では 40px */
const TOOL =
  'h-11 min-w-11 px-3 [@media(max-height:640px)]:h-10 [@media(max-height:640px)]:min-w-10 [@media(max-height:640px)]:px-2';
/** 答えのボタン */
const ANSWER = 'h-11 [@media(max-height:640px)]:h-10';

interface Preview {
  data: Uint8ClampedArray;
  width: number;
  height: number;
  /** 元の画像の座標から見本の座標への倍率 */
  k: number;
}

/** 縮めた写しを作る (Canvas で縮める。元の画素は書き換えない) */
function makePreview(image: ManualBlurImage): Preview {
  const k = Math.min(1, PREVIEW_LONG_SIDE / Math.max(image.width, image.height));
  const width = Math.max(1, Math.round(image.width * k));
  const height = Math.max(1, Math.round(image.height * k));
  if (k === 1) return { data: image.data.slice(), width, height, k };
  const full = document.createElement('canvas');
  full.width = image.width;
  full.height = image.height;
  full.getContext('2d')?.putImageData(new ImageData(image.data.slice(), image.width, image.height), 0, 0);
  const small = document.createElement('canvas');
  small.width = width;
  small.height = height;
  const sctx = small.getContext('2d');
  if (!sctx) return { data: new Uint8ClampedArray(width * height * 4), width, height, k };
  sctx.drawImage(full, 0, 0, width, height);
  return { data: sctx.getImageData(0, 0, width, height).data, width, height, k };
}

export default function ManualBlurEditor({
  controller,
  shield = false,
  onShieldPress,
}: {
  controller: ManualBlurController;
  shield?: boolean;
  onShieldPress?: () => void;
}) {
  const request = useSyncExternalStore(controller.subscribe, controller.current, () => null);
  if (!request) {
    // 手でぼかす画面が出ていない間の覆い (投稿の画面 (z-50) より上。押しは受け止めて、何もしない)
    if (!shield || typeof document === 'undefined') return null;
    return createPortal(
      <div
        data-manual-shield=""
        aria-hidden
        className="fixed inset-0 z-[60]"
        style={{ pointerEvents: 'auto', touchAction: 'none' }}
        onPointerDown={(e) => {
          e.preventDefault();
          onShieldPress?.();
        }}
        onClick={(e) => e.preventDefault()}
      />,
      document.body,
    );
  }
  // 頼みが替わったら、示した所も、押せるまでの間も初めから (key で作り直す)
  return <Editor key={request.id} request={request} controller={controller} />;
}

type AnswerButton = 'apply' | 'empty' | 'skip' | 'skipRest';

function Editor({ request, controller }: { request: ManualBlurRequest; controller: ManualBlurController }) {
  const { id, image, index, total } = request;
  const [state, dispatch] = useReducer(regionsReducer, EMPTY_REGIONS);
  const [size, setSize] = useState<TapSize>('medium');
  const [shape, setShape] = useState<BlurShape>('ellipse');
  const [dragView, setDragView] = useState<GestureDrag | null>(null);
  const [ready, setReady] = useState(false);
  const [readyEmpty, setReadyEmpty] = useState(false);
  const gesture = useRef(GESTURE_IDLE);
  /** この画面のボタンで始まった、最後の押し (どのボタンか・いつか。performance.now() の時計) */
  const press = useRef<{ button: AnswerButton; at: number } | null>(null);
  // canvas は state で持つ (dialog の portal は、初めの commit の後に中身を置くので、ref の effect では初めの描きを逃す)
  const [canvas, setCanvas] = useState<HTMLCanvasElement | null>(null);
  const preview = useMemo(() => makePreview(image), [image]);
  // ぼかした見本は、示した所が替わったときだけ作る (引いている間は作り直さない)
  const blurred = useMemo(() => {
    const px = preview.data.slice();
    applyP7(
      px,
      preview.width,
      preview.height,
      state.regions.map((r) => scaleRegion(r, preview.k)),
    );
    return new ImageData(px, preview.width, preview.height);
  }, [preview, state.regions]);

  // 画像が描かれた (canvas が置かれた後の 2 回目の frame) 時刻を controller に知らせ、少しの間の後にボタンを押せる見た目にする
  useEffect(() => {
    if (!canvas) return;
    const timers: ReturnType<typeof setTimeout>[] = [];
    let f2 = 0;
    const f1 = requestAnimationFrame(() => {
      f2 = requestAnimationFrame(() => {
        controller.shown(id, performance.now());
        timers.push(setTimeout(() => setReady(true), MANUAL_ANSWER_GUARD_MS));
        timers.push(setTimeout(() => setReadyEmpty(true), MANUAL_EMPTY_ANSWER_GUARD_MS));
      });
    });
    return () => {
      cancelAnimationFrame(f1);
      cancelAnimationFrame(f2);
      timers.forEach(clearTimeout);
    };
  }, [controller, id, canvas]);

  // 見本を描く: ぼかした見本に、示した所の枠と、囲んでいる途中の矩形を重ねる
  useEffect(() => {
    if (!canvas) return;
    const frame = requestAnimationFrame(() => {
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.putImageData(blurred, 0, 0);
      const lw = Math.max(1.5, preview.width / 360);
      state.regions.forEach((r, i) => {
        const s = scaleRegion(r, preview.k);
        ctx.lineWidth = i === state.selected ? lw * 2 : lw;
        ctx.strokeStyle = i === state.selected ? '#ffcc00' : 'rgba(255,255,255,0.9)';
        ctx.beginPath();
        if (r.shape === 'ellipse') {
          ctx.ellipse((s.x0 + s.x1) / 2, (s.y0 + s.y1) / 2, (s.x1 - s.x0) / 2, (s.y1 - s.y0) / 2, 0, 0, Math.PI * 2);
        } else {
          ctx.rect(s.x0, s.y0, s.x1 - s.x0, s.y1 - s.y0);
        }
        ctx.stroke();
      });
      if (dragView) {
        ctx.setLineDash([lw * 3, lw * 2]);
        ctx.lineWidth = lw;
        ctx.strokeStyle = '#ffcc00';
        const k = preview.k;
        const d = dragView;
        ctx.strokeRect(
          Math.min(d.ax, d.bx) * k,
          Math.min(d.ay, d.by) * k,
          Math.abs(d.bx - d.ax) * k,
          Math.abs(d.by - d.ay) * k,
        );
        ctx.setLineDash([]);
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [canvas, blurred, preview, state, dragView]);

  const pointOf = (e: React.PointerEvent<HTMLCanvasElement>): GesturePoint => {
    const p = toImagePoint(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect(), image);
    return { id: e.pointerId, x: p.x, y: p.y, cx: e.clientX, cy: e.clientY };
  };

  const place = (result: GestureResult) => {
    if (!result) return;
    if (result.kind === 'box') {
      // 囲んだ所は、形の選びによらず矩形 (角丸。角のごく近くは、ぼかしが薄い) にする (人だかりの四隅を、楕円のように大きく残さない)
      const boxed = dragRegion(result.ax, result.ay, result.bx, result.by, image, 'roundedRect');
      if (boxed) {
        dispatch({ type: 'add', region: boxed });
        return;
      }
    }
    const x = result.kind === 'box' ? result.ax : result.x;
    const y = result.kind === 'box' ? result.ay : result.y;
    const hit = hitTest(state.regions, x, y);
    if (result.kind === 'tap' && hit >= 0) {
      dispatch({ type: 'select', index: hit === state.selected ? null : hit });
      return;
    }
    const tapped = tapRegion(x, y, image, size, shape);
    if (overlapsImage(tapped, image)) dispatch({ type: 'add', region: tapped });
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // 捕まえられなくても、押して離すだけで足りる
    }
    gesture.current = gestureDown(gesture.current, pointOf(e));
    setDragView(gesture.current.drag);
  };
  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const next = gestureMove(gesture.current, pointOf(e));
    if (next === gesture.current) return;
    gesture.current = next;
    setDragView(next.drag);
  };
  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const { state: next, result } = gestureUp(gesture.current, pointOf(e));
    gesture.current = next;
    setDragView(next.drag);
    place(result);
  };
  const onPointerCancel = (e: React.PointerEvent<HTMLCanvasElement>) => {
    gesture.current = gestureCancel(gesture.current, e.pointerId);
    setDragView(gesture.current.drag);
  };

  // 答えのボタン (data-answer で見分ける): 押しが始まった時刻を持ち、離したとき (click) に、その時刻と一緒に答える。
  // キー (Enter・Space) の click (detail が 0) は、その時刻。この画面のボタンで始まっていない押しは、受けない時刻 (-Infinity) にする
  const buttonOf = (e: React.SyntheticEvent<HTMLElement>) => e.currentTarget.dataset.answer as AnswerButton;
  const onAnswerPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    press.current = { button: buttonOf(e), at: performance.now() };
  };
  const onAnswerClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    const button = buttonOf(e);
    const p = press.current;
    const at = e.detail === 0 ? performance.now() : p && p.button === button ? p.at : -Infinity;
    const answer: ManualBlurAnswer =
      button === 'apply'
        ? { kind: 'apply', regions: state.regions }
        : button === 'empty'
          ? { kind: 'apply', regions: [] }
          : { kind: button };
    controller.answer(id, answer, at);
  };

  const empty = state.regions.length === 0;
  const toggle = (on: boolean) => (on ? 'default' : 'outline');

  return (
    <Dialog open onOpenChange={() => {}}>
      <DialogContent
        showCloseButton={false}
        onEscapeKeyDown={(e) => {
          e.preventDefault();
          if (!e.repeat) controller.answer(id, { kind: 'skip' }, performance.now());
        }}
        onPointerDownOutside={(e) => e.preventDefault()}
        onInteractOutside={(e) => e.preventDefault()}
        // dark: 暗い地の上で、ボタン (outline など) の色を暗い地の組にする (白い地に白い字にしない)
        className="dark top-0 left-0 flex h-[100dvh] w-screen max-w-none translate-x-0 translate-y-0 flex-col gap-2 rounded-none border-0 bg-zinc-950 p-3 text-white sm:max-w-none [@media(max-height:640px)]:gap-1.5 [@media(max-height:640px)]:p-2"
      >
        {/* 題の行。示さずに付ける (G2) は、確定のボタン (下の端) から遠い、この行の右に、別の見た目で置く。示した所があるときは見えなくするが、
            場所は空けたままにする (画像の位置をずらさない)。下のボタンの二度押し・連打は、ここに届かない (PR #127 のレビュー 1 回目の必須 1) */}
        <div className="flex items-center justify-between gap-2">
          <DialogTitle className="text-base">手でぼかす{total > 1 ? ` (${index}/${total})` : ''}</DialogTitle>
          {MANUAL_BLUR_POLICY.allowEmptyConfirm && (
            <Button
              type="button"
              variant="secondary"
              className={`${ANSWER} ${empty ? '' : 'invisible'}`}
              disabled={!readyEmpty || !empty}
              data-answer="empty"
              onPointerDown={onAnswerPointerDown}
              onClick={onAnswerClick}
            >
              ぼかさずに付ける
            </Button>
          )}
        </div>
        <DialogDescription className="text-xs text-zinc-300 [@media(max-height:640px)]:sr-only">
          顔を自動でぼかせなかったため、手でぼかします。顔と車のナンバーの所を、指で触れるか、引いて囲んでください。示した所をぼかします。人だかりは、まとめて囲めます。
          {MANUAL_BLUR_POLICY.allowEmptyConfirm &&
            '人が写っていない写真は「ぼかさずに付ける」で、ぼかさずに付けられます。'}
        </DialogDescription>
        {/* 高さの小さな画面では、上の説明の代わりに、何をする画面かを 1 行で見せる (読み上げは上の説明) */}
        <p aria-hidden className="hidden text-xs leading-4 text-zinc-300 [@media(max-height:640px)]:block">
          顔とナンバーに触れるか囲むと、ぼかします
        </p>

        <div className="flex min-h-0 flex-1 items-center justify-center">
          <canvas
            ref={setCanvas}
            width={preview.width}
            height={preview.height}
            className="max-h-full max-w-full cursor-crosshair touch-none select-none"
            aria-label="ぼかす所を示す画像"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerCancel}
          />
        </div>

        <div className="flex flex-wrap items-center gap-1 text-xs">
          <span className="text-zinc-300 [@media(max-height:640px)]:sr-only">触れたときの大きさ</span>
          {(['small', 'medium', 'large'] as const).map((s) => (
            <Button key={s} type="button" variant={toggle(size === s)} className={TOOL} onClick={() => setSize(s)}>
              {SIZE_LABEL[s]}
            </Button>
          ))}
          <span className="ml-2 text-zinc-300">形</span>
          <Button
            type="button"
            variant={toggle(shape === 'ellipse')}
            className={TOOL}
            onClick={() => setShape('ellipse')}
          >
            顔
          </Button>
          <Button
            type="button"
            variant={toggle(shape === 'roundedRect')}
            className={TOOL}
            onClick={() => setShape('roundedRect')}
          >
            ナンバー
          </Button>
          <Button
            type="button"
            variant="outline"
            className={TOOL}
            disabled={empty}
            onClick={() => dispatch({ type: 'undo' })}
          >
            1 つ戻す
          </Button>
          <Button
            type="button"
            variant="outline"
            className={TOOL}
            disabled={state.selected === null}
            onClick={() => dispatch({ type: 'deleteSelected' })}
          >
            選んだ所を消す
          </Button>
        </div>

        <div className="flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            className={ANSWER}
            disabled={!ready}
            data-answer="skip"
            onPointerDown={onAnswerPointerDown}
            onClick={onAnswerClick}
          >
            この画像を付けない
          </Button>
          {/* 2 枚以上の組では、最後の画像でも場所を空けたままにする (ボタンの並びを、画像ごとにずらさない) */}
          {total > 1 && (
            <Button
              type="button"
              variant="outline"
              className={`${ANSWER} ${index < total ? '' : 'invisible'}`}
              disabled={!ready || index >= total}
              data-answer="skipRest"
              onPointerDown={onAnswerPointerDown}
              onClick={onAnswerClick}
            >
              残りを付けない
            </Button>
          )}
          <Button
            type="button"
            className={ANSWER}
            disabled={!ready || empty}
            data-answer="apply"
            onPointerDown={onAnswerPointerDown}
            onClick={onAnswerClick}
          >
            ぼかして付ける
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
