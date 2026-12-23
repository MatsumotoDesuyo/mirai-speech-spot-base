'use client';

/**
 * 手でぼかす画面 (R-SV-11。#23 の PR-3)。自動でぼかせなかった画像を、投稿者が示した所に P7 を当ててから付ける。
 * - 取り込みの流れが、controller に 1 枚ずつ頼む。この画面は今の頼みを読み、答え (ぼかして付ける・付けない・残りを付けない) を返す。
 * - 示す手: 触れる (顔の大きさの範囲を置く。大きさは 3 段。顔 / ナンバーで形を替える)、なぞって囲む (矩形。人だかりはまとめて 1 つで囲める)、
 *   1 つ戻す、選んだ所を消す。拡大は入れない。
 * - 見本は、縮めた写し (長辺 720px まで) に P7 を当てて出す。元の大きさへの当ては、確定の後に 1 回だけ (controller.ts)。
 * - Worker・onnxruntime-web・モデルに頼らない (P7 は純な関数)。自動の道具が動かない端末でも動く。
 * - 閉じる (Esc) は「この画像を付けない」と同じ。
 */
import { useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react';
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
import type { ManualBlurController, ManualBlurImage, ManualBlurRequest } from '@/lib/manualBlur/controller';
import { MANUAL_BLUR_POLICY } from '@/lib/manualBlur/policy';

/** 見本の長辺 (px)。元の大きさで当てると、大きな範囲で 1 秒ほどかかるため (PR-3 の計画) */
const PREVIEW_LONG_SIDE = 720;
/** これ (CSS px) より動かさずに離したら、触れたとみなす */
const TAP_MOVE_PX = 8;

const SIZE_LABEL: Record<TapSize, string> = { small: '小', medium: '中', large: '大' };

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

export default function ManualBlurEditor({ controller }: { controller: ManualBlurController }) {
  const request = useSyncExternalStore(controller.subscribe, controller.current, () => null);
  if (!request) return null;
  // 頼みが替わったら、示した所を初めから (key で作り直す)
  return <Editor key={request.id} request={request} controller={controller} />;
}

interface Drag {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  /** 押した所 (CSS px) */
  sx: number;
  sy: number;
}

function Editor({ request, controller }: { request: ManualBlurRequest; controller: ManualBlurController }) {
  const { id, image, index, total } = request;
  const [state, dispatch] = useReducer(regionsReducer, EMPTY_REGIONS);
  const [size, setSize] = useState<TapSize>('medium');
  const [shape, setShape] = useState<BlurShape>('ellipse');
  const [drag, setDrag] = useState<Drag | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const preview = useMemo(() => makePreview(image), [image]);

  // 見本を描く: 縮めた写しに P7 を当て、示した所の枠と、囲んでいる途中の矩形を重ねる
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const frame = requestAnimationFrame(() => {
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const px = preview.data.slice();
      applyP7(px, preview.width, preview.height, state.regions.map((r) => scaleRegion(r, preview.k)));
      ctx.putImageData(new ImageData(px, preview.width, preview.height), 0, 0);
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
      if (drag) {
        ctx.setLineDash([lw * 3, lw * 2]);
        ctx.lineWidth = lw;
        ctx.strokeStyle = '#ffcc00';
        const k = preview.k;
        ctx.strokeRect(Math.min(drag.ax, drag.bx) * k, Math.min(drag.ay, drag.by) * k, Math.abs(drag.bx - drag.ax) * k, Math.abs(drag.by - drag.ay) * k);
        ctx.setLineDash([]);
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [preview, state, drag]);

  const pointOf = (e: React.PointerEvent<HTMLCanvasElement>) =>
    toImagePoint(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect(), image);

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // 捕まえられなくても、押して離すだけで足りる
    }
    const p = pointOf(e);
    setDrag({ ax: p.x, ay: p.y, bx: p.x, by: p.y, sx: e.clientX, sy: e.clientY });
  };
  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drag) return;
    const p = pointOf(e);
    setDrag({ ...drag, bx: p.x, by: p.y });
  };
  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drag) return;
    const p = pointOf(e);
    const moved = Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) >= TAP_MOVE_PX;
    setDrag(null);
    // 囲んだ所は、形の選びによらず矩形 (角丸) にする (囲んだ所がそのままぼける。人だかりの四隅を残さない)
    const boxed = moved ? dragRegion(drag.ax, drag.ay, p.x, p.y, image, 'roundedRect') : null;
    if (boxed) {
      dispatch({ type: 'add', region: boxed });
      return;
    }
    const hit = hitTest(state.regions, drag.ax, drag.ay);
    if (!moved && hit >= 0) {
      dispatch({ type: 'select', index: hit === state.selected ? null : hit });
      return;
    }
    const tapped = tapRegion(drag.ax, drag.ay, image, size, shape);
    if (overlapsImage(tapped, image)) dispatch({ type: 'add', region: tapped });
  };

  const answerApply = () => controller.answer(id, { kind: 'apply', regions: state.regions });
  const answerSkip = () => controller.answer(id, { kind: 'skip' });
  const answerSkipRest = () => controller.answer(id, { kind: 'skipRest' });
  const empty = state.regions.length === 0;
  const canConfirm = !empty || MANUAL_BLUR_POLICY.allowEmptyConfirm;
  const toggle = (on: boolean) => (on ? 'default' : 'outline');

  return (
    <Dialog open onOpenChange={(open) => !open && answerSkip()}>
      <DialogContent
        showCloseButton={false}
        // dark: 暗い地の上で、ボタン (outline など) の色を暗い地の組にする (白い地に白い字にしない)
        className="dark top-0 left-0 flex h-[100dvh] w-screen max-w-none translate-x-0 translate-y-0 flex-col gap-2 rounded-none border-0 bg-zinc-950 p-3 text-white sm:max-w-none"
      >
        <div className="space-y-1">
          <DialogTitle className="text-base">
            手でぼかす{total > 1 ? ` (${index}/${total})` : ''}
          </DialogTitle>
          <DialogDescription className="text-xs text-zinc-300">
            顔を自動でぼかせなかったため、手でぼかします。顔と車のナンバーの所を、指で触れるか、なぞって囲んでください。示した所をぼかします。人だかりは、まとめて囲めます。
          </DialogDescription>
        </div>

        <div className="flex min-h-0 flex-1 items-center justify-center">
          <canvas
            ref={canvasRef}
            width={preview.width}
            height={preview.height}
            className="max-h-full max-w-full cursor-crosshair touch-none select-none"
            aria-label="ぼかす所を示す画像"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={() => setDrag(null)}
          />
        </div>

        <div className="flex flex-wrap items-center gap-1 text-xs">
          <span className="text-zinc-300">触れたときの大きさ</span>
          {(['small', 'medium', 'large'] as const).map((s) => (
            <Button key={s} type="button" size="sm" variant={toggle(size === s)} className="h-7 px-2" onClick={() => setSize(s)}>
              {SIZE_LABEL[s]}
            </Button>
          ))}
          <span className="ml-2 text-zinc-300">形</span>
          <Button type="button" size="sm" variant={toggle(shape === 'ellipse')} className="h-7 px-2" onClick={() => setShape('ellipse')}>
            顔
          </Button>
          <Button type="button" size="sm" variant={toggle(shape === 'roundedRect')} className="h-7 px-2" onClick={() => setShape('roundedRect')}>
            ナンバー
          </Button>
          <Button type="button" size="sm" variant="outline" className="ml-2 h-7 px-2" disabled={empty} onClick={() => dispatch({ type: 'undo' })}>
            1 つ戻す
          </Button>
          <Button type="button" size="sm" variant="outline" className="h-7 px-2" disabled={state.selected === null} onClick={() => dispatch({ type: 'deleteSelected' })}>
            選んだ所を消す
          </Button>
        </div>

        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" onClick={answerSkip}>
            この画像を付けない
          </Button>
          {total > 1 && index < total && (
            <Button type="button" variant="outline" onClick={answerSkipRest}>
              残りを付けない
            </Button>
          )}
          <Button type="button" disabled={!canConfirm} onClick={answerApply}>
            {empty ? 'ぼかさずに付ける' : 'ぼかして付ける'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
