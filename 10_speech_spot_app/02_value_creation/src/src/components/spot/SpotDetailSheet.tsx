'use client';

import { useState, useRef, useEffect, useCallback, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import Image from 'next/image';
import { Clock, Users, ChevronLeft, ChevronRight, Car, Edit, MapPin, ExternalLink, Share2, Check } from 'lucide-react';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Spot } from '@/types/spot';
import { TIME_SLOTS, RATING_DESCRIPTIONS, CAR_ACCESSIBILITY_OPTIONS } from '@/lib/constants';
import ImageLightbox from './ImageLightbox';
import { DETAIL_SHEET_HEIGHT_VH, DETAIL_SIDEBAR_WIDTH_PX } from '@/lib/spotDetailLayout';
import { COPY_FAILED_MESSAGE, copyBySelection, IDLE_SHARE, shareSpot, shownShare } from '@/lib/spotShare';
import { cn } from '@/lib/utils';

interface SpotDetailSheetProps {
  spot: Spot | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onEdit?: (spot: Spot) => void;
  /** 「編集する」の後、今の値を読み直している間 (ボタンを押せなくする。#44 のレビュー 1 回目の推奨 1) */
  editPending?: boolean;
  /** 形: 'sidebar' は左の横の帯 (画面の幅 768px 以上)、'sheet' は下からのシート (#43。src/lib/spotDetailLayout.ts) */
  layout?: 'sidebar' | 'sheet';
}

// 画像の無いスポットの並び。描くたびに新しい [] を作ると、下の先読みの effect の依存が毎回変わる (#10)
const NO_IMAGES: string[] = [];

