'use client';

import { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useDropzone, type FileRejection } from 'react-dropzone';
import { X, Upload, GripVertical, Camera, Loader2 } from 'lucide-react';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from '@/components/ui/sheet';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Slider } from '@/components/ui/slider';
import { Badge } from '@/components/ui/badge';
import {
  AUDIENCE_ATTRIBUTES,
  TIME_SLOTS,
  DEFAULT_BEST_TIME,
  DEFAULT_RATING,
  RATING_DESCRIPTIONS,
  CAR_ACCESSIBILITY_OPTIONS,
  CarAccessibility,
} from '@/lib/constants';
import { compressImage } from '@/lib/imageCompression';
import { faceBlur } from '@/lib/faceBlur';
import { formatFailures, type IntakePhase, type IntakeResult } from '@/lib/imageIntake';
import { describeRejections, type RejectedFile } from '@/lib/imageRejection';
import { createManualBlurController, MANUAL_SHIELD_AFTER_MS } from '@/lib/manualBlur/controller';
import { createSpotImageIntake } from '@/lib/spotImageIntake';
import { decideClose, hasUnsavedInput, initialFormValues, KEEP_EDITING_SHIELD_MS } from '@/lib/spotFormClose';
import ManualBlurEditor from '@/components/spot/ManualBlurEditor';
import { createSpot, updateSpot, getUploadUrls } from '@/app/actions/spot';
import { Spot } from '@/types/spot';

// 手でぼかす画面への頼み (自動でぼかせなかった画像。R-SV-11。#23 の PR-3)
const manualBlur = createManualBlurController();

// 画像を受け取る流れ (1 枚ずつ描き直して顔をぼかす。画面の中身の区切りを持つ。R-SV-10・R-SV-11。#23)
// ぼかしの道具に頼む直前に guard を呼び、画面が閉じた・新しい中身になった後は、道具に頼まない (Worker を作り直さない)
// 自動でぼかせなかった画像 (FaceBlurError) だけを、手でぼかす画面に回す。「やめる」は回さない (MO の答え G1)。つなぎは spotImageIntake.ts
const imageIntake = createSpotImageIntake({ compress: compressImage, faceBlur, manualBlur });

interface SpotFormSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialLocation: { lat: number; lng: number } | null;
  onSuccess: () => void;
  editSpot?: Spot | null; // 編集モード用
  adjustedLocation?: { lat: number; lng: number } | null;
  onRequestPositionAdjust?: (currentLocation: { lat: number; lng: number }) => void;
}

interface ImagePreview {
  file: File;
  preview: string;
}

// 既存画像用（編集モード）
interface ExistingImage {
  url: string;
  isExisting: true;
}

type ImageItem = ImagePreview | ExistingImage;

function isExistingImage(item: ImageItem): item is ExistingImage {
  return 'isExisting' in item && item.isExisting;
}

