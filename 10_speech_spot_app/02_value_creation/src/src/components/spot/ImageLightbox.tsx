'use client';

import { useState, useRef, useEffect, useCallback } from 'react';
import Image from 'next/image';
import { X, ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { BACKGROUND_CLOSE_SHIELD_MS, isLightboxBackgroundTap } from '@/lib/lightboxBackground';

interface ImageLightboxProps {
  images: string[];
  initialIndex: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export default function ImageLightbox({
  images,
  initialIndex,
  open,
  onOpenChange,
}: ImageLightboxProps) {
  const [currentIndex, setCurrentIndex] = useState(initialIndex);
  const [scale, setScale] = useState(1);
  const [position, setPosition] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  
  const containerRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);

  // 背景のタップの判定に使う、タップを始めた時の倍率と画像の矩形と時刻 (#58)
  const tapStartRef = useRef<{
    scale: number;
    imageBox: DOMRect | null;
    naturalWidth: number;
    naturalHeight: number;
    at: number;
  } | null>(null);
  // 拡大表示を開いた時刻 (performance.now())。開いた直後のタップで閉じないために使う (#58)
  const openedAtRef = useRef<number | null>(null);
  // 背景のタップで閉じた直後の、タップを受け止める覆い (#58)
  const [shielding, setShielding] = useState(false);
  const shieldTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // タッチ操作用
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const lastTapRef = useRef<number>(0);
  const initialPinchDistanceRef = useRef<number | null>(null);
  const initialScaleRef = useRef<number>(1);
  const swipeStartXRef = useRef<number | null>(null);

  // 2点間の距離を計算
  const getDistance = useCallback((x1: number, y1: number, x2: number, y2: number): number => {
    return Math.hypot(x2 - x1, y2 - y1);
  }, []);

  const resetZoom = useCallback(() => {
    setScale(1);
    setPosition({ x: 0, y: 0 });
  }, []);

  // 画像切り替え時にズームをリセット (切り替える handler の中で行う)
  const handlePrev = useCallback(() => {
    if (scale > 1) return; // ズーム中は無効
    setCurrentIndex((prev) => (prev === 0 ? images.length - 1 : prev - 1));
    resetZoom();
  }, [images.length, scale, resetZoom]);

  const handleNext = useCallback(() => {
    if (scale > 1) return; // ズーム中は無効
    setCurrentIndex((prev) => (prev === images.length - 1 ? 0 : prev + 1));
    resetZoom();
  }, [images.length, scale, resetZoom]);

  // ダブルタップ検出
  const handleDoubleTap = useCallback((x: number, y: number) => {
    if (scale > 1) {
      // ズーム中は元に戻す
      resetZoom();
    } else {
      // ズームイン（2倍）
      setScale(2);
      // タップ位置を中心にズーム
      if (containerRef.current) {
        const rect = containerRef.current.getBoundingClientRect();
        const centerX = rect.width / 2;
        const centerY = rect.height / 2;
        const offsetX = (centerX - x) * 1; // scale - 1
        const offsetY = (centerY - y) * 1;
        setPosition({ x: offsetX, y: offsetY });
      }
    }
  }, [scale, resetZoom]);

  // 初期化 - openがtrueになったときにリセット
  // 前の open を state に持ち、描画の中で比べる (effect の中で setState しない)
  const [prevOpen, setPrevOpen] = useState(open);
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      // 閉じた状態から開いた時のみ初期化
      setCurrentIndex(initialIndex);
      setScale(1);
      setPosition({ x: 0, y: 0 });
      setShielding(false);
    }
  }

  // 覆いの timer を、部品が外れるときに止める
  useEffect(() => {
    return () => {
      if (shieldTimerRef.current) clearTimeout(shieldTimerRef.current);
    };
  }, []);

  // 開いた時刻を覚える (#58)。開く click の描き直しの後に走る (離散の event からの更新の effect は、次の event より前に流れる)
  useEffect(() => {
    openedAtRef.current = open ? performance.now() : null;
  }, [open]);

  // ESCキーで閉じる
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!open) return;
      
      if (e.key === 'Escape') {
        onOpenChange(false);
      } else if (e.key === 'ArrowLeft') {
        handlePrev();
      } else if (e.key === 'ArrowRight') {
        handleNext();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onOpenChange, handlePrev, handleNext]);

  // スクロール無効化
  useEffect(() => {
    if (open) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = '';
    }
    return () => {
      document.body.style.overflow = '';
    };
  }, [open]);

  // タッチ開始
  const handleTouchStart = useCallback((e: React.TouchEvent) => {
    if (e.touches.length === 2) {
      // ピンチ開始
      const t1 = e.touches[0];
      const t2 = e.touches[1];
      initialPinchDistanceRef.current = getDistance(t1.clientX, t1.clientY, t2.clientX, t2.clientY);
      initialScaleRef.current = scale;
      swipeStartXRef.current = null;
    } else if (e.touches.length === 1) {
      const touch = e.touches[0];
      touchStartRef.current = { x: touch.clientX, y: touch.clientY };
      
      // ダブルタップ検出
      const now = Date.now();
      if (now - lastTapRef.current < 300) {
        handleDoubleTap(touch.clientX, touch.clientY);
        lastTapRef.current = 0;
      } else {
        lastTapRef.current = now;
      }

      // スワイプ開始位置を記録（ズーム中でない場合のみ）
      if (scale === 1) {
        swipeStartXRef.current = touch.clientX;
      }

      // ズーム中のドラッグ開始
      if (scale > 1) {
        setIsDragging(true);
      }
    }
  }, [scale, handleDoubleTap, getDistance]);

  // タッチ移動
  const handleTouchMove = useCallback((e: React.TouchEvent) => {
    if (e.touches.length === 2 && initialPinchDistanceRef.current !== null) {
      // ピンチズーム
      const t1 = e.touches[0];
      const t2 = e.touches[1];
      const currentDistance = getDistance(t1.clientX, t1.clientY, t2.clientX, t2.clientY);
      const scaleChange = currentDistance / initialPinchDistanceRef.current;
      const newScale = Math.min(Math.max(initialScaleRef.current * scaleChange, 1), 4);
      setScale(newScale);
      
      // ズームアウトで1になったら位置もリセット
      if (newScale === 1) {
        setPosition({ x: 0, y: 0 });
      }
    } else if (e.touches.length === 1 && touchStartRef.current) {
      const touch = e.touches[0];
      
      if (scale > 1 && isDragging) {
        // ズーム中のパン（ドラッグ）
        const deltaX = touch.clientX - touchStartRef.current.x;
        const deltaY = touch.clientY - touchStartRef.current.y;
        
        setPosition((prev) => ({
          x: prev.x + deltaX,
          y: prev.y + deltaY,
        }));
        
        touchStartRef.current = { x: touch.clientX, y: touch.clientY };
      }
    }
  }, [scale, isDragging, getDistance]);

  // タッチ終了
  const handleTouchEnd = useCallback((e: React.TouchEvent) => {
    // スワイプ検出（ズーム中でない場合のみ）
    if (scale === 1 && swipeStartXRef.current !== null && e.changedTouches.length === 1) {
      const touch = e.changedTouches[0];
      const deltaX = touch.clientX - swipeStartXRef.current;
      const threshold = 50;
      
      if (Math.abs(deltaX) > threshold) {
        if (deltaX > 0) {
          handlePrev();
        } else {
          handleNext();
        }
      }
    }

    initialPinchDistanceRef.current = null;
    touchStartRef.current = null;
    swipeStartXRef.current = null;
    setIsDragging(false);
  }, [scale, handlePrev, handleNext]);

  // タップを始めた時の倍率と画像の矩形と時刻を覚える (#58)。
  // タッチは touchstart の capture で覚える (画像の箱の touchstart がダブルタップで倍率を替える前に走る)。
  // マウスとペンは pointerdown で覚える (タッチの mousedown は touchend の後に来るので使わない)
  const readTapStart = useCallback(() => {
    const img = imgRef.current;
    return {
      scale,
      imageBox: img ? img.getBoundingClientRect() : null,
      naturalWidth: img?.naturalWidth ?? 0,
      naturalHeight: img?.naturalHeight ?? 0,
      at: performance.now(),
    };
  }, [scale]);

  const recordTapStart = useCallback(() => {
    tapStartRef.current = readTapStart();
  }, [readTapStart]);

  const handleTouchStartCapture = useCallback((e: React.TouchEvent) => {
    if (e.touches.length === 1) recordTapStart();
  }, [recordTapStart]);

  const handlePointerDown = useCallback((e: React.PointerEvent) => {
    if (e.pointerType !== 'touch') recordTapStart();
  }, [recordTapStart]);

  // 背景 (見えている画像の外の黒い帯) のクリック・タップで閉じる (#58)
  // 画像の箱は全面を覆うので、クリックの target ではなく、座標と見えている画像の矩形で決める。
  // 倍率と矩形は、タップを始めた時のもので見る (ダブルタップで 1 倍に戻す 2 回目のタップで閉じないように)。
  // ボタンの上と、拡大中と、開いた直後に始まったタップでは閉じない (判定は src/lib/lightboxBackground.ts)
  const handleOverlayClick = useCallback((e: React.MouseEvent) => {
    const target = e.target instanceof Element ? e.target : null;
    const start = tapStartRef.current ?? readTapStart();
    tapStartRef.current = null;
    const openedAt = openedAtRef.current;
    const close = isLightboxBackgroundTap({
      x: e.clientX,
      y: e.clientY,
      imageBox: start.imageBox,
      naturalWidth: start.naturalWidth,
      naturalHeight: start.naturalHeight,
      scaleAtStart: start.scale,
      scaleNow: scale,
      onButton: target?.closest('button') != null,
      msFromOpenToStart: openedAt === null ? Infinity : start.at - openedAt,
    });
    if (close) {
      // 閉じた直後のタップ (ダブルタップの 2 回目など) を、下の詳細のシートに届かせない
      setShielding(true);
      if (shieldTimerRef.current) clearTimeout(shieldTimerRef.current);
      shieldTimerRef.current = setTimeout(() => setShielding(false), BACKGROUND_CLOSE_SHIELD_MS);
      onOpenChange(false);
    }
  }, [scale, onOpenChange, readTapStart]);

  // 拡大表示と覆いの外側の要素は、親 (詳細のシートの中身の space-y-4) が子に付ける下の margin を打ち消す (m-0)。
  // 打ち消さないと、fixed inset-0 の箱が画面の下の 16 px を覆わず、そこのタップが下のシートに届く
  if (!open) {
    // 背景のタップで閉じた直後は、画面を覆ってタップを受け止める (何もしない)。
    // 詳細のシートの中身の DOM の中にあるので、シートの外のタップとしても扱われない
    return shielding ? (
      <div className="fixed inset-0 m-0 z-[100] touch-none" aria-hidden="true" data-lightbox-shield="" />
    ) : null;
  }

  const hasMultipleImages = images.length > 1;

  return (
    <div
      ref={containerRef}
      className="fixed inset-0 m-0 z-[100] bg-black/95 flex items-center justify-center"
      onClick={handleOverlayClick}
      onTouchStartCapture={handleTouchStartCapture}
      onPointerDown={handlePointerDown}
    >
      {/* 閉じるボタン */}
      <Button
        variant="ghost"
        size="icon"
        className="absolute top-4 right-4 z-10 text-white hover:bg-white/20"
        onClick={() => onOpenChange(false)}
      >
        <X size={24} />
      </Button>

      {/* 前へボタン */}
      {hasMultipleImages && scale === 1 && (
        <Button
          variant="ghost"
          size="icon"
          className="absolute left-2 top-1/2 -translate-y-1/2 z-10 text-white hover:bg-white/20"
          onClick={handlePrev}
        >
          <ChevronLeft size={32} />
        </Button>
      )}

      {/* 画像コンテナ */}
      <div
        ref={imageRef}
        className="relative w-full h-full flex items-center justify-center touch-none"
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
      >
        <div
          className="relative w-full h-full transition-transform duration-100"
          style={{
            transform: `scale(${scale}) translate(${position.x / scale}px, ${position.y / scale}px)`,
            willChange: 'transform',
          }}
        >
          <Image
            ref={imgRef}
            src={images[currentIndex]}
            alt={`画像 ${currentIndex + 1}`}
            fill
            className="object-contain pointer-events-none select-none"
            priority
            sizes="100vw"
            draggable={false}
          />
        </div>
      </div>

      {/* 次へボタン */}
      {hasMultipleImages && scale === 1 && (
        <Button
          variant="ghost"
          size="icon"
          className="absolute right-2 top-1/2 -translate-y-1/2 z-10 text-white hover:bg-white/20"
          onClick={handleNext}
        >
          <ChevronRight size={32} />
        </Button>
      )}

      {/* インジケーター */}
      {hasMultipleImages && (
        <div className="absolute bottom-6 left-1/2 -translate-x-1/2 z-10 flex items-center gap-4">
          <div className="rounded-full bg-black/60 px-4 py-2 text-sm text-white">
            {currentIndex + 1} / {images.length}
          </div>
        </div>
      )}

      {/* ズームヒント（初回表示時） */}
      {scale === 1 && (
        <div className="absolute bottom-16 left-1/2 -translate-x-1/2 z-10 text-white/60 text-xs">
          ダブルタップまたはピンチで拡大
        </div>
      )}
    </div>
  );
}