// 焦点の止まる所 (Tab で届く要素) を、文書の順で集める。Radix の FocusScope の数え方 (tabIndex が 0 以上で、使えないもの・
// 隠れたものを除く) に合わせる。Radix が body の頭と終わりに置く見えない焦点の受け (data-radix-focus-guard) も除く
// (帯の外へ動かす先にすると、地図の頁に届かない。#43 の PR のレビュー 1 回目の任意 1)
function tabbablesIn(root: HTMLElement): HTMLElement[] {
  const found: HTMLElement[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, {
    acceptNode: (node) => {
      const el = node as HTMLElement & { disabled?: boolean; type?: string };
      if (el.disabled || el.hidden || (el.tagName === 'INPUT' && el.type === 'hidden')) return NodeFilter.FILTER_SKIP;
      if (el.hasAttribute('data-radix-focus-guard')) return NodeFilter.FILTER_SKIP;
      return el.tabIndex >= 0 ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
    },
  });
  while (walker.nextNode()) {
    const el = walker.currentNode as HTMLElement;
    // 自分か祖先が display: none なら箱が無い。visibility: hidden も除く
    if (el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden') found.push(el);
  }
  return found;
}

export default function SpotDetailSheet({
  spot,
  open,
  onOpenChange,
  onEdit,
  editPending = false,
  layout = 'sheet',
}: SpotDetailSheetProps) {
  const isSidebar = layout === 'sidebar';
  const [currentImageIndex, setCurrentImageIndex] = useState(0);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  // 共有のリンクのコピーの結果 (印か、失敗の知らせ。#154)。今の回 (スポットが替わるか閉じるたびに進む) のものだけを出す
  const [shareVisit, setShareVisit] = useState(0);
  const [lastShare, setLastShare] = useState(IDLE_SHARE);
  const share = shownShare(lastShare, shareVisit);
  const shareFailedRef = useRef<HTMLDivElement | null>(null);
  // いちばん新しい押しの番号。回が進んだときも進め、コピーの答えを待っていた前の回の押しを古いものにする
  const sharePressRef = useRef(0);
  useEffect(() => {
    sharePressRef.current += 1;
  }, [shareVisit]);
  const carouselRef = useRef<HTMLDivElement | null>(null);
  // カルーセルの要素。scroll の listener を付ける effect の依存に入れる (#59)。
  // シートの中身は Radix の Portal が 2 回目の描画で出すので、ref だけでは、要素が出たときに effect が走り直さない
  const [carouselEl, setCarouselEl] = useState<HTMLDivElement | null>(null);
  const setCarouselNode = useCallback((node: HTMLDivElement | null) => {
    carouselRef.current = node;
    setCarouselEl(node);
  }, []);
  const [isScrolling, setIsScrolling] = useState(false);

  const images = spot?.images || NO_IMAGES;
  const hasMultipleImages = images.length > 1;

  // Reset image index and share state when spot changes
  // 前の spot の id を state に持ち、描画の中で比べる (effect の中で setState しない)
  // 拡大表示も閉じる。開いたままシートが閉じても、次に開いたスポットで拡大表示が開いたまま出ないように (#57)
  const [prevSpotId, setPrevSpotId] = useState(spot?.id);
  if (spot?.id !== prevSpotId) {
    setPrevSpotId(spot?.id);
    setCurrentImageIndex(0);
    setShareVisit(shareVisit + 1);
    setLightboxOpen(false);
  }

  // シートが閉じたら、拡大表示も閉じ (#57)、共有の印と知らせも消す (#154)
  const [prevOpen, setPrevOpen] = useState(open);
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (!open) {
      setLightboxOpen(false);
      setShareVisit(shareVisit + 1);
    }
  }

  // 拡大表示を開いているときの ESC は、拡大表示だけを閉じ、シートは閉じない (#57)。
  // シートの ESC は Radix が document の capture で受け、拡大表示の window の listener より先に走る。
  // Radix はこの handler を呼んだ後に defaultPrevented を見て、立っていればシートを閉じない。
  // 拡大表示を開いていないときは何もしない (今までどおりシートが閉じる)
  const handleSheetEscapeKeyDown = useCallback(
    (event: KeyboardEvent) => {
      if (!lightboxOpen) return;
      event.preventDefault();
      setLightboxOpen(false);
    },
    [lightboxOpen],
  );

  // 左の帯の間は、Tab で帯の外 (地図の頁) へ出られるようにする (#43 の PR のレビュー 1 回目の任意 1)。
  // Radix の Dialog は modal={false} でも焦点の囲み (FocusScope) を loop で持ち、帯の端から帯の頭へ戻す。
  // そこで、帯の端 (Tab なら最後、Shift+Tab なら最初の焦点の止まる所) で受けたら、帯の外の焦点の止まる所
  // (Tab なら地図の頁の頭、Shift+Tab なら頁の終わり) へ自分で動かす。この handler は FocusScope の handler より先に走り
  // (Radix の Slot は子の handler を先に呼ぶ)、FocusScope は動かした後の焦点を見て何もしない。
  // 下からのシート (modal) と、画像の拡大を開いている間は、今のまま中を回す
  const handleSidebarKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (!isSidebar || lightboxOpen) return;
      if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) return;
      const panel = event.currentTarget;
      const inside = tabbablesIn(panel);
      if (inside.length === 0) return;
      const edge = event.shiftKey ? inside[0] : inside[inside.length - 1];
      if (document.activeElement !== edge) return;
      const outside = tabbablesIn(document.body).filter((el) => !panel.contains(el));
      const target = event.shiftKey ? outside[outside.length - 1] : outside[0];
      if (!target) return;
      event.preventDefault();
      target.focus();
    },
    [isSidebar, lightboxOpen],
  );

  // カルーセルのスクロール位置を先頭に戻す (DOM の操作なので effect に残す)
  useEffect(() => {
    if (carouselRef.current) {
      carouselRef.current.scrollLeft = 0;
    }
  }, [spot?.id]);

  // 共有URLを生成
  const getShareUrl = useCallback(() => {
    if (!spot) return '';
    const url = new URL(window.location.origin);
    url.searchParams.set('spot', spot.id);
    return url.toString();
  }, [spot]);

  // URLをクリップボードにコピー。できなければ知らせとリンクを出す (流れは src/lib/spotShare.ts。#154)
  const handleShare = useCallback(
    async (button: HTMLButtonElement) => {
      if (!spot) return;
      await shareSpot(shareVisit, getShareUrl(), {
        writeText: (text) => navigator.clipboard.writeText(text),
        copyBySelection: (text) => copyBySelection(text, button.parentElement ?? document.body),
        latestPress: sharePressRef,
        update: setLastShare,
      });
    },
    [spot, shareVisit, getShareUrl],
  );

  // 失敗の知らせが、シートの下の端に隠れていれば、見える所まで寄せる (#154)
  useEffect(() => {
    if (share.kind === 'failed') shareFailedRef.current?.scrollIntoView({ block: 'nearest' });
  }, [share]);

  // Preload adjacent images
  useEffect(() => {
    if (images.length <= 1) return;

    const preloadIndices = [
      (currentImageIndex - 1 + images.length) % images.length,
      (currentImageIndex + 1) % images.length,
    ];

    preloadIndices.forEach((index) => {
      const img = new window.Image();
      img.src = images[index];
    });
  }, [currentImageIndex, images]);

  const handlePrevImage = useCallback(() => {
    const newIndex = currentImageIndex === 0 ? images.length - 1 : currentImageIndex - 1;
    setCurrentImageIndex(newIndex);
    if (carouselRef.current) {
      const scrollWidth = carouselRef.current.clientWidth;
      carouselRef.current.scrollTo({ left: newIndex * scrollWidth, behavior: 'smooth' });
    }
  }, [currentImageIndex, images.length]);

  const handleNextImage = useCallback(() => {
    const newIndex = currentImageIndex === images.length - 1 ? 0 : currentImageIndex + 1;
    setCurrentImageIndex(newIndex);
    if (carouselRef.current) {
      const scrollWidth = carouselRef.current.clientWidth;
      carouselRef.current.scrollTo({ left: newIndex * scrollWidth, behavior: 'smooth' });
    }
  }, [currentImageIndex, images.length]);

  // Handle scroll events to update current index
  const handleScroll = useCallback(() => {
    if (!carouselRef.current || isScrolling) return;

    const scrollLeft = carouselRef.current.scrollLeft;
    const scrollWidth = carouselRef.current.clientWidth;
    const newIndex = Math.round(scrollLeft / scrollWidth);

    if (newIndex !== currentImageIndex && newIndex >= 0 && newIndex < images.length) {
      setCurrentImageIndex(newIndex);
    }
  }, [currentImageIndex, images.length, isScrolling]);

  // Snap to nearest image after scroll ends
  const handleScrollEnd = useCallback(() => {
    if (!carouselRef.current) return;

    const scrollLeft = carouselRef.current.scrollLeft;
    const scrollWidth = carouselRef.current.clientWidth;
    const newIndex = Math.round(scrollLeft / scrollWidth);

    setCurrentImageIndex(newIndex);
    setIsScrolling(false);
  }, []);

  // 指で送ったときに位置の表示 (i / n) を追わせる listener。要素が出たときにも付ける (#59)
  useEffect(() => {
    const carousel = carouselEl;
    if (!carousel) return;

    let scrollTimeout: NodeJS.Timeout;

    const onScroll = () => {
      setIsScrolling(true);
      handleScroll();

      clearTimeout(scrollTimeout);
      scrollTimeout = setTimeout(handleScrollEnd, 150);
    };

    carousel.addEventListener('scroll', onScroll, { passive: true });

    return () => {
      carousel.removeEventListener('scroll', onScroll);
      clearTimeout(scrollTimeout);
    };
  }, [carouselEl, handleScroll, handleScrollEnd]);

  if (!spot) return null;

  const getRatingLabel = (rating: number): string => {
    return RATING_DESCRIPTIONS[rating.toString()] || `Lv ${rating}`;
  };

  const getBestTimeLabels = (bestTime: number[] | null): string[] => {
    if (!bestTime || bestTime.length === 0) return [];
    return bestTime
      .map((id) => TIME_SLOTS.find((slot) => slot.id === id)?.label)
      .filter((label): label is NonNullable<typeof label> => !!label) as string[];
  };

  const getCarAccessibilityLabel = (value: string): string => {
    const option = CAR_ACCESSIBILITY_OPTIONS.find((opt) => opt.value === value);
    return option?.label || value;
  };

  const getRatingBadgeColor = (rating: number): string => {
    if (rating >= 8) return 'bg-red-500 hover:bg-red-600';
    if (rating >= 5) return 'bg-blue-500 hover:bg-blue-600';
    return 'bg-zinc-400 hover:bg-zinc-500';
  };

  // Google Street Viewのリンクを生成
  const getGoogleStreetViewUrl = (lat: number, lng: number): string => {
    return `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${lat},${lng}`;
  };

  // Google Mapsのリンクを生成
  const getGoogleMapsUrl = (lat: number, lng: number): string => {
    return `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;
  };

  return (
    // 左の帯は modal にしない (#43): 地図を暗くせず、開いたまま地図を動かせ、ほかのマーカーを押せる。
    // 地図の空いた所を押しても閉じない (外の押しを受けない。MO の選び)。閉じるのは右上の ✕ と Esc
    <Sheet open={open} onOpenChange={onOpenChange} modal={!isSidebar}>
      <SheetContent
        side={isSidebar ? 'left' : 'bottom'}
        // 動きを減らす設定 (prefers-reduced-motion) では、滑り込みを止める (#43 の計画の P4)
        className={cn('overflow-y-auto motion-reduce:animate-none!', isSidebar ? 'sm:max-w-none' : 'rounded-t-xl')}
        // 帯の幅とシートの高さは、地図の寄せ (MapView の padding) と同じ値から (#44・#43)
        style={isSidebar ? { width: DETAIL_SIDEBAR_WIDTH_PX } : { height: `${DETAIL_SHEET_HEIGHT_VH}vh` }}
        showCloseButton={isSidebar}
        onInteractOutside={isSidebar ? (event) => event.preventDefault() : undefined}
        onEscapeKeyDown={handleSheetEscapeKeyDown}
        onKeyDown={handleSidebarKeyDown}
      >
        <SheetHeader className={cn('text-left', isSidebar && 'pr-12')}>
          <div className="flex items-center justify-between">
            <SheetTitle className="text-xl">{spot.title}</SheetTitle>
            <Badge className={`${getRatingBadgeColor(spot.rating)} text-white`}>Lv {spot.rating}</Badge>
          </div>
          <SheetDescription className="text-sm text-zinc-500">{getRatingLabel(spot.rating)}</SheetDescription>
        </SheetHeader>

        <div className="mt-4 space-y-4 px-4 pb-6">
          {/* 選挙カー */}
          <div className="flex items-center gap-2">
            <Car size={16} className="text-zinc-500" />
            <span className="text-sm text-zinc-600">選挙カー:</span>
            <Badge variant="outline">{getCarAccessibilityLabel(spot.car_accessibility)}</Badge>
          </div>

          {/* 聴衆属性 */}
          {spot.audience_attributes && spot.audience_attributes.length > 0 && (
            <div className="flex items-center gap-2">
              <Users size={16} className="text-zinc-500" />
              <div className="flex flex-wrap gap-1">
                {spot.audience_attributes.map((attr) => (
                  <Badge key={attr} variant="outline">
                    {attr}
                  </Badge>
                ))}
              </div>
            </div>
          )}

          {/* おすすめ時間帯 */}
          {spot.best_time && spot.best_time.length > 0 && (
            <div className="flex items-center gap-2">
              <Clock size={16} className="text-zinc-500" />
              <div className="flex flex-wrap gap-1">
                {getBestTimeLabels(spot.best_time).map((time) => (
                  <Badge key={time} variant="secondary">
                    {time}
                  </Badge>
                ))}
              </div>
            </div>
          )}

          {/* 説明 */}
          {spot.description && (
            <div className="rounded-lg bg-zinc-50 p-3">
              <p className="whitespace-pre-wrap text-sm text-zinc-700">{spot.description}</p>
            </div>
          )}

          {/* 画像カルーセル */}
          {images.length > 0 && (
            <div className="relative w-full overflow-hidden rounded-lg bg-zinc-900">
              {/* スクロール可能なカルーセルコンテナ */}
              <div
                ref={setCarouselNode}
                className="flex aspect-video w-full snap-x snap-mandatory overflow-x-auto scrollbar-hide"
                style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}
              >
                {images.map((imageUrl, index) => (
                  <div
                    key={imageUrl}
                    className="relative aspect-video w-full flex-shrink-0 snap-center cursor-pointer"
                    onClick={() => {
                      setCurrentImageIndex(index);
                      setLightboxOpen(true);
                    }}
                  >
                    <Image
                      src={imageUrl}
                      alt={`${spot.title} - 画像 ${index + 1}`}
                      fill
                      className="object-contain"
                      priority={index === 0 || index === currentImageIndex}
                    />
                  </div>
                ))}
              </div>

              {hasMultipleImages && (
                <>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="absolute left-2 top-1/2 -translate-y-1/2 bg-black/50 text-white hover:bg-black/70"
                    onClick={handlePrevImage}
                  >
                    <ChevronLeft size={20} />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="absolute right-2 top-1/2 -translate-y-1/2 bg-black/50 text-white hover:bg-black/70"
                    onClick={handleNextImage}
                  >
                    <ChevronRight size={20} />
                  </Button>
                  <div className="absolute bottom-2 left-1/2 -translate-x-1/2 rounded-full bg-black/50 px-2 py-1 text-xs text-white">
                    {currentImageIndex + 1} / {images.length}
                  </div>
                </>
              )}
            </div>
          )}

          {/* 画像ライトボックス */}
          <ImageLightbox
            images={images}
            initialIndex={currentImageIndex}
            open={lightboxOpen}
            onOpenChange={setLightboxOpen}
          />

          {/* 外部リンク */}
          <div className="flex gap-2">
            <a
              href={getGoogleStreetViewUrl(spot.lat, spot.lng)}
              target="_blank"
              rel="noopener noreferrer"
              className="flex-1"
            >
              <Button variant="outline" className="w-full text-sm">
                <MapPin size={14} className="mr-1.5" />
                Street View
                <ExternalLink size={12} className="ml-1" />
              </Button>
            </a>
            <a href={getGoogleMapsUrl(spot.lat, spot.lng)} target="_blank" rel="noopener noreferrer" className="flex-1">
              <Button variant="outline" className="w-full text-sm">
                <MapPin size={14} className="mr-1.5" />
                Google Maps
                <ExternalLink size={12} className="ml-1" />
              </Button>
            </a>
          </div>

          {/* 共有ボタン。handleShare は、コピーの失敗を中で受けて知らせを出す (投げない) ので、待たない (#10・#154) */}
          <Button variant="outline" className="w-full" onClick={(event) => void handleShare(event.currentTarget)}>
            {share.kind === 'copied' ? (
              <>
                <Check size={16} className="mr-2 text-green-500" />
                コピーしました！
              </>
            ) : (
              <>
                <Share2 size={16} className="mr-2" />
                このスポットを共有
              </>
            )}
          </Button>

          {/* コピーできなかった知らせと、手でコピーするためのリンク (#154)。読み上げるのは文言だけで、続けて失敗したら読み直させる。
              リンクは、1 回の押しでも、Tab で届いても、全部が選ばれる */}
          {share.kind === 'failed' && (
            <div ref={shareFailedRef} className="scroll-mb-4 rounded-lg bg-red-50 p-3 text-sm text-red-600">
              <p key={share.attempt} role="alert">
                {COPY_FAILED_MESSAGE}
              </p>
              <p
                tabIndex={0}
                onFocus={(event) => window.getSelection()?.selectAllChildren(event.currentTarget)}
                className="mt-2 rounded-md border bg-white p-2 break-all text-zinc-700 outline-none select-all focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
              >
                {share.url}
              </p>
            </div>
          )}

          {/* メタ情報 */}
          <div className="border-t pt-4 text-xs text-zinc-400 space-y-1">
            <p>
              ID: <span className="font-mono select-all">{spot.id}</span>
            </p>
            <p>登録日: {new Date(spot.created_at).toLocaleDateString('ja-JP')}</p>
            <p>
              座標: {spot.lat.toFixed(6)}, {spot.lng.toFixed(6)}
            </p>
          </div>

          {/* 編集ボタン */}
          {onEdit && (
            <div className="border-t pt-4">
              <Button variant="outline" className="w-full" disabled={editPending} onClick={() => onEdit(spot)}>
                <Edit size={16} className="mr-2" />
                編集する
              </Button>
            </div>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
