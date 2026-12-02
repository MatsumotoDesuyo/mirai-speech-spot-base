import type { Spot } from '../models/spot/Spot';

/**
 * 地図の頁が読むスポットの行 (#73)。
 * DB の列名と値のまま (ドメインのモデルに直さない)。ブラウザが DB を直に読んでいたときに受けていた形と同じ。
 * 地図は表示だけに使うので、保存のときの検査 (Rating・BestTime など) は通さない (前からある行を、検査で落とさない)。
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
  delete(spotId: string): Promise<void>;
  findAll(): Promise<Spot[]>;
  /** 地図の頁のための一覧。作った日時の新しい順 (UC-BM-05) */
  findAllForMap(): Promise<SpotListItem[]>;
}
