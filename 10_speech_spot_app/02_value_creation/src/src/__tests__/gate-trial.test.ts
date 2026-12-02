// 試しの PR (#69) の仮のファイル。門 ci が閉じることを見るために、わざと落とす。merge しない。
import { describe, it, expect } from 'vitest';

describe('gate trial (#69)', () => {
  it('fails on purpose', () => {
    expect(1).toBe(2);
  });
});
