/**
 * 振る舞いテスト: API キーの管理の画面 (/admin/api-keys) で、操作が誤りを投げたとき (#10)
 *
 * 仕様根拠:
 *   - ExternalApi の「APIキー管理」(操作に失敗したら画面に知らせ、押せる形に戻す)
 *
 * Server Action は、想定した誤りを { success: false, error } で返す。ここで見るのは、返らずに投げられる形
 * (通信が切れた・応答が 500 など) と、クリップボードに書けない形。
 *
 * テストの環境は node (DOM は無い)。頁の部品を関数として呼び、useState を小さな置き場に差し替えて、返った要素の木から
 * 押す所 (onSubmit・onClick) と出ている字を読む。中の部品 (Card・Button など) は描かない。
 */
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  /** useState の値の置き場 (呼ばれた順)。描くたびに頭から読む */
  states: [] as unknown[],
  cursor: 0,
  createApiKey: vi.fn(),
  listApiKeys: vi.fn(),
  toggleApiKey: vi.fn(),
  writeText: vi.fn(),
}));

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  useState: (initial: unknown) => {
    const i = mocks.cursor++;
    if (!(i in mocks.states)) mocks.states[i] = initial;
    return [mocks.states[i], (next: unknown) => (mocks.states[i] = next)];
  },
  useCallback: (fn: unknown) => fn,
}));
vi.mock('@/app/actions/api-keys', () => ({
  createApiKey: mocks.createApiKey,
  listApiKeys: mocks.listApiKeys,
  toggleApiKey: mocks.toggleApiKey,
}));

const { default: ApiKeysPage } = await import('@/app/admin/api-keys/page');

const UNEXPECTED = '予期せぬエラーが発生しました';
const NEW_KEY = 'mssb_made-up-key-for-test';
const row = { id: 'k1', app_name: '作り物のアプリ', is_active: true, created_at: '2026-01-01T00:00:00.000Z' };

type Element = ReactElement<Record<string, unknown> & { children?: ReactNode }>;

/** 今の状態で描く */
function render(): ReactNode {
  mocks.cursor = 0;
  return ApiKeysPage();
}
function elementsIn(node: ReactNode): Element[] {
  if (Array.isArray(node)) return node.flatMap((child: ReactNode) => elementsIn(child));
  if (!isValidElement<Element['props']>(node)) return [];
  return [node, ...elementsIn(node.props.children)];
}
function textIn(node: ReactNode): string {
  if (Array.isArray(node)) return node.map((child: ReactNode) => textIn(child)).join('');
  if (isValidElement<Element['props']>(node)) return textIn(node.props.children);
  return typeof node === 'string' || typeof node === 'number' ? String(node) : '';
}
/** 今の画面の要素の並び (木を頭からたどった順) と、出ている字 */
const elements = () => elementsIn(render());
const text = () => textIn(render());
/** 済んでいる Promise の続きを、全部流す */
const settle = () => new Promise((resolve) => setImmediate(resolve));

async function submit(): Promise<void> {
  const form = elements().find((el) => el.type === 'form');
  (form!.props.onSubmit as (e: unknown) => void)({ preventDefault: () => {} });
  await settle();
}
async function press(match: (el: Element) => boolean): Promise<void> {
  const target = elements().find((el) => typeof el.props.onClick === 'function' && match(el));
  (target!.props.onClick as () => void)();
  await settle();
}
const pressToggle = () => press((el) => el.props.title === '無効化');
const pressCopy = () => press((el) => el.props.variant === 'outline');
const createButton = () => elements().find((el) => el.props.type === 'submit')!;

/** 認証を済ませ、キーが 1 つ並んだ画面にする */
async function login(): Promise<void> {
  mocks.listApiKeys.mockResolvedValueOnce({ success: true, data: [row] });
  await submit();
  expect(text()).toContain('作り物のアプリ');
}

describe('API キーの管理の画面で、操作が誤りを投げたとき', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    mocks.states.length = 0;
    vi.stubGlobal('confirm', () => true);
    vi.stubGlobal('navigator', { clipboard: { writeText: mocks.writeText } });
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('認証: 知らせを出し、認証の画面のまま。もう一度押して通れば、知らせは消えて中に入る', async () => {
    mocks.listApiKeys.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await submit();
    expect(text()).toContain(UNEXPECTED);
    expect(text()).toContain('API管理 - 認証');

    await login();
    expect(text()).not.toContain(UNEXPECTED);
  });

  it('認証: 返ってきた誤り (合言葉の違いなど) の文言は、今までどおりそのまま出す', async () => {
    mocks.listApiKeys.mockResolvedValueOnce({ success: false, error: '返ってきた文言' });
    await submit();
    expect(text()).toContain('返ってきた文言');
    expect(text()).not.toContain(UNEXPECTED);
  });

  it('発行: 知らせを出し、発行のボタンを押せる形に戻す', async () => {
    await login();
    mocks.createApiKey.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await submit();
    expect(text()).toContain(UNEXPECTED);
    expect(createButton().props.disabled).toBe(false);
    expect(textIn(createButton())).toBe('発行');
  });

  it('発行できて、一覧の読み直しだけが投げたとき: 新しいキーは見せたまま知らせ、読み込み中のまま止まらない', async () => {
    await login();
    mocks.createApiKey.mockResolvedValueOnce({ success: true, data: { api_key: NEW_KEY, prefix: 'mssb_made' } });
    mocks.listApiKeys.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await submit();
    expect(text()).toContain(NEW_KEY);
    expect(text()).toContain(UNEXPECTED);
    expect(text()).not.toContain('読み込み中...');
    expect(createButton().props.disabled).toBe(false);
  });

  it('有効・無効の切り替え: 知らせを出し、一覧は残る', async () => {
    await login();
    mocks.toggleApiKey.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await pressToggle();
    expect(text()).toContain(UNEXPECTED);
    expect(text()).toContain('作り物のアプリ');
  });

  it('切り替えられて、一覧の読み直しだけが投げたとき: 知らせを出し、読み込み中のまま止まらない', async () => {
    await login();
    mocks.toggleApiKey.mockResolvedValueOnce({ success: true });
    mocks.listApiKeys.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await pressToggle();
    expect(text()).toContain(UNEXPECTED);
    expect(text()).not.toContain('読み込み中...');
  });

  it('新しいキーのコピー: 書けなければ知らせ、もう一度押して書ければ知らせは消える', async () => {
    await login();
    mocks.createApiKey.mockResolvedValueOnce({ success: true, data: { api_key: NEW_KEY, prefix: 'mssb_made' } });
    mocks.listApiKeys.mockResolvedValueOnce({ success: true, data: [row] });
    await submit();

    mocks.writeText.mockRejectedValueOnce(new Error('NotAllowedError'));
    await pressCopy();
    expect(text()).toContain(UNEXPECTED);

    mocks.writeText.mockResolvedValueOnce(undefined);
    await pressCopy();
    expect(mocks.writeText).toHaveBeenLastCalledWith(NEW_KEY);
    expect(text()).not.toContain(UNEXPECTED);
  });
});
