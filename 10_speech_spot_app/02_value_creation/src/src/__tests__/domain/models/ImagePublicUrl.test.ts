import { describe, it, expect } from 'vitest';
import { ImagePublicUrl } from '@/domain/models/spot/ImagePublicUrl';

describe('ImagePublicUrl Value Object (R-SV-09)', () => {
  describe('parse', () => {
    it('http と https の URL を読める', () => {
      expect(ImagePublicUrl.parse('https://r2.example.com')).not.toBeNull();
      expect(ImagePublicUrl.parse('http://localhost')).not.toBeNull();
    });

    it('無い値・URL でない値・http と https 以外・制御文字や \\ を含む値は null', () => {
      for (const value of [
        undefined,
        null,
        '',
        'not a url',
        'ftp://r2.example.com',
        'data:image/png;base64,AAAA',
        'https://r2.exa\tmple.com',
        'https://r2.example.com\\x',
      ]) {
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

    it('今ある画像の URL の形を受ける: 今の上げ方 (getUploadUrls。名前の英数字と . - のほかは _ に替わる)', () => {
      const base = ImagePublicUrl.parse('https://r2.example.com')!;
      for (const url of [
        'https://r2.example.com/spots/1764400000000-IMG_1234.jpg',
        'https://r2.example.com/spots/1764400000000-___-___.png',
        'https://r2.example.com/spots/1764400000000-photo.heic.jpg',
      ]) {
        expect(base.contains(url)).toBe(true);
      }
    });

    it('公開の URL + / の後ろの字は絞らない: 日本語・空白・# ? % @ を含む URL も受ける (host は前の字で決まる。今ある画像の key には無い字)', () => {
      const base = ImagePublicUrl.parse('https://r2.example.com')!;
      for (const url of [
        'https://r2.example.com/spots/1712345678901-写真 テスト.jpg',
        'https://r2.example.com/spots/1712345678901-スクリーンショット 2026-04-05 10.20.30.png',
        'https://r2.example.com/spots/1712345678901-a#1.jpg',
        'https://r2.example.com/spots/1712345678901-a?.jpg',
        'https://r2.example.com/spots/1712345678901-100%.jpg',
        'https://r2.example.com/spots/1712345678901-photo@2x.png',
      ]) {
        expect(base.contains(url)).toBe(true);
      }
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

    it('読み手によって host が変わる字 (ブラウザの読み方では公開の URL の host、ほかの読み方では別の host になりうる)', () => {
      for (const value of [
        'https://r2.example.com\\@evil.example/x.png',
        'https://r2.example.com\\spots\\a.jpg',
        'https://r2.exa\tmple.com/spots/a.jpg',
        'https://r2.example.com/spots/a\n.jpg',
        ' https://r2.example.com/spots/a.jpg',
        'https://ｒ2.example.com/spots/a.jpg',
        'https:r2.example.com/spots/a.jpg',
        'https:/r2.example.com/spots/a.jpg',
      ]) {
        expect(base.contains(value)).toBe(false);
      }
    });

    it('制御文字の端の値 (NUL・0x08・0x1f・DEL) を含む', () => {
      for (const ch of ['\u0000', '\u0008', '\u001f', '\u007f']) {
        expect(base.contains(`https://r2.example.com/spots/a${ch}.jpg`)).toBe(false);
      }
      // 制御文字の外のすぐ隣 (空白 0x20 と ~ 0x7e) は、名前の中なら受ける
      expect(base.contains('https://r2.example.com/spots/a .jpg')).toBe(true);
      expect(base.contains('https://r2.example.com/spots/a~.jpg')).toBe(true);
    });

    it('host の大文字と小文字の違いも、字のまま比べて拒む (今ある画像の URL は、公開の URL と同じ字で作られる)', () => {
      expect(base.contains('https://R2.Example.com/spots/a.jpg')).toBe(false);
    });

    it('字でない値 (入れ子の配列・数・null・オブジェクト)', () => {
      for (const value of [
        ['https://r2.example.com/spots/a.jpg', 'https://evil.example/x.png'],
        ['https://r2.example.com/spots/a.jpg'],
        1,
        null,
        undefined,
        { toString: () => 'https://r2.example.com/spots/a.jpg' },
      ]) {
        expect(base.contains(value)).toBe(false);
      }
    });
  });

  describe('keyOf: 置き場の key (#123 の掃除)', () => {
    it('下にある URL は、公開の URL + / の後ろの字を、直さずに返す。下に無ければ null', () => {
      const base = ImagePublicUrl.parse('https://r2.example.com/')!;
      expect(base.keyOf('https://r2.example.com/spots/1766400000000-a.jpg')).toBe('spots/1766400000000-a.jpg');
      expect(base.keyOf('https://r2.example.com/spots/写真 テスト%20.jpg')).toBe('spots/写真 テスト%20.jpg');
      expect(base.keyOf('https://r2.example.com//spots/a.jpg')).toBe('/spots/a.jpg');
      expect(
        ImagePublicUrl.parse('https://cdn.example.com/images')!.keyOf('https://cdn.example.com/images/spots/a.jpg'),
      ).toBe('spots/a.jpg');
      for (const value of [
        'https://images.example.org/spots/a.jpg',
        'https://r2.example.com',
        'https://r2.example.com/',
        1,
        null,
      ]) {
        expect(base.keyOf(value)).toBeNull();
      }
    });
  });
});
