// 既にある画像の URL を替える SQL を作る (#24・#26 の段 5)。値は台帳から作る。SQL は mysql の CLI で、platform の人が本番に流す。
//
// 1 回の流し (試しの回か、残りの回) は 1 つの transaction。spot ごとに次の順で書く:
//   1. 行を FOR UPDATE で取る。
//   2. 前からある履歴の写し (spot_history) の中の古い URL を、新しい URL に替える (MO の決め L)。
//      JSON の字に戻して読み直すと、17 桁の小数 (緯度・経度) が 1 ulp ずれることがある (DatabaseSchema.md の「JSON の中の小数」) ので、
//      字の置き換えはしない。並びの位置ごとに、その位置の値が古い URL と等しい行だけを JSON_SET で替える
//      (位置は 0〜9。アプリの画像の上限が 10 枚。その外に古い URL が残れば、下の照らしで止まる)。
//   3. 変える前の行を spot_history に書く (DatabaseSchema.md の「手で変えるとき」と同じ形。この行は古い URL を持つ。変えた記録)。
//   4. spots の画像の並びを新しい並びに替え、updated_at を上げる (MO の決め H)。2〜4 は「今の並びが台帳の古い並びと同じ」の行だけに当たる。
// 最後に数を照らし、その結果で COMMIT か ROLLBACK かをサーバーの側で選ぶ (PREPARE)。続けて条件なしの ROLLBACK を置く: 確定の後なら
// 何もせず、PREPARE が通らなかったとき (prepared statement の上限など) は、開いたままの transaction を取り消す (次の autocommit = 1 が
// 確定にならない。PR #134 のレビュー 2 回目の推奨 1)。合わなければ取り消した後に誤りを出して止める (無い表を読む。終了コードを 0 にしない)。
// 流し方 (--force・source・対話) によらず、合わないときは確定しない (PR #134 のレビュー 1 回目の必須 1)。
// どの書く文も @n24_run = 1 の行にだけ当たるので、途中で接続が切れて CLI が繋ぎ直しても (新しい接続では @n24_run が NULL)、
// 続きの文は何も書かない。印を立てる文は、autocommit = 0 と、字の読み・時刻の設定も同じ 1 つの文で立てる:
// 印を立てる文そのものが新しい接続で流し直されても (CLI は切れた文を繋ぎ直した後にもう 1 度流す)、書く文が 1 文ずつ確定することはなく、
// 時刻 (updated_at) と字の読みも同じになる (印のある接続は、必ず transaction と設定を持つ)。
// 行の鍵は FOR UPDATE INTO @n24_lock で取る (行を返さない。流した出力に spot の id を出さない)。
//
// 逆向き (reverse) は、古い URL と新しい URL を入れ替えた同じ形 (戻す手)。
// 字の値 (spot の id と URL) は、形を照らしてから SQL に入れる (逃がしの要る字を持たない形だけを通す)。

export const MAX_IMAGE_INDEX = 10; // アプリの画像の上限 (CreateSpotUseCase・UpdateSpotUseCase の MAX_IMAGES)

const SPOT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const URL_RE = /^https?:\/\/[A-Za-z0-9.-]+(:\d+)?(\/[A-Za-z0-9._-]+)*\/spots\/\d{13}-[A-Za-z0-9._-]+$/;

// MySQL 8.4 の既定の sql_mode (サーバーの設定によらず、字の読みを同じにする。to-mysql.mjs と同じ)
const SQL_MODE =
  'ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION';

/** spot ごとの並び ({spotId, oldImages, newImages}) を照らす。形が違えば投げる */
export function validateItems(items) {
  if (!Array.isArray(items) || items.length === 0) throw new Error('替える spot が無い');
  const ids = new Set();
  const urls = new Set();
  for (const it of items) {
    if (!SPOT_ID_RE.test(it.spotId)) throw new Error('spot の id の形が違う');
    if (ids.has(it.spotId)) throw new Error('同じ spot が 2 度ある');
    ids.add(it.spotId);
    if (
      !Array.isArray(it.oldImages) ||
      !Array.isArray(it.newImages) ||
      it.oldImages.length === 0 ||
      it.oldImages.length !== it.newImages.length
    ) {
      throw new Error('古い並びと新しい並びの長さが違う');
    }
    if (it.oldImages.length > MAX_IMAGE_INDEX) throw new Error('画像が上限より多い');
    for (const u of [...it.oldImages, ...it.newImages]) {
      if (typeof u !== 'string' || !URL_RE.test(u)) throw new Error('URL の形が違う');
      if (urls.has(u)) throw new Error('同じ URL が 2 度ある');
      urls.add(u);
    }
  }
}

const q = (s) => `'${s}'`; // validateItems で、逃がしの要る字が無いことを見た値だけに使う
const jsonArray = (arr) => `CAST(${q(JSON.stringify(arr))} AS JSON)`;
const jsonString = (s) => `CAST(${q(JSON.stringify(s))} AS JSON)`;
const inList = (arr) => arr.map(q).join(', ');

