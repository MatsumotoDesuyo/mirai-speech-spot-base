import type { Pool, PoolConnection } from 'mysql2/promise';

/**
 * 1 つの transaction の中で fn を流す (#73)。fn が投げたら ROLLBACK し、同じ誤りを投げ直す。
 * どの道でも接続は pool に返す。
 */
export async function inTransaction<T>(pool: Pool, fn: (connection: PoolConnection) => Promise<T>): Promise<T> {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const result = await fn(connection);
    await connection.commit();
    return result;
  } catch (err) {
    try {
      await connection.rollback();
    } catch {
      // ROLLBACK の失敗は、元の誤りを隠さない (接続が切れていれば、MySQL の側で transaction は取り消される)
    }
    throw err;
  } finally {
    connection.release();
  }
}
