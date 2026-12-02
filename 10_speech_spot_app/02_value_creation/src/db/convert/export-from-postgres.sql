-- ===========================================
-- 切り替え (my-server#1101 §12 の順 9) のデータの書き出し: Supabase (Postgres) の 4 表を、1 行 1 JSON で書き出す (#73)
-- ===========================================
-- 流す先: 書き込みを止めた後の Supabase の dump を戻した、使い捨ての Postgres (本番の Supabase に直に流さない)。
-- 流し方 (出力は利用者の IP と API キーの hash を含む。repo に入れない。扱いは platform の dump と同じ):
--   psql -X -At -v ON_ERROR_STOP=1 -f db/convert/export-from-postgres.sql <接続> > export.jsonl
-- 出力: 各行が {"table": "<表>", "row": <row_to_json の行>}。最後の 4 行は {"table": "_counts", ...} (表ごとの行の数)。
-- 次の段: node db/convert/to-mysql.mjs export.jsonl > import.sql (同じフォルダの to-mysql.mjs)。

\set QUIET on
SET TIME ZONE 'UTC';
SET datestyle = 'ISO, YMD';
-- 浮動小数 (lat・lng) を、値が変わらない桁まで書く (既定が 0 だと 15 桁に丸まる。Supabase のイメージは 0 だった)
SET extra_float_digits = 3;
-- 書き出しの間に行が変わらないよう、1 つの読みの transaction にする
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;

SELECT json_build_object('table', 'spots', 'row', row_to_json(t)) FROM spots t ORDER BY t.created_at, t.id;
SELECT json_build_object('table', 'spot_history', 'row', row_to_json(t)) FROM spot_history t ORDER BY t.created_at, t.id;
SELECT json_build_object('table', 'api_keys', 'row', row_to_json(t)) FROM api_keys t ORDER BY t.created_at, t.id;
SELECT json_build_object('table', 'api_access_logs', 'row', row_to_json(t)) FROM api_access_logs t ORDER BY t.accessed_at, t.id;

SELECT json_build_object('table', '_counts', 'name', 'spots', 'count', (SELECT count(*) FROM spots));
SELECT json_build_object('table', '_counts', 'name', 'spot_history', 'count', (SELECT count(*) FROM spot_history));
SELECT json_build_object('table', '_counts', 'name', 'api_keys', 'count', (SELECT count(*) FROM api_keys));
SELECT json_build_object('table', '_counts', 'name', 'api_access_logs', 'count', (SELECT count(*) FROM api_access_logs));

COMMIT;