/** 照らしの数の SQL (数だけを返す) */
export function countSql(items) {
  const ids = inList(items.map((i) => i.spotId));
  const olds = inList(items.flatMap((i) => i.oldImages));
  const news = inList(items.flatMap((i) => i.newImages));
  const imgs = "JSON_TABLE(spots.images, '$[*]' COLUMNS (url TEXT PATH '$')) AS j";
  const hist = "JSON_TABLE(spot_history.snapshot, '$.images[*]' COLUMNS (url TEXT PATH '$')) AS j";
  return {
    batchSpots: `SELECT COUNT(*) FROM spots WHERE id IN (${ids})`,
    batchImagesTotal: `SELECT COALESCE(SUM(JSON_LENGTH(images)), 0) FROM spots WHERE id IN (${ids})`,
    batchImagesNew: `SELECT COUNT(*) FROM spots, ${imgs} WHERE spots.id IN (${ids}) AND j.url IN (${news})`,
    batchImagesOld: `SELECT COUNT(*) FROM spots, ${imgs} WHERE spots.id IN (${ids}) AND j.url IN (${olds})`,
    oldInSpots: `SELECT COUNT(*) FROM spots, ${imgs} WHERE j.url IN (${olds})`,
    oldInHistory: `SELECT COUNT(*) FROM spot_history, ${hist} WHERE spot_history.spot_id IN (${ids}) AND j.url IN (${olds})`,
    newInHistory: `SELECT COUNT(*) FROM spot_history, ${hist} WHERE spot_history.spot_id IN (${ids}) AND j.url IN (${news})`,
    // 履歴の全部の行 (回の外の spot の写しを含む) の中の、回の古い URL・新しい URL (回の外の写しは替えない。0 でなければ PM に返す)
    oldInHistoryAll: `SELECT COUNT(*) FROM spot_history, ${hist} WHERE j.url IN (${olds})`,
    newInHistoryAll: `SELECT COUNT(*) FROM spot_history, ${hist} WHERE j.url IN (${news})`,
  };
}

/**
 * 1 回の流しの SQL (前向きか逆向き)。
 * @param {object} o
 * @param {string} o.batch 回の名 (英数字と - だけ、20 字まで)
 * @param {{spotId: string, oldImages: string[], newImages: string[]}[]} o.items spot ごとの今の並びと替えた後の並び (前向きの向き)
 * @param {boolean} [o.reverse] 逆向き (新しい URL を古い URL に戻す)
 * @param {string} [o.header] 頭の注記の行 (数と版。値は入れない)
 */
