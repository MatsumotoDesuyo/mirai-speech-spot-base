'use server';

import {
  CreateSpotUseCase,
  AuthenticationError,
  ImageLimitError,
  InvalidImageUrlError,
} from '@/application/usecases/CreateSpotUseCase';
import { UpdateSpotUseCase, SpotImagesChangedError } from '@/application/usecases/UpdateSpotUseCase';
import { DeleteSpotUseCase, AdminAuthenticationError, SpotNotFoundError } from '@/application/usecases/DeleteSpotUseCase';
import { INVALID_ARGUMENTS_MESSAGE, ValidationError } from '@/domain/models/ValidationError';
import { getSpotRepository } from '@/infrastructure/repositories';
import { generatePresignedUploadUrl } from '@/lib/r2/client';
import {
  BrokenInputError,
  messageForUnexpectedError,
  reportUnexpectedError,
  UNEXPECTED_ERROR_MESSAGE,
} from '@/lib/observability/unexpectedError';
import { ApiResponse } from '@/types/spot';

const MAX_IMAGES = 10;

/**
 * 投稿と編集で想定した誤り (認証・入力・編集の途中で消されたスポット・地図の頁が一覧を読んだ後に変わった画像)。文言は利用者向けで、そのまま返す。Sentry には送らない (#88・#121・#123)。
 * ほかの誤りは想定外として、reportUnexpectedError で stdout と Sentry に送る。
 */
function isExpectedSpotFormError(err: unknown): err is Error {
  return (
    err instanceof AuthenticationError ||
    err instanceof ImageLimitError ||
    err instanceof InvalidImageUrlError ||
    err instanceof ValidationError ||
    err instanceof SpotNotFoundError ||
    err instanceof SpotImagesChangedError
  );
}

/**
 * 引数の形を照らす (#88 のレビュー 1 回目の必須 2)。Server Action は誰でも、どの値でも呼べるので、
 * 合言葉を照らす前に引数の形で想定外の誤り (TypeError など) が起きないよう、形が違えば入力の誤り (ValidationError) にする。
 */
function assertArguments(ok: boolean): void {
  if (!ok) throw new ValidationError(INVALID_ARGUMENTS_MESSAGE);
}

function isUploadFileList(files: unknown): files is { fileName: string; mimeType: string }[] {
  return (
    Array.isArray(files) &&
    files.every(
      (file) =>
        file !== null &&
        typeof file === 'object' &&
        typeof (file as { fileName?: unknown }).fileName === 'string' &&
        typeof (file as { mimeType?: unknown }).mimeType === 'string',
    )
  );
}

/** 投稿と編集の FormData か (FormData で、値が字だけ。画像は R2 に直に上げるので、ファイルは来ない) */
function isSpotFormData(formData: unknown): formData is FormData {
  return formData instanceof FormData && [...formData.values()].every((value) => typeof value === 'string');
}

/**
 * FormData の JSON の欄を読む。字が壊れていれば BrokenInputError (#88)。
 * fallback を渡した欄は、空か無ければ fallback を読む (前と同じ)。
 */
function parseJsonField(formData: FormData, name: string, fallback?: string): unknown {
  const raw = formData.get(name) as string;
  const text = fallback === undefined ? raw : raw || fallback;
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new BrokenInputError(`${name} の JSON の字を読めない`, { cause: err });
  }
}

export async function getUploadUrls(
  passcode: string,
  files: { fileName: string; mimeType: string }[],
): Promise<ApiResponse<{ uploadUrl: string; publicUrl: string }[]>> {
  try {
    assertArguments(typeof passcode === 'string' && isUploadFileList(files));
    if (passcode !== process.env.PASSCODE!) {
      throw new AuthenticationError('パスコードが正しくありません');
    }

    if (files.length > MAX_IMAGES) {
      return { success: false, error: `画像は最大${MAX_IMAGES}枚までです` };
    }

    if (files.length === 0) {
      return { success: true, data: [] };
    }

    const results = await Promise.all(
      files.map(async (file) => {
        const { uploadUrl, publicUrl } = await generatePresignedUploadUrl(
          file.fileName,
          file.mimeType,
        );
        return { uploadUrl, publicUrl };
      }),
    );

    return { success: true, data: results };
  } catch (err) {
    if (err instanceof AuthenticationError || err instanceof ValidationError) {
      return { success: false, error: err.message };
    }
    // 想定外 (署名の SDK の誤り・エンジンの誤り)。SDK の文言は内部の値を含みうるので、利用者には決まった文言だけを返す (#88)
    reportUnexpectedError('upload-urls', err);
    return { success: false, error: UNEXPECTED_ERROR_MESSAGE };
  }
}

