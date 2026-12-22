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

export interface ISpotRepository {
  insert(spot: Spot): Promise<{ id: string }>;
  update(spot: Spot): Promise<{ id: string }>;
  /** 消したら true。行が無ければ何も変えずに false (UC-DS-E02。#107) */
  delete(spotId: string): Promise<boolean>;
  /**
   * 全部の行を、保存の検査を通して Spot に直す。作った日時の古い順。
   * 検査に通らない行が 1 つでもあると、全体で投げる。外部 API は使わない (findAllForMap の行を use case が直す。#76)。
   * 本番のコードからは呼ばれない。消すのと findAllForMap の名を替えるのは、実装 (MySqlSpotRepository.ts。宣言の区画) を次に変えるときに行う (#48 の J73)
   */
  findAll(): Promise<Spot[]>;
  /** 地図の頁と外部 API (#76) のための一覧。作った日時の新しい順 (UC-BM-05)。保存の検査は通さない */
  findAllForMap(): Promise<SpotListItem[]>;
}