export default function SpotFormSheet({
  open,
  onOpenChange,
  initialLocation,
  onSuccess,
  editSpot,
  adjustedLocation,
  onRequestPositionAdjust,
}: SpotFormSheetProps) {
  const isEditMode = !!editSpot;
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isCompressing, setIsCompressing] = useState(false);
  // 画像の処理の段 (読み込み中か、何枚目か)。処理していないときは null
  const [phase, setPhase] = useState<IntakePhase | null>(null);
  // 手でぼかす流れの間と、その後 MANUAL_SHIELD_AFTER_MS は、投稿の画面を外側の押し・Esc で閉じず、中の物も押させない (覆い)。
  // 手でぼかす画面の答えのボタンの二度押しの 2 回目が、消えた画面の後ろに当たって、書いた中身を消さないため (PR #127 のレビュー 2 回目の必須 1)
  const [manualShield, setManualShield] = useState(false);
  const shieldTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dropShield = useCallback(() => {
    if (shieldTimer.current) clearTimeout(shieldTimer.current);
    shieldTimer.current = null;
    setManualShield(false);
  }, []);
  // 覆いを外す時を、今から MANUAL_SHIELD_AFTER_MS 後に掛け直す (流れが終わったとき)
  const releaseShieldLater = useCallback(() => {
    if (shieldTimer.current) clearTimeout(shieldTimer.current);
    shieldTimer.current = setTimeout(() => {
      shieldTimer.current = null;
      setManualShield(false);
    }, MANUAL_SHIELD_AFTER_MS);
  }, []);
  // 覆いの間に押し・Esc を受けた: 流れが終わった後なら、外す時をそこから MANUAL_SHIELD_AFTER_MS に延ばす
  // (押し・Esc を続ける間は外さない。PR #127 のレビュー 3 回目の推奨 2・任意 1)。流れの間 (外す時がまだ無い) は、そのまま
  const extendShield = useCallback(() => {
    if (shieldTimer.current) releaseShieldLater();
  }, [releaseShieldLater]);
  // 閉じる前の問い (書いた中身があるときに、外の押し・Esc・✕ で出す。#130)
  const [confirmOpen, setConfirmOpen] = useState(false);
  const keepButtonRef = useRef<HTMLButtonElement | null>(null);
  // 問いが閉じたら、focus を投稿の画面 (シートの中身) に置く (body に落とさない。PR #132 のレビュー 1 回目の任意 1)。
  // 問いを開く前の欄には戻さない: 欄に戻すと、Esc → Enter の後の Enter の 2 回目・押し続けが、題・パスコードの欄では投稿を始め、
  // 補足情報の欄では改行を足した (headless の Edge で測った)。シートの中身なら Enter は何もせず、Tab で欄に入れる
  const sheetContentRef = useRef<HTMLDivElement | null>(null);
  const focusSheetOnConfirmClose = useRef(false);
  // 問いの「続ける」を押した後の短い覆い (二度押しの 2 回目を、下にある投稿の画面の物に届かせない。KEEP_EDITING_SHIELD_MS)
  const [keepShield, setKeepShield] = useState(false);
  const keepShieldTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dropKeepShield = useCallback(() => {
    if (keepShieldTimer.current) clearTimeout(keepShieldTimer.current);
    keepShieldTimer.current = null;
    setKeepShield(false);
  }, []);
  const keepEditing = useCallback(() => {
    setConfirmOpen(false);
    if (keepShieldTimer.current) clearTimeout(keepShieldTimer.current);
    setKeepShield(true);
    keepShieldTimer.current = setTimeout(() => {
      keepShieldTimer.current = null;
      setKeepShield(false);
    }, KEEP_EDITING_SHIELD_MS);
  }, []);
  useEffect(
    () => () => {
      if (keepShieldTimer.current) clearTimeout(keepShieldTimer.current);
    },
    [],
  );
  const onPhase = useCallback((next: IntakePhase) => {
    setPhase(next);
    if (next.kind !== 'manual') return;
    if (shieldTimer.current) clearTimeout(shieldTimer.current);
    shieldTimer.current = null;
    setManualShield(true);
    // 問いの間に手でぼかす流れが始まったら、問いを閉じる (「続ける」と同じ。中身は残る。手でぼかす画面と覆いが先に立つ)。
    // focus は手でぼかす画面に任せる (投稿の画面に置かない)
    focusSheetOnConfirmClose.current = false;
    setConfirmOpen(false);
  }, []);
  const [error, setError] = useState<string | null>(null);
  // 選んだ時に拒まれたファイルの知らせ (#155)。写真の選び場のすぐ下に出す。下の error とは別に持ち、互いに消さない
  // (error の欄は画面の下の方にあり、写真を選んだ直後には見えない)。seq は、同じ文言が続いても枠を作り直すための番号 (読み上げに届ける)
  const [rejected, setRejected] = useState<{ seq: number; lines: string[] } | null>(null);
  const rejectedRef = useRef<HTMLDivElement | null>(null);
  // 知らせを出したときに、枠が画面の外なら見える所まで寄せる (選び場が画面の端にあると、すぐ下でも隠れる)
  useEffect(() => {
    if (rejected) rejectedRef.current?.scrollIntoView({ block: 'nearest' });
  }, [rejected]);

  // フォーム状態
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [rating, setRating] = useState(DEFAULT_RATING);
  const [bestTime, setBestTime] = useState<number[]>(DEFAULT_BEST_TIME);
  const [audienceAttributes, setAudienceAttributes] = useState<string[]>([]);
  const [carAccessibility, setCarAccessibility] = useState<CarAccessibility | ''>('');
  const [images, setImages] = useState<ImageItem[]>([]);
  const [passcode, setPasscode] = useState('');
  const [locationOverride, setLocationOverride] = useState<{ lat: number; lng: number } | null>(null);
  const isReturningFromAdjustRef = useRef(false);

  // 開いた時の初めの値 (新規は空の既定、編集はそのスポットの値)。画面の初期化と、閉じる前に問うかの判定の両方が使う (#130)
  const initialValues = useMemo(() => initialFormValues(editSpot), [editSpot]);

  // 編集モード時に初期値をセット
  const initializeForm = useCallback(() => {
    setTitle(initialValues.title);
    setDescription(initialValues.description);
    setRating(initialValues.rating);
    setBestTime([...initialValues.bestTime]);
    setAudienceAttributes([...initialValues.audienceAttributes]);
    setCarAccessibility(initialValues.carAccessibility);
    setImages(initialValues.images.map((url) => ({ url, isExisting: true as const })));
    setPasscode('');
    setError(null);
    setRejected(null);
    setLocationOverride(initialValues.locationOverride);
    // 新しい中身: 前の中身で処理していた画像は、ここに入れない (#23。PR #116 のレビュー 1 回目の必須 1)
    imageIntake.newSession();
    setIsCompressing(false);
    setPhase(null);
    dropShield();
    setConfirmOpen(false);
    dropKeepShield();
  }, [initialValues, dropShield, dropKeepShield]);

  // シートが開いたとき、またはeditSpotが変わったときに初期化
  useEffect(() => {
    if (open) {
      if (isReturningFromAdjustRef.current) {
        // 位置調整モードから戻った場合はフォームをリセットしない
        isReturningFromAdjustRef.current = false;
      } else {
        initializeForm();
      }
    }
  }, [open, initializeForm]);

  // 顔のぼかし (R-SV-11。#23): 投稿の画面を開いたときに、裏でモデルと runtime を読み込む。
  // 閉じたら (位置の調整の往復は除く)、処理中の流れを止めて結果を捨て、Worker を捨てて memory を返す
  useEffect(() => {
    if (open) {
      imageIntake.open();
    } else if (!isReturningFromAdjustRef.current) {
      imageIntake.close();
    }
  }, [open]);
  useEffect(() => () => imageIntake.close(), []);

  // 調整済み位置の反映: adjustedLocation が前の描画から替わったら、描画の中で反映する
  // 前提: adjustedLocation が非 null に替わるのは、位置調整の確定 (MapView の handlePositionAdjustConfirm) のときだけで、
  // そのとき isReturningFromAdjustRef は true なので、上の effect はフォームを初期化しない。この前提が崩れる呼び出し元
  // (ref が false のまま、open が true になるのと同じ描画で adjustedLocation を渡すもの) を足すときは、反映の順を見直す。
  const [prevAdjustedLocation, setPrevAdjustedLocation] = useState<{ lat: number; lng: number } | null | undefined>(
    null,
  );
  if (adjustedLocation !== prevAdjustedLocation) {
    setPrevAdjustedLocation(adjustedLocation);
    if (adjustedLocation) {
      setLocationOverride(adjustedLocation);
    }
  }

  // 選んだ画像・撮った写真を、1 枚ずつ描き直して (R-SV-10)、顔をぼかしてから (R-SV-11) 並びに足す。
  // 処理できなかった画像だけを付けず、ほかの画像は付ける (#23 の G)。画面が閉じた・新しい中身になったら、結果を捨てる
  // (状態は、新しい中身の側が初期化する)。画像ごとの失敗は、流れ (imageIntake.add) が受けて failures で返し、ここで画面に出す。
  // ここには catch が無く、add が投げない約束 (src/lib/imageIntake.ts) に頼って、呼ぶ所は void で待たない (投げれば「処理中」のまま止まる。#10)
  // rejections は、選び場が選んだ時に拒んだファイル。知らせは、選ぶたびに置き直す (全部が拒まれたときも出す。#155)。
  // 省ける引数にしない: 渡し忘れを型で見つけるため。拒むことの無いカメラの入力は、空で渡す
  const addImages = useCallback(
    async (files: File[], rejections: readonly RejectedFile[]) => {
      const lines = describeRejections(rejections);
      setRejected((prev) => (lines.length > 0 ? { seq: (prev?.seq ?? 0) + 1, lines } : null));
      if (files.length === 0) return;
      setIsCompressing(true);
      setError(null);
      let result: IntakeResult | null = null;
      try {
        result = await imageIntake.add(files, onPhase);
      } finally {
        // 手でぼかした組の後は、しばらく覆いを残す。思わぬ誤りで終わったときも、覆いは必ず外れる (PR #127 のレビュー 3 回目の任意 2)
        releaseShieldLater();
      }
      if (!result) return;
      if (result.added.length > 0) {
        const added: ImagePreview[] = result.added.map((file) => ({ file, preview: URL.createObjectURL(file) }));
        setImages((prev) => [...prev, ...added]);
      }
      if (result.failures.length > 0) setError(formatFailures(result.failures, files.length));
      setPhase(null);
      setIsCompressing(false);
    },
    [onPhase, releaseShieldLater],
  );

  // 画像ドロップゾーン
  const onDrop = useCallback(
    (acceptedFiles: File[], rejections: FileRejection[]) => void addImages(acceptedFiles, rejections),
    [addImages],
  );

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop,
    accept: {
      'image/jpeg': ['.jpeg', '.jpg'],
      'image/png': ['.png'],
      'image/webp': ['.webp'],
      'image/heic': ['.heic'],
      'image/heif': ['.heif'],
    },
    maxSize: 10 * 1024 * 1024, // 10MB
    noClick: false,
    noKeyboard: false,
    // 処理の間は受け付けない (流れを 2 本にしない。カメラの入力も同じ)
    disabled: isCompressing,
  });

  // カメラで撮影（モバイル用）
  const handleCameraCapture = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (files && files.length > 0) {
      await addImages(Array.from(files), []);
    }
    // 同じファイルを再選択できるようにリセット
    e.target.value = '';
  };

  // 画像削除
  const handleRemoveImage = (index: number) => {
    setImages((prev) => {
      const newImages = [...prev];
      const removed = newImages[index];
      if (!isExistingImage(removed)) {
        URL.revokeObjectURL(removed.preview);
      }
      newImages.splice(index, 1);
      return newImages;
    });
  };

  // 画像の並び替え
  const handleMoveImage = (index: number, direction: 'up' | 'down') => {
    setImages((prev) => {
      const newImages = [...prev];
      const targetIndex = direction === 'up' ? index - 1 : index + 1;
      if (targetIndex < 0 || targetIndex >= newImages.length) return prev;
      [newImages[index], newImages[targetIndex]] = [newImages[targetIndex], newImages[index]];
      return newImages;
    });
  };

  // 時間帯トグル
  const handleTimeToggle = (timeId: number) => {
    setBestTime((prev) => (prev.includes(timeId) ? prev.filter((id) => id !== timeId) : [...prev, timeId]));
  };

  // 聴衆属性トグル
  const handleAudienceToggle = (attr: string) => {
    setAudienceAttributes((prev) => (prev.includes(attr) ? prev.filter((a) => a !== attr) : [...prev, attr]));
  };

  // フォームリセット
  const resetForm = () => {
    setTitle('');
    setDescription('');
    setRating(DEFAULT_RATING);
    setBestTime(DEFAULT_BEST_TIME);
    setAudienceAttributes([]);
    setCarAccessibility('');
    images.forEach((img) => {
      if (!isExistingImage(img)) {
        URL.revokeObjectURL(img.preview);
      }
    });
    setImages([]);
    setPasscode('');
    setError(null);
    setRejected(null);
    setLocationOverride(null);
    // 閉じた中身で処理していた画像は、次に開いた画面に入れない (流れを止めるのと Worker を手放すのは、open の effect)
    imageIntake.newSession();
    setIsCompressing(false);
    setPhase(null);
    dropShield();
    setConfirmOpen(false);
    dropKeepShield();
  };

  // 閉じると消える中身があるか (今の値を、開いた時の初めの値と比べる。画像を処理している間もある。共有パスコードは数えない。#130)
  const unsaved = hasUnsavedInput(
    {
      title,
      description,
      rating,
      bestTime,
      audienceAttributes,
      carAccessibility,
      images: images.map((img) => (isExistingImage(img) ? img.url : img.preview)),
      locationOverride,
    },
    initialValues,
    isCompressing,
  );

  // 中身を消して閉じる (前からの閉じ方。中身が無いとき、問いで「破棄して閉じる」を選んだとき)
  const closeNow = () => {
    resetForm();
    onOpenChange(false);
  };

  // 外の押し・Esc・✕ で閉じる頼みを受けた: 守りの間・送信の間は何もしない。中身があれば問い、無ければすぐ閉じる (#130)
  const requestClose = () => {
    const decision = decideClose({ open, shield: manualShield, submitting: isSubmitting, unsaved });
    if (decision === 'ask') {
      focusSheetOnConfirmClose.current = true;
      setConfirmOpen(true);
    } else if (decision === 'close') closeNow();
  };

  // ピン位置調整を要求
  const handleAdjustPosition = () => {
    // 送信の間は離れない (送信は裏で続き、済むと位置の調整のまま残るため。PR #132 のレビュー 1 回目の推奨 1)
    if (isSubmitting) return;
    const currentLoc = locationOverride ?? (isEditMode ? { lat: editSpot!.lat, lng: editSpot!.lng } : initialLocation);
    if (currentLoc && onRequestPositionAdjust) {
      isReturningFromAdjustRef.current = true;
      onRequestPositionAdjust(currentLoc);
    }
  };

  // 送信
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    // 位置情報の取得（調整済み位置を優先）
    const location = locationOverride ?? (isEditMode ? { lat: editSpot.lat, lng: editSpot.lng } : initialLocation);

    // バリデーション（表示順に実行）
    if (!location) {
      setError('位置情報が取得できません');
      return;
    }

    if (!title.trim()) {
      setError('場所の名前を入力してください');
      return;
    }

    if (!carAccessibility) {
      setError('選挙カーの利用可否を選択してください');
      return;
    }

    if (!passcode.trim()) {
      setError('共有パスコードを入力してください');
      return;
    }

    setIsSubmitting(true);
    setError(null);

    try {
      // 新規画像をR2にPresigned URL方式で直接アップロード
      const newImages = images.filter((img): img is ImagePreview => !isExistingImage(img));
      let newImageUrls: string[] = [];

      if (newImages.length > 0) {
        const uploadUrlsResult = await getUploadUrls(
          passcode,
          newImages.map((img) => ({ fileName: img.file.name, mimeType: img.file.type })),
        );

        if (!uploadUrlsResult.success || !uploadUrlsResult.data) {
          setError(uploadUrlsResult.error || '画像アップロードURLの取得に失敗しました');
          return;
        }

        // 各画像をR2に直接PUT
        const uploadResults = await Promise.all(
          uploadUrlsResult.data.map(async ({ uploadUrl, publicUrl }, index) => {
            const file = newImages[index].file;
            const response = await fetch(uploadUrl, {
              method: 'PUT',
              body: file,
              headers: { 'Content-Type': file.type },
            });
            if (!response.ok) {
              throw new Error(`画像${index + 1}のアップロードに失敗しました`);
            }
            return publicUrl;
          }),
        );

        newImageUrls = uploadResults;
      }

      const formData = new FormData();
      formData.append('title', title);
      formData.append('description', description);
      formData.append('rating', rating.toString());
      formData.append('lat', location.lat.toString());
      formData.append('lng', location.lng.toString());
      formData.append('bestTime', JSON.stringify(bestTime));
      formData.append('audienceAttributes', JSON.stringify(audienceAttributes));
      formData.append('carAccessibility', carAccessibility);
      formData.append('passcode', passcode);

      if (isEditMode) {
        // 編集モード
        formData.append('spotId', editSpot.id);

        // 既存画像のURLリスト
        const existingImageUrls = images.filter(isExistingImage).map((img) => img.url);
        formData.append('existingImages', JSON.stringify(existingImageUrls));
        formData.append('imageUrls', JSON.stringify(newImageUrls));

        const result = await updateSpot(formData);

        if (!result.success) {
          setError(result.error || '更新に失敗しました');
          return;
        }
      } else {
        // 新規作成モード
        formData.append('imageUrls', JSON.stringify(newImageUrls));

        const result = await createSpot(formData);

        if (!result.success) {
          setError(result.error || '投稿に失敗しました');
          return;
        }
      }

      resetForm();
      onSuccess();
    } catch (err) {
      console.error('Submit error:', err);
      setError(isEditMode ? '更新中にエラーが発生しました' : '投稿中にエラーが発生しました');
    } finally {
      setIsSubmitting(false);
    }
  };

  const getRatingDescription = (value: number): string => {
    return RATING_DESCRIPTIONS[value.toString()] || '';
  };

  return (
    <Sheet
      open={open}
      onOpenChange={(isOpen) => {
        // 外の押し・Esc・✕ は、ここに false で来る。すぐ閉じずに分ける (#130)
        if (!isOpen) {
          requestClose();
          return;
        }
        if (editSpot) initializeForm();
        onOpenChange(true);
      }}
    >
      <SheetContent
        ref={sheetContentRef}
        side="bottom"
        className="h-[85vh] overflow-y-auto rounded-t-xl outline-none"
        // 覆いの間は、外側の押し・Esc で閉じない (手でぼかす画面のボタンの二度押しで、書いた中身を消さない)。受けたら覆いを延ばす
        onInteractOutside={(e) => {
          if (!manualShield) return;
          e.preventDefault();
          extendShield();
        }}
        onEscapeKeyDown={(e) => {
          if (manualShield) {
            e.preventDefault();
            extendShield();
            return;
          }
          // Esc の押し続け (キーの繰り返し) は受けない (問いが開いて閉じてを繰り返さない。#130)
          if (e.repeat) e.preventDefault();
        }}
      >
        <SheetHeader className="text-left">
          <SheetTitle>{isEditMode ? 'スポットを編集' : '新しいスポットを登録'}</SheetTitle>
          <SheetDescription>
            {isEditMode ? '情報を更新してください' : '演説に適した場所の情報を共有しましょう'}
          </SheetDescription>
        </SheetHeader>

        {/* handleSubmit は、誤りを中で受けて「エラー表示」の欄に出す (投げない) ので、待たない (#10) */}
        <form onSubmit={(e) => void handleSubmit(e)} className="mt-4 space-y-6">
          {/* 入力時の注意事項 */}
          <div className="rounded-lg border-2 border-amber-400 bg-amber-50 p-4">
            <p className="font-bold text-amber-800 mb-2">⚠️ 入力時の注意（重要）</p>
            <p className="text-sm text-amber-700 mb-2">
              以下の2点が明確になるよう、写真や説明文で情報を入力してください：
            </p>
            <ul className="list-disc list-inside text-sm text-amber-700 space-y-1">
              <li>
                <strong>候補者がどこに立って演説できるか</strong>
              </li>
              <li>
                <strong>選挙カーをどこに停めるか</strong>
              </li>
            </ul>
            <p className="text-xs text-amber-600 mt-2">
              ※ 写真がなくても登録可能ですが、上記が伝わるよう説明文を詳しく記載してください。
            </p>
          </div>

          {/* タイトル */}
          <div className="space-y-2">
            <Label htmlFor="title">場所の名前 *</Label>
            <Input
              id="title"
              placeholder="例: 〇〇スーパー前"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
            />
          </div>

          {/* 写真アップロード */}
          <div className="space-y-2">
            <Label>写真（任意）</Label>
            <p className="text-xs text-zinc-600">顔は、自動でぼかしてから上げます (見落とすことがあります)</p>
            <div className="rounded-lg bg-blue-50 p-3 text-xs text-blue-700 mb-2">
              <p className="font-medium mb-1">📸 撮影のポイント</p>
              <ul className="list-disc list-inside space-y-0.5">
                <li>
                  なるべく<strong>引きで撮影</strong>して、設営場所がわかるように
                </li>
                <li>演説中なら、演説者・選挙カー・背後の建物が入るように</li>
                <li>周辺環境（人通り、道路状況など）が伝わる構図が理想</li>
                <li>トラブル防止のため、ネットメディアや他党の支持者によって撮影られた画像の使用は避けてください🙏</li>
              </ul>
            </div>

            {/* カメラ撮影ボタン（モバイル向け） */}
            <div className="flex gap-2 mb-2">
              <label className="flex-1">
                <input
                  type="file"
                  accept="image/*"
                  capture="environment"
                  onChange={(e) => void handleCameraCapture(e)}
                  className="hidden"
                  disabled={isCompressing}
                />
                <div
                  className={`flex items-center justify-center gap-2 rounded-lg border-2 border-blue-500 bg-blue-50 p-3 cursor-pointer hover:bg-blue-100 transition-colors ${isCompressing ? 'opacity-50 cursor-not-allowed' : ''}`}
                >
                  {isCompressing ? (
                    <Loader2 className="h-5 w-5 text-blue-600 animate-spin" />
                  ) : (
                    <Camera className="h-5 w-5 text-blue-600" />
                  )}
                  <span className="text-sm font-medium text-blue-600">
                    {isCompressing ? '処理中...' : 'カメラで撮影'}
                  </span>
                </div>
              </label>
            </div>

            {/* 処理中の表示 (描き直しと顔のぼかし) */}
            {isCompressing && (
              <div className="flex items-center gap-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-700">
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>
                  {phase?.kind === 'loading'
                    ? '顔をぼかす準備をしています...'
                    : phase?.kind === 'manual'
                      ? `手でぼかしています...${phase.total > 1 ? ` (${phase.current}/${phase.total})` : ''}`
                      : `顔をぼかしています...${phase && phase.total > 1 ? ` (${phase.current}/${phase.total})` : ''}`}
                </span>
                {/* 読み込みを待つ間だけ、待たずにやめられる (その画像は付けず、画面は使える。#23。PR #116 のレビュー 2 回目) */}
                {phase?.kind === 'loading' && (
                  <button type="button" onClick={() => imageIntake.cancel()} className="ml-auto text-xs underline">
                    やめる
                  </button>
                )}
              </div>
            )}

            {/* ファイル選択エリア */}
            <div
              {...getRootProps()}
              className={`cursor-pointer rounded-lg border-2 border-dashed p-4 text-center transition-colors ${
                isDragActive ? 'border-blue-500 bg-blue-50' : 'border-zinc-300 hover:border-zinc-400'
              }`}
            >
              <input {...getInputProps()} />
              <Upload className="mx-auto mb-2 h-8 w-8 text-zinc-400" />
              <p className="text-sm text-zinc-600">{isDragActive ? '画像をドロップ' : 'ファイルから選択'}</p>
            </div>

            {/* 選んだ時に拒まれたファイルの知らせ (#155)。見た目は下の「エラー表示」と同じ */}
            {rejected && (
              <div
                key={rejected.seq}
                ref={rejectedRef}
                role="alert"
                className="scroll-mb-[env(safe-area-inset-bottom,0px)] rounded-lg bg-red-50 p-3 text-sm text-red-600"
              >
                {rejected.lines.map((line) => (
                  <p key={line}>{line}</p>
                ))}
              </div>
            )}

            {/* 画像プレビュー */}
            {images.length > 0 && (
              <div className="space-y-2">
                {images.map((img, index) => {
                  const isExisting = isExistingImage(img);
                  const previewUrl = isExisting ? img.url : img.preview;
                  const fileName = isExisting ? img.url.split('/').pop() || '既存画像' : img.file.name;

                  return (
                    <div key={previewUrl} className="flex items-center gap-2 rounded-lg border bg-zinc-50 p-2">
                      <GripVertical className="h-4 w-4 text-zinc-400" />
                      {/* 上げる前の画像 (blob: の URL) は next/image の最適化を通せないので、48px の見本は <img> のまま出す (#10) */}
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={previewUrl} alt={`Preview ${index + 1}`} className="h-12 w-12 rounded object-cover" />
                      <span className="flex-1 truncate text-sm">
                        {isExisting && <span className="text-blue-500 mr-1">[保存済]</span>}
                        {fileName}
                      </span>
                      <div className="flex gap-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => handleMoveImage(index, 'up')}
                          disabled={index === 0}
                        >
                          ↑
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => handleMoveImage(index, 'down')}
                          disabled={index === images.length - 1}
                        >
                          ↓
                        </Button>
                        <Button type="button" variant="ghost" size="sm" onClick={() => handleRemoveImage(index)}>
                          <X className="h-4 w-4" />
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* 推奨レベル */}
          <div className="space-y-3">
            <Label>演説効果スコア (Lv {rating})</Label>
            <Slider
              value={[rating]}
              onValueChange={([value]) => setRating(value)}
              min={1}
              max={10}
              step={1}
              className="py-2"
            />
            <p className="text-sm text-zinc-500">{getRatingDescription(rating)}</p>
          </div>

          {/* 聴衆属性 */}
          <div className="space-y-2">
            <Label>聴衆の属性</Label>
            <div className="flex flex-wrap gap-2">
              {AUDIENCE_ATTRIBUTES.map((attr) => (
                <Badge
                  key={attr}
                  variant={audienceAttributes.includes(attr) ? 'default' : 'outline'}
                  className="cursor-pointer"
                  onClick={() => handleAudienceToggle(attr)}
                >
                  {attr}
                </Badge>
              ))}
            </div>
          </div>

          {/* 選挙カー利用可否 */}
          <div className="space-y-2">
            <Label>選挙カー *</Label>
            <div className="flex flex-wrap gap-2">
              {CAR_ACCESSIBILITY_OPTIONS.map((option) => (
                <Badge
                  key={option.value}
                  variant={carAccessibility === option.value ? 'default' : 'outline'}
                  className="cursor-pointer"
                  onClick={() => setCarAccessibility(option.value)}
                >
                  {option.label}
                </Badge>
              ))}
            </div>
          </div>

          {/* おすすめ時間帯 */}
          <div className="space-y-2">
            <Label>おすすめ時間帯</Label>
            <div className="flex flex-wrap gap-1">
              {TIME_SLOTS.map((slot) => (
                <Badge
                  key={slot.id}
                  variant={bestTime.includes(slot.id) ? 'default' : 'outline'}
                  className="cursor-pointer text-xs"
                  onClick={() => handleTimeToggle(slot.id)}
                >
                  {slot.label}
                </Badge>
              ))}
            </div>
          </div>

          {/* 説明 */}
          <div className="space-y-2">
            <Label htmlFor="description">補足情報</Label>
            <Textarea
              id="description"
              placeholder="例: 駐車場あり、許可不要、週末は人通り多め"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={3}
            />
          </div>

          {/* 位置情報 */}
          {(initialLocation || editSpot) && (
            <div className="flex items-center justify-between rounded-lg bg-zinc-50 p-3">
              <span className="text-xs text-zinc-500">
                📍 {(locationOverride?.lat ?? editSpot?.lat ?? initialLocation?.lat ?? 0).toFixed(6)},{' '}
                {(locationOverride?.lng ?? editSpot?.lng ?? initialLocation?.lng ?? 0).toFixed(6)}
                {locationOverride && <span className="ml-1 font-medium text-green-600">(調整済み)</span>}
              </span>
              {onRequestPositionAdjust && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="ml-2 h-7 shrink-0 text-xs"
                  onClick={handleAdjustPosition}
                  disabled={isSubmitting}
                >
                  位置を調整
                </Button>
              )}
            </div>
          )}

          {/* パスコード */}
          <div className="space-y-2">
            <Label htmlFor="passcode">共有パスコード *</Label>
            <Input
              id="passcode"
              type="password"
              placeholder="チームで共有されたパスコード"
              value={passcode}
              onChange={(e) => setPasscode(e.target.value)}
              required
            />
          </div>

          {/* エラー表示 */}
          {error && <div className="rounded-lg bg-red-50 p-3 text-sm text-red-600">{error}</div>}

          {/* 送信ボタン - セーフエリア対応 */}
          <div className="pb-[env(safe-area-inset-bottom,0px)]">
            <Button type="submit" className="w-full" disabled={isSubmitting || isCompressing}>
              {isSubmitting
                ? isEditMode
                  ? '更新中...'
                  : '投稿中...'
                : isCompressing
                  ? '画像処理中...'
                  : isEditMode
                    ? 'このスポットを更新'
                    : 'このスポットを登録'}
            </Button>
          </div>
        </form>
        {/* 閉じる前の問い (書いた中身があるとき。#130)。確かめの問いの形: 外の押しでは閉じない、Esc は「続ける」、
            初めの focus は「続ける」(Enter でも中身が残る)、Esc の押し続けは受けない */}
        <Dialog
          open={confirmOpen}
          onOpenChange={(isOpen) => {
            if (!isOpen) setConfirmOpen(false);
          }}
        >
          <DialogContent
            role="alertdialog"
            showCloseButton={false}
            onInteractOutside={(e) => e.preventDefault()}
            onEscapeKeyDown={(e) => {
              if (e.repeat) e.preventDefault();
            }}
            onCloseAutoFocus={(e) => {
              // 投稿の画面 (シートの中身) に置く。Radix の既定は開いた釦に戻すが、この問いには開いた釦が無く、body に落ちる
              e.preventDefault();
              if (!focusSheetOnConfirmClose.current) return;
              focusSheetOnConfirmClose.current = false;
              sheetContentRef.current?.focus({ preventScroll: true });
            }}
            onOpenAutoFocus={(e) => {
              e.preventDefault();
              keepButtonRef.current?.focus();
              // マウスで外を押して開いたときは、押しの既定の動き (mousedown の後の focus の移り) が、置いた focus を body に戻す。
              // 押しの後 (次の task) に、もう一度「続ける」に置く (headless の Edge で、マウスの外の押しの後の focus が body だった)
              setTimeout(() => {
                if (!document.activeElement || document.activeElement === document.body) keepButtonRef.current?.focus();
              }, 0);
            }}
          >
            <DialogTitle>入力した内容を破棄して閉じますか？</DialogTitle>
            <DialogDescription>
              {isEditMode ? '閉じると、変えた内容は保存されません。' : '閉じると、入力した内容と選んだ画像は消えます。'}
            </DialogDescription>
            <DialogFooter>
              <Button ref={keepButtonRef} type="button" onClick={keepEditing}>
                続ける
              </Button>
              <Button type="button" variant="destructive" onClick={closeNow}>
                破棄して閉じる
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        {/* 「続ける」の後の短い覆い (投稿の画面 (z-50) と問いより上。押しは受け止めて、何もしない) */}
        {keepShield &&
          typeof document !== 'undefined' &&
          createPortal(
            <div
              data-keep-shield=""
              aria-hidden
              className="fixed inset-0 z-[60]"
              style={{ pointerEvents: 'auto', touchAction: 'none' }}
              onPointerDown={(e) => e.preventDefault()}
              onClick={(e) => e.preventDefault()}
            />,
            document.body,
          )}
        {/* 自動でぼかせなかった画像を、手でぼかす画面 (全画面の重ね) */}
        <ManualBlurEditor controller={manualBlur} shield={manualShield} onShieldPress={extendShield} />
      </SheetContent>
    </Sheet>
  );
}
