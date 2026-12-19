'use server';

import {
  CreateSpotUseCase,
  AuthenticationError,
  ImageLimitError,
  InvalidImageUrlError,
} from '@/application/usecases/CreateSpotUseCase';
import { UpdateSpotUseCase } from '@/application/usecases/UpdateSpotUseCase';
import { DeleteSpotUseCase, AdminAuthenticationError } from '@/application/usecases/DeleteSpotUseCase';
import { ValidationError } from '@/domain/models/ValidationError';
import { getSpotRepository } from '@/infrastructure/repositories';
import { generatePresignedUploadUrl } from '@/lib/r2/client';
import {
  messageForUnexpectedError,
  reportUnexpectedError,
  UNEXPECTED_ERROR_MESSAGE,
} from '@/lib/observability/unexpectedError';
import { ApiResponse } from '@/types/spot';

const MAX_IMAGES = 10;

/**
 * 投稿と編集で想定した誤り (認証・入力)。文言は利用者向けで、そのまま返す。Sentry には送らない (#88)。
 * ほかの誤りは想定外として、reportUnexpectedError で stdout と Sentry に送る。
 */
function isExpectedSpotFormError(err: unknown): err is Error {
  return (
    err instanceof AuthenticationError ||
    err instanceof ImageLimitError ||
    err instanceof InvalidImageUrlError ||
    err instanceof ValidationError
  );
}

export async function getUploadUrls(
  passcode: string,
  files: { fileName: string; mimeType: string }[],
): Promise<ApiResponse<{ uploadUrl: string; publicUrl: string }[]>> {
  try {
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
    if (err instanceof AuthenticationError) {
      return { success: false, error: err.message };
    }
    // 想定外 (署名の SDK の誤り・エンジンの誤り)。SDK の文言は内部の値を含みうるので、利用者には決まった文言だけを返す (#88)
    reportUnexpectedError('upload-urls', err);
    return { success: false, error: UNEXPECTED_ERROR_MESSAGE };
  }
}

export async function createSpot(formData: FormData): Promise<ApiResponse<{ id: string }>> {
  try {
    const passcode = formData.get('passcode') as string;
    const title = formData.get('title') as string;
    const description = formData.get('description') as string;
    const rating = parseInt(formData.get('rating') as string, 10);
    const lat = parseFloat(formData.get('lat') as string);
    const lng = parseFloat(formData.get('lng') as string);
    const bestTime = JSON.parse(formData.get('bestTime') as string) as number[];
    const audienceAttributes = JSON.parse(formData.get('audienceAttributes') as string) as string[];
    const carAccessibility = formData.get('carAccessibility') as string;
    const imageUrls = JSON.parse(formData.get('imageUrls') as string || '[]') as string[];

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
    const useCase = new DeleteSpotUseCase(getSpotRepository(), process.env.ADMIN_PASSWORD!);
    await useCase.execute(spotId, adminPassword);
    return { success: true };
  } catch (err) {
    if (err instanceof AdminAuthenticationError || err instanceof ValidationError) {
      return { success: false, error: err.message };
    }
    reportUnexpectedError('spot-delete', err);
    return { success: false, error: messageForUnexpectedError(err) };
  }
}

export async function updateSpot(formData: FormData): Promise<ApiResponse<{ id: string }>> {
  try {
    const passcode = formData.get('passcode') as string;
    const spotId = formData.get('spotId') as string;
    const title = formData.get('title') as string;
    const description = formData.get('description') as string;
    const rating = parseInt(formData.get('rating') as string, 10);
    const lat = parseFloat(formData.get('lat') as string);
    const lng = parseFloat(formData.get('lng') as string);
    const bestTime = JSON.parse(formData.get('bestTime') as string) as number[];
    const audienceAttributes = JSON.parse(formData.get('audienceAttributes') as string) as string[];
    const carAccessibility = formData.get('carAccessibility') as string;
    const existingImages = JSON.parse(formData.get('existingImages') as string || '[]') as string[];
    const imageUrls = JSON.parse(formData.get('imageUrls') as string || '[]') as string[];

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
