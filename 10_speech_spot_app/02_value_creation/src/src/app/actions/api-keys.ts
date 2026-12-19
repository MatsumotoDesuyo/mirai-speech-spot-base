'use server';

import {
  CreateApiKeyUseCase,
  ListApiKeysUseCase,
  ToggleApiKeyUseCase,
  ApiAdminAuthError,
} from '@/application/usecases/ApiKeyUseCases';
import { ValidationError } from '@/domain/models/ValidationError';
import { getApiKeyRepository } from '@/infrastructure/repositories';
import { messageForUnexpectedError, reportUnexpectedError } from '@/lib/observability/unexpectedError';
import type { ApiResponse, ApiKeyWithUsage } from '@/types/spot';

export async function createApiKey(
  appName: string,
  passcode: string
): Promise<ApiResponse<{ api_key: string; prefix: string }>> {
  try {
    const useCase = new CreateApiKeyUseCase(getApiKeyRepository(), process.env.API_ADMIN_PASSCODE!);
    const result = await useCase.execute(appName, passcode);
    return { success: true, data: { api_key: result.apiKey, prefix: result.prefix } };
  } catch (err) {
    if (err instanceof ApiAdminAuthError || err instanceof ValidationError) {
      return { success: false, error: err.message };
    }
    reportUnexpectedError('apikey-create', err);
    return { success: false, error: messageForUnexpectedError(err) };
  }
}

export async function listApiKeys(
  passcode: string
): Promise<ApiResponse<ApiKeyWithUsage[]>> {
  try {
    const useCase = new ListApiKeysUseCase(getApiKeyRepository(), process.env.API_ADMIN_PASSCODE!);
    const keys = await useCase.execute(passcode);

    // ドメイン型 → API型に変換 (camelCase → snake_case)
    const mapped: ApiKeyWithUsage[] = keys.map((k) => ({
      id: k.id,
      app_name: k.appName,
      api_key_hash: k.keyHash,
      api_key_prefix: k.keyPrefix,
      is_active: k.isActive,
      created_at: k.createdAt,
      updated_at: k.updatedAt,
      today_access_count: k.todayAccessCount,
    }));

    return { success: true, data: mapped };
  } catch (err) {
    if (err instanceof ApiAdminAuthError) {
      return { success: false, error: err.message };
    }
    reportUnexpectedError('apikey-list', err);
    return { success: false, error: messageForUnexpectedError(err) };
  }
}

export async function toggleApiKey(
  keyId: string,
  isActive: boolean,
  passcode: string
): Promise<ApiResponse> {
  try {
    const useCase = new ToggleApiKeyUseCase(getApiKeyRepository(), process.env.API_ADMIN_PASSCODE!);
    await useCase.execute(keyId, isActive, passcode);
    return { success: true };
  } catch (err) {
    if (err instanceof ApiAdminAuthError) {
      return { success: false, error: err.message };
    }
    reportUnexpectedError('apikey-toggle', err);
    return { success: false, error: messageForUnexpectedError(err) };
  }
}
