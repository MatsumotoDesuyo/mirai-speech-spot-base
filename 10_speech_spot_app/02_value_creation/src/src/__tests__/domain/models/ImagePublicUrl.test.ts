import { describe, it, expect } from 'vitest';
import { ImagePublicUrl } from '@/domain/models/spot/ImagePublicUrl';

describe('ImagePublicUrl Value Object (R-SV-09)', () => {
  describe('parse', () => {
    it('http と https の URL を読める', () => {
      expect(ImagePublicUrl.parse('https://r2.example.com')).not.toBeNull();
      expect(ImagePublicUrl.parse('http://localhost')).not.toBeNull();
    });

    it('無い値・URL でない値・http と https 以外は null', () => {
      for (const value of [undefined, null, '', 'not a url', 'ftp://r2.example.com', 'data:image/png;base64,AAAA']) {
        expect(ImagePublicUrl.parse(value)).toBeNull();
      }
    });
  });

  describe('contains: 下にある', () => {
    it('origin が同じで、path が公開の URL の下にある', () => {
      const base = ImagePublicUrl.parse('https://r2.example.com')!;
      expect(base.contains('https://r2.example.com/spots/1700000000000-a.jpg')).toBe(true);
    });

    it('公開の URL の末尾の / の有無と、getPublicUrl が作る // を問わない', () => {
      const withSlash = ImagePublicUrl.parse('https://r2.example.com/')!;
      expect(withSlash.contains('https://r2.example.com/spots/a.jpg')).toBe(true);
      expect(withSlash.contains('https://r2.example.com//spots/a.jpg')).toBe(true);
    });

    it('公開の URL が path を持つときは、その path の下だけ', () => {
      const base = ImagePublicUrl.parse('https://cdn.example.com/images')!;
      expect(base.contains('https://cdn.example.com/images/spots/a.jpg')).toBe(true);
      expect(base.contains('https://cdn.example.com/other/spots/a.jpg')).toBe(false);
      expect(base.contains('https://cdn.example.com/imagesX/spots/a.jpg')).toBe(false);
    });

    it('host の大文字と小文字は問わない (URL として同じ)', () => {
      const base = ImagePublicUrl.parse('https://r2.example.com')!;
      expect(base.contains('https://R2.Example.com/spots/a.jpg')).toBe(true);
    });
  });

  describe('contains: 下に無い', () => {
    const base = ImagePublicUrl.parse('https://r2.example.com')!;

    it('host が違う', () => {
      expect(base.contains('https://images.example.org/spots/a.jpg')).toBe(false);
      expect(base.contains('https://r2.example.com.example.org/spots/a.jpg')).toBe(false);
    });

    it('protocol か port が違う', () => {
      expect(base.contains('http://r2.example.com/spots/a.jpg')).toBe(false);
      expect(base.contains('https://r2.example.com:8443/spots/a.jpg')).toBe(false);
    });

    it('利用者の名前か合言葉を持つ', () => {
      expect(base.contains('https://user@r2.example.com/spots/a.jpg')).toBe(false);
      expect(base.contains('https://user:pass@r2.example.com/spots/a.jpg')).toBe(false);
    });

    it('公開の URL そのもの (下に何も無い)', () => {
      expect(base.contains('https://r2.example.com')).toBe(false);
      expect(base.contains('https://r2.example.com/')).toBe(false);
    });

    it('URL でない値と、http と https 以外', () => {
      for (const value of ['', 'spots/a.jpg', '/spots/a.jpg', 'javascript:alert(1)', 'data:image/png;base64,AAAA']) {
        expect(base.contains(value)).toBe(false);
      }
    });
  });
});
