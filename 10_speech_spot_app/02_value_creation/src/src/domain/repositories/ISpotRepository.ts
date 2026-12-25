import type { Spot } from '../models/spot/Spot';

/**
 * 地図の頁が読むスポットの行 (#73)。
 * DB の列名と値のまま (ドメインのモデルに直さない)。ブラウザが DB を直に読んでいたときに受けていた形と同じ。
 * 地図は表示だけに使うので、保存のときの検査 (Rating・BestTime など) は通さない (前からある行を、検査で落とさない)。
 * 外部 API (GET /api/v1/spots) も、この行を読み、use case が 1 行ずつ検査して Spot に直す (検査に通らない行は飛ばす。UC-GA-02。#76)。
 */
export interface SpotListItem {
  id: string;
  title: string;
  description: string | null;
  rating: number;
  best_time: number[] | null;
  lat: number;
  lng: number;
  audience_attributes: string[] | null;
  car_accessibility: 'allowed' | 'brief_stop' | 'not_allowed';
  images: string[];
  created_at: string;
  updated_at: string;
}

/**
 * update の結果。変えたら id。行が無ければ (編集の途中で消されたなど) null (UC-US-E02。#121)。
 * 画面が「今ある画像」として送った URL に、今の行の画像に無いものがあれば 'images-changed' (画面の元の一覧を読んだ後に画像が変わった。UC-US-E05。#123)
 */
export type SpotUpdateResult = { id: string } | null | 'images-changed';

export interface ISpotRepository {
  insert(spot: Spot): Promise<{ id: string }>;
  /**
   * 行を鍵の下で読み、keptImages (画面が「今ある画像」として送った URL) が今の行の画像に全部あるときだけ変える。
   * 行が無いときと、無い画像があるときは、何も変えない (履歴も書かない)。照らしは字のまま (#123)
   */
  update(spot: Spot, keptImages: readonly string[]): Promise<SpotUpdateResult>;
  /** 消したら true。行が無ければ何も変えずに false (UC-DS-E02。#107) */
  delete(spotId: string): Promise<boolean>;
  /** 地図の頁と外部 API (#76) のための一覧。作った日時の新しい順 (UC-BM-05)。保存の検査は通さない */
  findAllForMap(): Promise<SpotListItem[]>;
}
