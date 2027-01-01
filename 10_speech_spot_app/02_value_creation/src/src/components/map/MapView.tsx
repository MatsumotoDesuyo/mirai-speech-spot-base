'use client';

import { useEffect, useState, useCallback, useRef, useSyncExternalStore } from 'react';
import Map, { Marker, NavigationControl } from 'react-map-gl/mapbox';
import type { MapRef, ViewStateChangeEvent, MarkerEvent } from 'react-map-gl/mapbox';
import type { Map as MapboxMap, MapMouseEvent } from 'mapbox-gl';
import { MapPin, Locate, X, Check } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { MAP_DEFAULTS, getPinColor } from '@/lib/constants';
import { createSpotHint, readMousePrimary, serverMousePrimary, subscribeMousePrimary } from '@/lib/createSpotHint';
import { Spot } from '@/types/spot';
import SpotDetailSheet from '@/components/spot/SpotDetailSheet';
import SpotFormSheet from '@/components/spot/SpotFormSheet';
import {
  createSpotListLoader,
  INITIAL_SPOT_LIST_NOTICE,
  SPOT_LIST_FAILED_MESSAGE,
  SPOT_LIST_RETRY_LABEL,
  type SpotListAnswer,
} from '@/lib/spotListLoader';
import {
  DETAIL_SIDEBAR_WIDTH_PX,
  detailCover,
  detailPadding,
  readSidebarLayout,
  serverSidebarLayout,
  spotFocusOptions,
  spotRecenterOptions,
  subscribeSidebarLayout,
} from '@/lib/spotDetailLayout';
import 'mapbox-gl/dist/mapbox-gl.css';

const MAPBOX_TOKEN = process.env.NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN;
const LONG_PRESS_DURATION = 500; // ミリ秒
const FLY_TO_DURATION = 1500; // flyToアニメーションの時間（ミリ秒）

// スポット一覧を、サーバーの API (GET /api/spots) から読む (#73。ブラウザは DB を直に読まない)。
// 中身は前にブラウザが DB に投げていた問い合わせと同じ (全列、created_at の新しい順)。
// 失敗 (通信・200 でない応答・壊れた JSON) は、投げずに error で返す。下の読み込みの流れ (spotList) と openEditorWithLatest が待つのは
// これだけで、読めなければ console に出して前の一覧のまま進むので、呼ぶ所は void で待たない (#10)。
// 読めなかったことを利用者に知らせるのは、読み込みの流れ (src/lib/spotListLoader.ts。#153)
async function fetchSpotList(signal?: AbortSignal): Promise<SpotListAnswer> {
  try {
    const res = await fetch('/api/spots', { cache: 'no-store', signal });
    if (!res.ok) {
      return { data: null, error: { status: res.status } };
    }
    return { data: (await res.json()) as Spot[], error: null };
  } catch (err) {
    return { data: null, error: { message: err instanceof Error ? err.message : String(err) } };
  }
}

// 詳しい表示が、今の形 (幅 768px 以上は左の帯、それより狭ければ下からのシート。#43) で覆う所を、地図の padding にする
function detailPaddingFor(map: MapboxMap) {
  const container = map.getContainer();
  return detailPadding(
    { width: container.clientWidth, height: container.clientHeight },
    detailCover(readSidebarLayout(), window.innerHeight),
  );
}

// スポットへ地図を寄せる (#44)。ピンの先を、詳しい表示に覆われていない所の中央に置く。
// 縮尺・時間・padding の決めと、offset を使わない理由は src/lib/spotDetailLayout.ts
function focusSpot(map: MapboxMap, spot: { lat: number; lng: number }) {
  map.flyTo(spotFocusOptions(spot, detailPaddingFor(map)));
}

interface MapViewProps {
  initialSpotId?: string | null;
}

