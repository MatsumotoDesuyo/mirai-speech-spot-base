-- ===========================================
-- 0001: 表 4 つと、当てた migration の記録 (#73。platform の MySQL 8.4)
-- ===========================================
-- 当て方 (人の手。merge やアプリの起動では当たらない):
--   mysql --default-character-set=utf8mb4 -h <DB_HOST> -P <DB_PORT> -u <DB_USER> -p <DB_NAME> < db/migrations/0001_init.sql
--   当てるのは platform の利用者 (speech_spots だけに 9 種の権限)。影の database は使わない。
-- 前提: database speech_spots の既定は utf8mb4 / utf8mb4_0900_bin (表と列は、これを受け継ぐ)。
-- DDL は transaction に入らない。途中で止まったら、schema_migrations と SHOW TABLES で、どこまで当たったかを読む。
-- 同じ版を 2 回当てると、最後の INSERT が主キーで止まる (CREATE TABLE は先に止まる)。
-- 今の Postgres (supabase/schema.sql) との対応と、変えた所の理由は 02_engineering/01_architecture/DatabaseSchema.md。

SET NAMES utf8mb4 COLLATE utf8mb4_0900_bin;
SET time_zone = '+00:00';

-- 当てた migration の記録
CREATE TABLE schema_migrations (
  version VARCHAR(32) NOT NULL PRIMARY KEY,
  applied_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
);

-- 1. spots (コアデータ)
-- id はアプリが入れる (crypto.randomUUID() の v4)。MySQL の UUID() は v1 (時刻と機器の番号) なので既定にしない
CREATE TABLE spots (
  id CHAR(36) NOT NULL PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NULL,
  rating SMALLINT NOT NULL,
  best_time JSON NULL,
  lat DOUBLE NOT NULL,
  lng DOUBLE NOT NULL,
  audience_attributes JSON NULL,
  car_accessibility VARCHAR(16) NOT NULL,
  images JSON NOT NULL DEFAULT (JSON_ARRAY()),
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  CONSTRAINT spots_rating_check CHECK (rating >= 1 AND rating <= 10),
  CONSTRAINT spots_car_accessibility_check CHECK (car_accessibility IN ('allowed', 'brief_stop', 'not_allowed')),
  CONSTRAINT spots_best_time_array CHECK (best_time IS NULL OR JSON_TYPE(best_time) = 'ARRAY'),
  CONSTRAINT spots_audience_attributes_array CHECK (audience_attributes IS NULL OR JSON_TYPE(audience_attributes) = 'ARRAY'),
  CONSTRAINT spots_images_array CHECK (JSON_TYPE(images) = 'ARRAY'),
  INDEX idx_spots_rating (rating),
  INDEX idx_spots_location (lat, lng)
);

-- 2. spot_history (履歴・監査ログ)
-- 書くのはアプリ (src/infrastructure/repositories/MySqlSpotRepository.ts) の transaction。前は trigger だった
-- spot_id に FK は付けない (消えた spot の履歴も残す。前と同じ)
CREATE TABLE spot_history (
  id CHAR(36) NOT NULL PRIMARY KEY,
  spot_id CHAR(36) NOT NULL,
  snapshot JSON NOT NULL,
  operation VARCHAR(6) NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  CONSTRAINT spot_history_operation_check CHECK (operation IN ('INSERT', 'UPDATE', 'DELETE')),
  INDEX idx_spot_history_spot_id (spot_id)
);

-- 3. api_keys (API キーの管理)
-- api_key_hash は SHA-256 の 16 進 (64 字)。UNIQUE の索引が、前の idx_api_keys_hash の働きも持つ
CREATE TABLE api_keys (
  id CHAR(36) NOT NULL PRIMARY KEY,
  app_name TEXT NOT NULL,
  api_key_hash CHAR(64) NOT NULL,
  api_key_prefix VARCHAR(32) NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  CONSTRAINT api_keys_api_key_hash_key UNIQUE (api_key_hash),
  INDEX idx_api_keys_active (is_active)
);

-- 4. api_access_logs (利用ログ・レート制限)
CREATE TABLE api_access_logs (
  id CHAR(36) NOT NULL PRIMARY KEY,
  api_key_id CHAR(36) NOT NULL,
  accessed_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  response_status SMALLINT NOT NULL,
  ip_address TEXT NULL,
  CONSTRAINT api_access_logs_api_key_id_fkey FOREIGN KEY (api_key_id) REFERENCES api_keys (id),
  INDEX idx_api_access_logs_key_id (api_key_id),
  INDEX idx_api_access_logs_accessed_at (accessed_at),
  INDEX idx_api_access_logs_rate_limit (api_key_id, accessed_at, response_status)
);

INSERT INTO schema_migrations (version) VALUES ('0001');
