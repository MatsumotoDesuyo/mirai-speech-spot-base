import { ValidationError } from '../ValidationError';

/**
 * スポットの id の形 (UUID)。id はアプリが入れる UUID で、前の id も Postgres の uuid の列から字のまま移した (DatabaseSchema.md)。
 * 削除 (管理者が手で打つ。#88 の J8) と編集 (Server Action は、どの値でも送れる。#98) で、リポジトリに渡す前に照らす。
 * 形の違う id を入力の誤り (ValidationError) にして、想定外の誤り (Sentry に送るもの) と分ける。
 * リポジトリ (MySqlSpotRepository.ts) の中の照らしは、そのまま残る。
 */
const SPOT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** スポットの id が UUID の形でなければ、入力の誤り「スポットIDの形が正しくありません」を投げる */
export function assertSpotIdFormat(spotId: string): void {
  if (!SPOT_ID.test(spotId)) {
    throw new ValidationError('スポットIDの形が正しくありません');
  }
}