export default function MapView({ initialSpotId }: MapViewProps) {
  const mapRef = useRef<MapRef>(null);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const touchStartPosRef = useRef<{ x: number; y: number } | null>(null);
  const hasInitializedLocationRef = useRef(false); // 位置情報初期化済みフラグ
  const pendingFlyToRef = useRef<{ lat: number; lng: number } | null>(null); // マップ読み込み後に寄せるスポットの座標
  // 地図の load が来たか。load は 1 回しか来ないので、来た後に届いた共有 URL の一覧は、絵の読み込み中 (isStyleLoaded が偽) でも
  // その場で寄せる (保留にすると使う所が無く、寄らなかった。#44 の PR のレビュー 1 回目の範囲の外)
  const mapLoadedRef = useRef(false);
  // 共有 URL (?spot=) のスポットは、頁を開いた時だけ読む (#44)。マーカーを押すと URL の ?spot= を書き換え、
  // Next はそれを useSearchParams に伝えて initialSpotId が替わるが、一覧の読み直しと寄せは走らせない
  const initialSpotIdRef = useRef(initialSpotId);
  const [spots, setSpots] = useState<Spot[]>([]);
  // 一覧を読めなかったことの知らせと、読み込みの流れ (#153。src/lib/spotListLoader.ts)
  const [spotListNotice, setSpotListNotice] = useState(INITIAL_SPOT_LIST_NOTICE);
  const [spotList] = useState(() =>
    createSpotListLoader({
      fetchList: () => fetchSpotList(),
      setSpots,
      updateNotice: (patch) => setSpotListNotice((prev) => ({ ...prev, ...patch })),
    }),
  );
  const [selectedSpot, setSelectedSpot] = useState<Spot | null>(null);
  const [isDetailOpen, setIsDetailOpen] = useState(false);
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingSpot, setEditingSpot] = useState<Spot | null>(null);
  // 「編集する」の読み直しを待っている間 (ボタンを押せなくする。#44 のレビュー 1 回目の推奨 1)
  const [isEditLoading, setIsEditLoading] = useState(false);
  // 待っている読み直しの取り消しの手。詳しい表示を閉じた時とマーカーを押した時に取り消す (#44 のレビュー 2 回目の推奨 1・任意 1)。
  // 取り消した読み直しの答えでは、編集の画面を開かない (閉じてから同じスポットを開き直しても開かない)
  const editRequestRef = useRef<AbortController | null>(null);
  const [newSpotLocation, setNewSpotLocation] = useState<{ lat: number; lng: number } | null>(null);
  const [userLocation, setUserLocation] = useState<{ lat: number; lng: number } | null>(null);
  const [viewState, setViewState] = useState({
    longitude: MAP_DEFAULTS.lng,
    latitude: MAP_DEFAULTS.lat,
    zoom: MAP_DEFAULTS.zoom,
  });

  // 位置調整モード
  const [isAdjustingPosition, setIsAdjustingPosition] = useState(false);
  const [positionAdjustOrigin, setPositionAdjustOrigin] = useState<{ lat: number; lng: number } | null>(null);
  const [adjustedLocationForForm, setAdjustedLocationForForm] = useState<{ lat: number; lng: number } | null>(null);
  const viewStateRef = useRef(viewState);

  // 下の案内の帯の文を、端末の主の入力 (マウスか、touch か) で出し分ける。入力が替われば追う (#27。src/lib/createSpotHint.ts)
  const isMousePrimary = useSyncExternalStore(subscribeMousePrimary, readMousePrimary, serverMousePrimary);
  // 詳しい表示の形。画面の幅が 768px 以上なら左の帯、それより狭ければ下からのシート。幅が替われば追う (#43。src/lib/spotDetailLayout.ts)
  const isSidebar = useSyncExternalStore(subscribeSidebarLayout, readSidebarLayout, serverSidebarLayout);
  // 詳しい表示に出ているスポット (閉じていれば null)。幅の境を越えた時の寄せ直しで読む
  const openSpotRef = useRef<Spot | null>(null);

  useEffect(() => {
    openSpotRef.current = isDetailOpen ? selectedSpot : null;
  }, [isDetailOpen, selectedSpot]);

  // 幅の境を越えて形 (左の帯 ⇄ 下からのシート) が替わったら、開いているスポットを、新しい形の見える所の中央へ寄せ直す (#43)。
  // 地図の大きさを読み直してから jumpTo (easeTo の duration: 0 は controlled の形で効かない。src/lib/spotDetailLayout.ts)
  useEffect(() => {
    const map = mapRef.current?.getMap();
    const spot = openSpotRef.current;
    if (!map || !spot) return;
    map.resize();
    map.jumpTo(spotRecenterOptions(spot, detailPaddingFor(map)));
  }, [isSidebar]);

  // viewStateRefを最新に保つ
  useEffect(() => {
    viewStateRef.current = viewState;
  }, [viewState]);

  // URLのspotパラメータを更新（ページリロードなし）
  const updateUrlSpotParam = useCallback((spotId: string | null) => {
    const url = new URL(window.location.href);
    if (spotId) {
      url.searchParams.set('spot', spotId);
    } else {
      url.searchParams.delete('spot');
    }
    window.history.replaceState({}, '', url.toString());
  }, []);

  // 共有 URL のスポットを、一覧を読めた時に自動で選んで寄せる (頁を開いた時と、「もう一度読み込む」で読めた時。#153)
  const openSharedSpot = useCallback((targetSpot: Spot) => {
    setSelectedSpot(targetSpot);
    setIsDetailOpen(true);
    // マップが読み込まれた後にアニメーションで寄せるため、座標を保持
    const flyToTarget = { lat: targetSpot.lat, lng: targetSpot.lng };
    pendingFlyToRef.current = flyToTarget;

    // マップが既に読み込まれている場合は即座に寄せる
    const map = mapRef.current?.getMap();
    if (map && (mapLoadedRef.current || map.isStyleLoaded())) {
      focusSpot(map, flyToTarget);
      pendingFlyToRef.current = null;
    }
  }, []);

  // 頁を開いた時に一覧を読む。離れたら、まだ届いていない答えを捨てる
  useEffect(() => spotList.start(initialSpotIdRef.current, openSharedSpot), [spotList, openSharedSpot]);

  // 初回起動時に位置情報が許可されていれば現在地に移動
  // ただし、initialSpotIdが指定されている場合はスキップ（スポット位置を優先）
  // 一度初期化したら再実行しない（スポット詳細を閉じた時の再トリガー防止）
  useEffect(() => {
    // 既に初期化済みならスキップ
    if (hasInitializedLocationRef.current) return;

    if (!navigator.geolocation) {
      hasInitializedLocationRef.current = true;
      return;
    }

    // スポットURLの場合は位置情報移動をスキップし、初期化済みとマーク
    if (initialSpotId) {
      hasInitializedLocationRef.current = true;
      return;
    }

    // 位置情報の許可状態を確認
    navigator.permissions
      ?.query({ name: 'geolocation' })
      .then((result) => {
        if (result.state === 'granted' && !hasInitializedLocationRef.current) {
          hasInitializedLocationRef.current = true;
          // 既に許可されている場合は自動的に現在地を取得
          navigator.geolocation.getCurrentPosition(
            (position) => {
              const { latitude, longitude } = position.coords;
              setUserLocation({ lat: latitude, lng: longitude });
              setViewState((prev) => ({
                ...prev,
                latitude,
                longitude,
                zoom: 16,
              }));
            },
            (error) => {
              console.error('Geolocation error:', error);
            },
            { enableHighAccuracy: true, timeout: 5000 },
          );
        } else {
          hasInitializedLocationRef.current = true;
        }
      })
      .catch(() => {
        // permissions APIがサポートされていない場合は何もしない
        hasInitializedLocationRef.current = true;
      });
  }, [initialSpotId]);

  // 現在地に移動
  const handleGeolocate = useCallback(() => {
    if (!navigator.geolocation) {
      alert('お使いのブラウザでは位置情報が使用できません');
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (position) => {
        const { latitude, longitude } = position.coords;
        setUserLocation({ lat: latitude, lng: longitude });
        setViewState((prev) => ({
          ...prev,
          latitude,
          longitude,
          zoom: 16,
        }));
      },
      (error) => {
        console.error('Geolocation error:', error);
        alert('位置情報の取得に失敗しました。位置情報の許可を確認してください。');
      },
      { enableHighAccuracy: true },
    );
  }, []);

  // 「編集する」の読み直しを待っていれば取り消し、ボタンを押せる形に戻す (#44 のレビュー 2 回目の推奨 1・任意 1)
  const cancelEditRequest = useCallback(() => {
    editRequestRef.current?.abort();
    editRequestRef.current = null;
    setIsEditLoading(false);
  }, []);

  // 右クリック・長押しで新規登録を開くときは、詳しい表示を閉じる (#43)。左の帯は地図を覆わないので、開いたまま地図の右クリック・長押しが
  // 届く (下からのシートでは覆いが止めていた)。詳しい表示と投稿の画面を重ねない
  // URL の ?spot= もここで消えるので、共有 URL の続き (「もう一度読み込む」で、そのスポットを開く) もやめる (#153)
  const closeDetailForForm = useCallback(() => {
    cancelEditRequest();
    spotList.dropShared();
    setIsDetailOpen(false);
    setSelectedSpot(null);
    updateUrlSpotParam(null);
  }, [cancelEditRequest, spotList, updateUrlSpotParam]);

  // ピンクリック
  const handleMarkerClick = (spot: Spot) => {
    cancelEditRequest();
    setSelectedSpot(spot);
    setIsDetailOpen(true);
    updateUrlSpotParam(spot.id);
    // 押したスポットへ寄せる (#44)。前は、URL の書き換えで上の一覧の effect が走り直し、一覧を読み直してから
    // 画面の中央 (詳しい表示の下) へ飛んでいた
    const map = mapRef.current?.getMap();
    if (map) focusSpot(map, spot);
  };

  // マップ長押し（デスクトップ右クリック対応）
  const handleMapLongPress = useCallback(
    (e: MapMouseEvent) => {
      if (isAdjustingPosition) return;
      closeDetailForForm();
      setNewSpotLocation({ lat: e.lngLat.lat, lng: e.lngLat.lng });
      setEditingSpot(null); // 新規モード
      setAdjustedLocationForForm(null);
      setIsFormOpen(true);
    },
    [isAdjustingPosition, closeDetailForForm],
  );

  // タッチ開始（モバイル長押し対応）
  const handleTouchStart = useCallback(
    (e: React.TouchEvent) => {
      if (isAdjustingPosition) return;
      if (e.touches.length !== 1) return; // シングルタッチのみ
      // 地図の頁の DOM の中で始まった触れだけを数える。投稿・編集の画面や詳細の画面 (Portal で body の下に出る) の中の触れも、
      // React の木をたどってここに届くので、数えると、その画面の上の長押しで新規登録が開き、書いた中身が問わずに消える (#130 の PR #132 のレビュー 1 回目の必須 1)
      if (!(e.target instanceof Node) || !e.currentTarget.contains(e.target)) return;

      const touch = e.touches[0];
      touchStartPosRef.current = { x: touch.clientX, y: touch.clientY };

      longPressTimerRef.current = setTimeout(() => {
        // 長押し検出時、マップの座標を取得
        const map = mapRef.current?.getMap();
        if (map && touchStartPosRef.current) {
          const point = map.unproject([touchStartPosRef.current.x, touchStartPosRef.current.y]);
          closeDetailForForm();
          setNewSpotLocation({ lat: point.lat, lng: point.lng });
          setEditingSpot(null);
          setAdjustedLocationForForm(null);
          setIsFormOpen(true);
          // バイブレーションフィードバック（対応デバイスのみ）
          if (navigator.vibrate) {
            navigator.vibrate(50);
          }
        }
        longPressTimerRef.current = null;
      }, LONG_PRESS_DURATION);
    },
    [isAdjustingPosition, closeDetailForForm],
  );

  // タッチ移動（移動したら長押しキャンセル）
  const handleTouchMove = useCallback((e: React.TouchEvent) => {
    if (!touchStartPosRef.current || !longPressTimerRef.current) return;

    const touch = e.touches[0];
    const dx = touch.clientX - touchStartPosRef.current.x;
    const dy = touch.clientY - touchStartPosRef.current.y;
    const distance = Math.sqrt(dx * dx + dy * dy);

    // 10px以上動いたらキャンセル
    if (distance > 10) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  }, []);

  // タッチ終了
  const handleTouchEnd = useCallback(() => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    touchStartPosRef.current = null;
  }, []);

  // 編集ボタンクリック
  // 編集の初めの値は、「編集する」を押した時に一覧を読み直した、そのスポットの今の値にする (#44 のレビュー 1 回目の推奨 1)。
  // ピンを押しても一覧を読み直さないので、詳しい表示の値は、頁を開いた時か前に閉じた時のものでありうる。保存は全部の項目を
  // 上書きするので、古い値で編集を始めると、その間のほかの人の変更を黙って戻しうる。読み直しでは地図を寄せない。
  // 読み直しに失敗したとき・一覧に無いとき (消された) は、詳しい表示の値で開く (前の、押した時の読み直しに失敗したときと同じ)。
  // この失敗は知らせない (編集の画面を閉じた後にまた読み直し、そこで失敗すれば知らせる)。読めた一覧は、ほかの読み込みと同じ番号で当てる (#153)
  const openEditorWithLatest = async (spot: Spot) => {
    if (editRequestRef.current) return;
    const request = new AbortController();
    editRequestRef.current = request;
    setIsEditLoading(true);
    const applyList = spotList.beginQuiet();
    const { data, error } = await fetchSpotList(request.signal);
    // 待つ間に詳しい表示を閉じたか、マーカーを押したとき (取り消した) は、編集の画面を開かない
    if (editRequestRef.current !== request) return;
    editRequestRef.current = null;
    setIsEditLoading(false);
    if (error || !data) {
      console.error('Error fetching spots:', JSON.stringify(error, null, 2));
    } else {
      applyList(data);
    }
    setIsDetailOpen(false);
    setSelectedSpot(null);
    setEditingSpot(data?.find((s) => s.id === spot.id) ?? spot);
    setNewSpotLocation(null);
    setAdjustedLocationForForm(null);
    setIsFormOpen(true);
  };
  const handleEditSpot = (spot: Spot) => {
    // 待つ所 (fetchSpotList) は投げず、読めなければ手元の値で開くので、待たない (#10)
    void openEditorWithLatest(spot);
  };

  // 位置調整モード開始（SpotFormSheetからのコールバック）
  const handleRequestPositionAdjust = useCallback((currentLocation: { lat: number; lng: number }) => {
    setPositionAdjustOrigin(currentLocation);
    setIsAdjustingPosition(true);
    setIsFormOpen(false);

    const map = mapRef.current?.getMap();
    if (map) {
      map.flyTo({
        center: [currentLocation.lng, currentLocation.lat],
        zoom: Math.max(viewStateRef.current.zoom, 16),
        duration: FLY_TO_DURATION,
      });
    }
  }, []);

  // 位置調整確定
  const handlePositionAdjustConfirm = () => {
    const vs = viewStateRef.current;
    const newLocation = { lat: vs.latitude, lng: vs.longitude };
    setAdjustedLocationForForm(newLocation);
    setIsAdjustingPosition(false);
    setPositionAdjustOrigin(null);
    setIsFormOpen(true);

    const map = mapRef.current?.getMap();
    if (map) {
      map.flyTo({
        center: [newLocation.lng, newLocation.lat],
        duration: 500,
      });
    }
  };

  // 位置調整キャンセル
  const handlePositionAdjustCancel = () => {
    const origin = positionAdjustOrigin;
    setIsAdjustingPosition(false);
    setPositionAdjustOrigin(null);
    setIsFormOpen(true);

    if (origin) {
      const map = mapRef.current?.getMap();
      if (map) {
        map.flyTo({
          center: [origin.lng, origin.lat],
          duration: FLY_TO_DURATION,
        });
      }
    }
  };

  // 投稿・編集完了後
  const handleSpotCreated = () => {
    setIsFormOpen(false);
    setNewSpotLocation(null);
    setEditingSpot(null);
    setAdjustedLocationForForm(null);
    void spotList.refresh();
  };

  // 詳細シート閉じた後のリフレッシュ。見て閉じただけなので、読めなくても知らせない (#153)
  const handleDetailClose = () => {
    cancelEditRequest();
    setIsDetailOpen(false);
    setSelectedSpot(null);
    updateUrlSpotParam(null);
    void spotList.refresh({ quiet: true });
  };

  // 日本語ラベルを設定する関数
  const setJapaneseLabels = useCallback((map: MapboxMap) => {
    const style = map.getStyle();
    if (!style?.layers) return;

    style.layers.forEach((layer) => {
      if (layer.type === 'symbol' && layer.layout?.['text-field']) {
        map.setLayoutProperty(layer.id, 'text-field', ['coalesce', ['get', 'name_ja'], ['get', 'name']]);
      }
    });
  }, []);

  // 日本語化が実行されたかどうかのフラグ
  const japaneseLabelsAppliedRef = useRef(false);

  // Map ref のコールバック - マップインスタンスが利用可能になったら呼ばれる
  const handleMapRef = useCallback(
    (ref: MapRef | null) => {
      if (!ref) return;

      // mapRef を更新
      (mapRef as React.MutableRefObject<MapRef | null>).current = ref;

      const map = ref.getMap();
      if (!map) return;

      // スタイル読み込み完了時のハンドラ
      const handleStyleLoad = () => {
        setJapaneseLabels(map);
        japaneseLabelsAppliedRef.current = true;
      };

      // マップ読み込み完了時のハンドラ
      const handleLoad = () => {
        mapLoadedRef.current = true;
        setJapaneseLabels(map);
        japaneseLabelsAppliedRef.current = true;

        // 保留中の寄せがあれば実行
        if (pendingFlyToRef.current) {
          focusSpot(map, pendingFlyToRef.current);
          pendingFlyToRef.current = null;
        }
      };

      // idleイベント（マップが完全にレンダリング完了した時）
      const handleIdle = () => {
        if (!japaneseLabelsAppliedRef.current) {
          setJapaneseLabels(map);
          japaneseLabelsAppliedRef.current = true;
        }
      };

      // 既にスタイルが読み込まれている場合は即座に日本語化
      if (map.isStyleLoaded()) {
        mapLoadedRef.current = true;
        setJapaneseLabels(map);
        japaneseLabelsAppliedRef.current = true;

        // 保留中の寄せがあれば実行
        if (pendingFlyToRef.current) {
          focusSpot(map, pendingFlyToRef.current);
          pendingFlyToRef.current = null;
        }
      }

      // イベントリスナーを登録
      map.on('load', handleLoad);
      map.on('style.load', handleStyleLoad);
      map.on('idle', handleIdle);
    },
    [setJapaneseLabels],
  );

  // 一覧を読めなかったことの知らせは、地図を操作できる間だけ出す (#153)。位置調整モードでは上の端に「やめる」「この位置に決定」があり、
  // 投稿・編集の画面と下からのシートの間は覆いの下で押せず、シートの上に寄せたピンにも重なるため
  const showSpotListNotice =
    spotListNotice.failed && !isAdjustingPosition && !isFormOpen && (isSidebar || !isDetailOpen);

  if (!MAPBOX_TOKEN) {
    return (
      <div className="flex h-screen w-full items-center justify-center bg-zinc-100">
        <div className="text-center">
          <p className="text-lg text-red-500">Mapboxトークンが設定されていません</p>
          <p className="mt-2 text-sm text-zinc-500">.env.local に NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN を設定してください</p>
        </div>
      </div>
    );
  }

  return (
    <div
      className="relative h-full w-full"
      // 左の帯を開いている間は、地図の左下の Mapbox の印を帯の右へ寄せる (globals.css。#43)
      data-detail-sidebar-open={isSidebar && isDetailOpen ? '' : undefined}
      style={{ ['--detail-sidebar-width' as string]: `${DETAIL_SIDEBAR_WIDTH_PX}px` }}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchEnd}
    >
      <Map
        ref={handleMapRef}
        {...viewState}
        onMove={(evt: ViewStateChangeEvent) => setViewState(evt.viewState)}
        onContextMenu={handleMapLongPress}
        style={{ width: '100%', height: '100%' }}
        mapStyle="mapbox://styles/mapbox/streets-v12"
        mapboxAccessToken={MAPBOX_TOKEN}
      >
        {!isAdjustingPosition && <NavigationControl position="top-right" />}

        {/* スポットマーカー */}
        {spots.map((spot) => (
          <Marker
            key={spot.id}
            longitude={spot.lng}
            latitude={spot.lat}
            anchor="bottom"
            onClick={(e: MarkerEvent<Marker, MouseEvent>) => {
              if (isAdjustingPosition) return;
              e.originalEvent.stopPropagation();
              handleMarkerClick(spot);
            }}
          >
            <div
              className={`cursor-pointer transition-transform hover:scale-110 ${isAdjustingPosition ? 'opacity-30' : ''}`}
              title={spot.title}
            >
              <MapPin size={32} fill={getPinColor(spot.rating)} color="#fff" strokeWidth={1.5} />
            </div>
          </Marker>
        ))}

        {/* 現在地マーカー */}
        {userLocation && (
          <Marker longitude={userLocation.lng} latitude={userLocation.lat} anchor="center">
            <div className="relative flex items-center justify-center">
              {/* 外側の波紋エフェクト */}
              <div className="absolute h-8 w-8 animate-ping rounded-full bg-blue-400 opacity-40" />
              {/* 精度を示す外側の円 */}
              <div className="absolute h-6 w-6 rounded-full bg-blue-500/30" />
              {/* 中央の青い丸 */}
              <div className="relative h-4 w-4 rounded-full border-2 border-white bg-blue-500 shadow-lg" />
            </div>
          </Marker>
        )}
      </Map>

      {/* スポットの一覧を読めなかったことの知らせ (#153)。地図の上の端、右上の拡大・縮小のボタンの左。狭い幅では、ボタンが字の下に折れる */}
      {/* 外の箱 (aria-live) は、空のままいつも置く。投稿の画面などを閉じる動きの間、Radix は画面の外を aria-hidden にしたままにするが、
          開いた時に在った aria-live の箱は外す。通信が無いときの失敗はこの間に返り、箱ごと足すと、隠れた中に出て読み上げに届かない
          (PR #158 のレビュー 1 回目の推奨 1)。中の字には role="alert" を付けない (読み上げの箱が二重になるため) */}
      <div
        aria-live="assertive"
        className="pointer-events-none absolute right-14 z-10 flex justify-center"
        // 左の帯を開いている間は、下の案内の帯と同じに、帯の右から出す
        style={{
          top: 'calc(16px + env(safe-area-inset-top, 0px))',
          left: isSidebar && isDetailOpen ? DETAIL_SIDEBAR_WIDTH_PX + 16 : 16,
        }}
      >
        {showSpotListNotice && (
          <div
            className="pointer-events-auto flex flex-wrap items-center justify-center gap-x-3 gap-y-2 rounded-lg bg-red-50 px-3 py-2 shadow"
            // 知らせの上の長押しでは、新規登録を開かない (地図の頁の長押しの数え (handleTouchStart) に届かせない)
            onTouchStart={(e) => e.stopPropagation()}
          >
            {/* key: 押してもまた読めなかったら字を出し直し、読み上げにもう一度届ける */}
            <p key={spotListNotice.announcement} className="text-sm text-red-600">
              {SPOT_LIST_FAILED_MESSAGE}
            </p>
            {/* 待つ間は aria-disabled で押せなくする (disabled だと、押したボタンから focus が外れる)。押しは流れの側も受けない */}
            <Button
              variant="outline"
              size="sm"
              className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
              aria-disabled={spotListNotice.retrying}
              onClick={() => void spotList.retry(openSharedSpot)}
            >
              {SPOT_LIST_RETRY_LABEL}
            </Button>
          </div>
        )}
      </div>

      {/* 位置調整モード UI */}
      {isAdjustingPosition && (
        <>
          {/* 中央固定ピン */}
          <div className="pointer-events-none absolute left-1/2 top-1/2 z-20 -translate-x-1/2 -translate-y-full">
            <MapPin size={40} fill="#ef4444" color="#fff" strokeWidth={1.5} />
          </div>

          {/* キャンセルボタン */}
          <Button
            variant="outline"
            className="absolute left-4 top-4 z-20 rounded-full border bg-white/90 shadow-lg backdrop-blur-sm"
            onClick={handlePositionAdjustCancel}
          >
            <X size={16} className="mr-1" /> やめる
          </Button>

          {/* 決定ボタン */}
          <Button className="absolute right-4 top-4 z-20 rounded-full shadow-lg" onClick={handlePositionAdjustConfirm}>
            <Check size={16} className="mr-1" /> この位置に決定
          </Button>

          {/* 座標表示 */}
          <div
            className="absolute left-1/2 z-20 -translate-x-1/2 rounded-full bg-black/50 px-3 py-1 text-[10px] text-white backdrop-blur-sm"
            style={{ bottom: 'calc(16px + env(safe-area-inset-bottom, 0px))' }}
          >
            {viewState.latitude.toFixed(6)}, {viewState.longitude.toFixed(6)}
          </div>
        </>
      )}

      {/* 現在地ボタン - モバイルセーフエリア対応 */}
      {!isAdjustingPosition && (
        <Button
          size="lg"
          className="absolute right-4 h-14 w-14 rounded-full shadow-lg"
          style={{ bottom: 'calc(24px + env(safe-area-inset-bottom, 0px))' }}
          onClick={handleGeolocate}
          title="現在地に移動"
        >
          <Locate size={24} />
        </Button>
      )}

      {/* ヘルプテキスト - モバイルセーフエリア対応 */}
      {!isAdjustingPosition && (
        <div
          className="absolute left-4 right-20 rounded-lg bg-white/90 px-3 py-2 text-xs text-zinc-600 shadow backdrop-blur-sm"
          // 左の帯を開いている間は、帯の右から出す (帯の下に隠れないように。#43 の MO の選び)
          style={{
            bottom: 'calc(24px + env(safe-area-inset-bottom, 0px))',
            ...(isSidebar && isDetailOpen ? { left: DETAIL_SIDEBAR_WIDTH_PX + 16 } : {}),
          }}
        >
          {createSpotHint(isMousePrimary)}
        </div>
      )}

      {/* スポット詳細シート */}
      <SpotDetailSheet
        spot={selectedSpot}
        open={isDetailOpen}
        onOpenChange={handleDetailClose}
        onEdit={handleEditSpot}
        editPending={isEditLoading}
        layout={isSidebar ? 'sidebar' : 'sheet'}
      />

      {/* スポット投稿フォーム */}
      <SpotFormSheet
        open={isFormOpen}
        onOpenChange={(open: boolean) => {
          setIsFormOpen(open);
          if (!open) {
            setNewSpotLocation(null);
            setEditingSpot(null);
            setAdjustedLocationForForm(null);
            // 保存せずに閉じたときも一覧を読み直す (#123)。画像が変わっていたと拒まれた (UC-US-E05) 後に閉じて開き直すと、
            // 詳しい表示と編集の画面が、今の画像で開く (編集の画面の今ある画像は、この一覧の行から来る)
            void spotList.refresh();
          }
        }}
        initialLocation={newSpotLocation}
        onSuccess={handleSpotCreated}
        editSpot={editingSpot}
        adjustedLocation={adjustedLocationForForm}
        onRequestPositionAdjust={handleRequestPositionAdjust}
      />
    </div>
  );
}