export async function createSpot(formData: FormData): Promise<ApiResponse<{ id: string }>> {
  try {
    assertArguments(isSpotFormData(formData));
    const passcode = formData.get('passcode') as string;
    const title = formData.get('title') as string;
    const description = formData.get('description') as string;
    const rating = parseInt(formData.get('rating') as string, 10);
    const lat = parseFloat(formData.get('lat') as string);
    const lng = parseFloat(formData.get('lng') as string);
    const bestTime = parseJsonField(formData, 'bestTime') as number[];
    const audienceAttributes = parseJsonField(formData, 'audienceAttributes') as string[];
    // 合言葉を知る者の送りでも、配列でない値で想定外の誤り (TypeError) を起こさせない (#88 のレビュー 2 回目の任意 3)
    assertArguments(Array.isArray(bestTime) && Array.isArray(audienceAttributes));
    const carAccessibility = formData.get('carAccessibility') as string;
    const imageUrls = parseJsonField(formData, 'imageUrls', '[]') as string[];

    const useCase = new CreateSpotUseCase(
      getSpotRepository(),
      process.env.PASSCODE!,
      process.env.NEXT_PUBLIC_R2_PUBLIC_URL,
    );
    const result = await useCase.execute({
      passcode, title, description, rating, lat, lng,
      bestTime, audienceAttributes, carAccessibility, imageUrls,
    });

    return { success: true, data: result };
  } catch (err) {
    if (isExpectedSpotFormError(err)) {
      return { success: false, error: err.message };
    }
    reportUnexpectedError('spot-create', err);
    return { success: false, error: messageForUnexpectedError(err) };
  }
}

export async function deleteSpot(
  spotId: string,
  adminPassword: string
): Promise<ApiResponse> {
  try {
    assertArguments(typeof spotId === 'string' && typeof adminPassword === 'string');
    const useCase = new DeleteSpotUseCase(getSpotRepository(), process.env.ADMIN_PASSWORD!);
    await useCase.execute(spotId, adminPassword);
    return { success: true };
  } catch (err) {
    if (err instanceof AdminAuthenticationError || err instanceof ValidationError || err instanceof SpotNotFoundError) {
      return { success: false, error: err.message };
    }
    reportUnexpectedError('spot-delete', err);
    return { success: false, error: messageForUnexpectedError(err) };
  }
}

export async function updateSpot(formData: FormData): Promise<ApiResponse<{ id: string }>> {
  try {
    assertArguments(isSpotFormData(formData));
    const passcode = formData.get('passcode') as string;
    const spotId = formData.get('spotId') as string;
    const title = formData.get('title') as string;
    const description = formData.get('description') as string;
    const rating = parseInt(formData.get('rating') as string, 10);
    const lat = parseFloat(formData.get('lat') as string);
    const lng = parseFloat(formData.get('lng') as string);
    const bestTime = parseJsonField(formData, 'bestTime') as number[];
    const audienceAttributes = parseJsonField(formData, 'audienceAttributes') as string[];
    // 合言葉を知る者の送りでも、配列でない値で想定外の誤り (TypeError) を起こさせない (#88 のレビュー 2 回目の任意 3)
    assertArguments(Array.isArray(bestTime) && Array.isArray(audienceAttributes));
    const carAccessibility = formData.get('carAccessibility') as string;
    const existingImages = parseJsonField(formData, 'existingImages', '[]') as string[];
    const imageUrls = parseJsonField(formData, 'imageUrls', '[]') as string[];

    const useCase = new UpdateSpotUseCase(
      getSpotRepository(),
      process.env.PASSCODE!,
      process.env.NEXT_PUBLIC_R2_PUBLIC_URL,
    );
    const result = await useCase.execute({
      passcode, spotId, title, description, rating, lat, lng,
      bestTime, audienceAttributes, carAccessibility, existingImages, newImageUrls: imageUrls,
    });

    return { success: true, data: result };
  } catch (err) {
    if (isExpectedSpotFormError(err)) {
      return { success: false, error: err.message };
    }
    reportUnexpectedError('spot-update', err);
    return { success: false, error: messageForUnexpectedError(err) };
  }
}