export function batchSql({ batch, items, reverse = false, header = '' }) {
  if (!/^[A-Za-z0-9-]{1,20}$/.test(batch)) throw new Error('回の名の形が違う');
  validateItems(items);
  const its = reverse
    ? items.map((i) => ({ spotId: i.spotId, oldImages: i.newImages, newImages: i.oldImages }))
    : items;
  const images = its.reduce((s, i) => s + i.oldImages.length, 0);
  const guardName = `n24-${batch}-${reverse ? 'rev' : 'fwd'}`;
  // 照らしが合わなかったときに読む無い表の名 (誤りの文言に出る。英数字と _ だけ)
  const guardTable = `n24_check_failed_rolled_back_${reverse ? 'rev' : 'fwd'}`;
  const out = [];
  out.push(
    `-- #24・#26 既にある画像の URL の替え (${reverse ? '逆向き: 新しい URL を古い URL に戻す' : '前向き'})。回 ${batch}: spot ${its.length}、画像 ${images}`,
  );
  if (header) for (const l of header.split('\n')) out.push(`-- ${l}`);
  out.push(
    '-- 流し方 (README の段 5 の命令の全文): 標準入力で渡す。--force・source・対話の形を使わない。終了コードを見る',
  );
  out.push('SET NAMES utf8mb4 COLLATE utf8mb4_0900_bin;');
  out.push('START TRANSACTION;');
  // 印 (@n24_run) は、字の読み・時刻・自動の確定を止める設定と同じ 1 つの文で立てる (印だけが立つ接続を作らない)
  out.push(
    `SET SESSION sql_mode = '${SQL_MODE}', time_zone = '+00:00', collation_connection = 'utf8mb4_0900_bin', autocommit = 0, ` +
      '@n24_run = 1, @n24_spots = 0, @n24_hist = 0, @n24_lock = NULL, @n24_ok = 0;',
  );
  its.forEach((it, k) => {
    const id = q(it.spotId);
    const guard = `id = ${id} AND images = ${jsonArray(it.oldImages)} AND @n24_run = 1`;
    out.push(`-- spot ${k + 1}/${its.length} (画像 ${it.oldImages.length})`);
    out.push(`SELECT id FROM spots WHERE id = ${id} FOR UPDATE INTO @n24_lock;`);
    it.oldImages.forEach((oldUrl, i) => {
      for (let pos = 0; pos < MAX_IMAGE_INDEX; pos++) {
        out.push(
          `UPDATE spot_history SET snapshot = JSON_SET(snapshot, '$.images[${pos}]', ${q(it.newImages[i])}) ` +
            `WHERE spot_id = ${id} AND @n24_run = 1 AND JSON_EXTRACT(snapshot, '$.images[${pos}]') = ${jsonString(oldUrl)};`,
        );
      }
    });
    out.push('INSERT INTO spot_history (id, spot_id, snapshot, operation)');
    out.push(
      "  SELECT UUID(), id, JSON_OBJECT('id', id, 'title', title, 'description', description, 'rating', rating,",
    );
    out.push("    'best_time', best_time, 'lat', lat, 'lng', lng, 'audience_attributes', audience_attributes,");
    out.push("    'car_accessibility', car_accessibility, 'images', images,");
    out.push("    'created_at', DATE_FORMAT(created_at, '%Y-%m-%dT%H:%i:%s.%f+00:00'),");
    out.push("    'updated_at', DATE_FORMAT(updated_at, '%Y-%m-%dT%H:%i:%s.%f+00:00')), 'UPDATE'");
    out.push(`  FROM spots WHERE ${guard};`);
    out.push('SET @n24_hist = @n24_hist + ROW_COUNT();');
    out.push(`UPDATE spots SET images = ${jsonArray(it.newImages)}, updated_at = CURRENT_TIMESTAMP(6) WHERE ${guard};`);
    out.push('SET @n24_spots = @n24_spots + ROW_COUNT();');
  });
  const c = countSql(its);
  // 照らし: この流しで替えた spots の行と書いた履歴の行が、どちらも回の spot の数 / 回の spot の画像は全部が新しい URL で、数が合う / 古い URL を指す spots の行は 0 / 回の spot の履歴に古い URL が残るのは、
  // いま書いた「変える前の行」の分 (= 画像の数) だけ (前からある履歴の古い URL は替わった)
  const cond = [
    '@n24_run = 1',
    `@n24_spots = ${its.length}`,
    `@n24_hist = ${its.length}`,
    `(${c.batchSpots}) = ${its.length}`,
    `(${c.batchImagesTotal}) = ${images}`,
    `(${c.batchImagesNew}) = ${images}`,
    `(${c.oldInSpots}) = 0`,
    `(${c.oldInHistory}) = ${images}`,
  ].join('\n  AND ');
  out.push('-- 照らし: 合えば COMMIT、合わなければ ROLLBACK (サーバーの側で選ぶ)');
  out.push(`SET @n24_ok = IF(\n  ${cond},\n  1, 0);`);
  out.push("SET @n24_end = IF(@n24_ok = 1, 'COMMIT', 'ROLLBACK');");
  out.push('PREPARE n24_end FROM @n24_end;');
  out.push('EXECUTE n24_end;');
  out.push('DEALLOCATE PREPARE n24_end;');
  out.push('-- 確定の後なら何もしない。PREPARE が通らなかったときは取り消す (次の autocommit = 1 を確定にしない)');
  out.push('ROLLBACK;');
  out.push('SET SESSION autocommit = 1;');
  out.push(`-- 合わなかったときは、取り消した後に誤りを出して止める (無い表 ${guardTable} を読む)`);
  out.push(`SET @n24_fail = IF(@n24_ok = 1, 'DO 0', 'SELECT 1 FROM ${guardTable}');`);
  out.push('PREPARE n24_fail FROM @n24_fail;');
  out.push('EXECUTE n24_fail;');
  out.push('DEALLOCATE PREPARE n24_fail;');
  return { sql: out.join('\n') + '\n', spots: its.length, images, guardName, guardTable };
}

/** 照らしの SQL (読むだけ。数だけを出す)。前向きの向きの items を受け、古い・新しいの両方の数を出す */
export function verifySql({ batch, items }) {
  if (!/^[A-Za-z0-9-]{1,20}$/.test(batch)) throw new Error('回の名の形が違う');
  validateItems(items);
  const c = countSql(items);
  const imgs = "JSON_TABLE(spots.images, '$[*]' COLUMNS (url TEXT PATH '$')) AS j";
  const rows = [
    ['batch_spots', c.batchSpots],
    ['batch_images_total', c.batchImagesTotal],
    ['batch_images_new', c.batchImagesNew],
    ['batch_images_old', c.batchImagesOld],
    ['old_in_spots', c.oldInSpots],
    ['old_in_history', c.oldInHistory],
    ['new_in_history', c.newInHistory],
    ['old_in_history_all', c.oldInHistoryAll],
    ['new_in_history_all', c.newInHistoryAll],
    ['all_images_total', 'SELECT COALESCE(SUM(JSON_LENGTH(images)), 0) FROM spots'],
    [
      'all_images_not_new_form',
      `SELECT COUNT(*) FROM spots, ${imgs} WHERE j.url NOT REGEXP '/spots/[0-9]{13}-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.]jpg$'`,
    ],
  ];
  return (
    [
      `-- #24・#26 回 ${batch} の照らし (読むだけ。数だけを出す)`,
      'SET NAMES utf8mb4 COLLATE utf8mb4_0900_bin;',
      rows.map(([k, s]) => `SELECT ${q(k)} AS k, (${s}) AS n`).join('\nUNION ALL ') + ';',
    ].join('\n') + '\n'
  );
}
