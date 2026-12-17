import { deleteStoredFile, getStoredFile, putStoredFile } from '../file-storage.js';
import { ApiError } from '../errors.js';
import { parseS3Config, usesCustomS3 } from './s3-config.ts';
import { S3Storage } from './s3.ts';

const clients = new WeakMap<object, { value: string; storage: S3Storage }>();

type StorageEnv<T = unknown> = { FILES?: T; FILE_STORE?: unknown; EDGECHAT_S3?: string };

export function usesDurableFileStore(env: StorageEnv): boolean {
  return Boolean(env.FILE_STORE) && !usesCustomS3(env.EDGECHAT_S3);
}

export function hasFileStorage(env: StorageEnv): boolean {
  return usesCustomS3(env.EDGECHAT_S3) || Boolean(env.FILE_STORE || env.FILES);
}

function durableStorage(env: StorageEnv) {
  return {
    put: (key: string, bytes, options) => putStoredFile(env, key, bytes, options),
    get: (key: string) => getStoredFile(env, key),
    delete: (key: string) => deleteStoredFile(env, key),
  };
}

export function getObjectStorage<T>(env: StorageEnv<T>): T | S3Storage | undefined {
  if (!usesCustomS3(env.EDGECHAT_S3)) return env.FILES;
  const value = env.EDGECHAT_S3 as string;
  const cached = clients.get(env);
  if (cached?.value === value) return cached.storage;
  let storage: S3Storage;
  try {
    storage = new S3Storage(parseS3Config(value));
  } catch {
    // 配错时不能悄悄写回 R2，否则数据会散落两处，统计与清理也会失真。
    throw new ApiError('自定义 S3 配置无效，请联系管理员检查 EDGECHAT_S3', 503, 'storage_unavailable');
  }
  clients.set(env, { value, storage });
  return storage;
}

export function getFileStorage<T>(env: StorageEnv<T>) {
  return usesDurableFileStore(env) ? durableStorage(env) : getObjectStorage(env);
}
