import assert from 'node:assert/strict';
import test from 'node:test';

import { FileStore, FILE_STORE_LIMITS } from '../worker/src/do/FileStore.ts';
import {
  assertUploadStorageCapacity,
  UPLOAD_STORAGE_CAPACITY_ERROR,
} from '../worker/src/api/upload.js';
import {
  fileStoreShardName,
  getStoredFile,
  putStoredFile,
} from '../worker/src/file-storage.js';
import { getFileStorage, hasFileStorage } from '../worker/src/storage/index.ts';
import { directEnabled, uploadLimits } from '../worker/src/storage/direct-config.ts';

function harness() {
  const values = new Map();
  const storage = {
    async get(key) { return values.get(key); },
    async put(key, value) { values.set(key, value); },
    async delete(key) {
      if (Array.isArray(key)) {
        let deleted = 0;
        for (const item of key) deleted += values.delete(item) ? 1 : 0;
        return deleted;
      }
      return values.delete(key);
    },
  };
  const object = new FileStore({ storage });
  const names = [];
  const namespace = {
    idFromName(name) { names.push(name); return name; },
    get() { return { fetch: (request) => object.fetch(request) }; },
  };
  return { env: { FILE_STORE: namespace }, names, values };
}

test('unified storage routes existing Durable Object attachments through read, write and delete', async () => {
  const h = harness();
  const key = '42/1792214400000-example.bin';
  const source = Uint8Array.from([9, 8, 7, 6]);
  assert.equal(hasFileStorage(h.env), true);
  // The existing bucket binding must not redirect files away from their shard.
  const env = { ...h.env, FILES: {} };
  const storage = getFileStorage(env);
  await putStoredFile(h.env, key, source);
  const stored = await storage.get(key);
  assert.deepEqual(new Uint8Array(await stored.arrayBuffer()), source);
  assert.equal(stored.uploaded instanceof Date, true);
  assert.deepEqual(h.names, ['user:42:2026-10-17', 'user:42:2026-10-17']);
  await storage.delete(key);
  assert.equal(await getStoredFile(h.env, key), null);
  await storage.put(key, source);
  assert.deepEqual(new Uint8Array(await (await getStoredFile(h.env, key)).arrayBuffer()), source);
});

test('Durable Object deployments cannot advertise a larger upload or switch to direct R2', async () => {
  const { env } = harness();
  Object.assign(env, {
    FILES: {},
    EDGECHAT_R2_DIRECT: 'configured',
    EDGECHAT_FILE_WRAPPING: 'configured',
    DB: { prepare: () => ({ first: async () => ({ setting_value: '20971520' }) }) },
  });
  assert.equal(directEnabled(env), false);
  assert.deepEqual(await uploadLimits(env), { bytes: 1310720, proxyBytes: 1310720, maximum: 1310720 });
});

test('Durable Object attachment storage rejects direct oversized writes', async () => {
  const h = harness();
  const oversized = new Uint8Array(FILE_STORE_LIMITS.maxStoredBytes + 1);
  await assert.rejects(
    () => putStoredFile(h.env, '1/1792214400000-big.bin', oversized),
    /附件存储写入失败 \(413\)/,
  );
  assert.equal(h.values.size, 0);
});

test('attachment shards isolate users and UTC upload days', () => {
  assert.equal(fileStoreShardName('1/1792214400000-a.webp'), 'user:1:2026-10-17');
  assert.equal(fileStoreShardName('2/1792214400000-a.webp'), 'user:2:2026-10-17');
  assert.equal(fileStoreShardName('telegram/-1001/9-a.ogg'), 'telegram:-1001:legacy');
});

test('attachment storage stops below the Cloudflare account limit and recovers after cleanup', async () => {
  let storedBytes = 2_998_000_000;
  const env = {
    FILE_STORAGE_BUDGET_BYTES: '3000000000',
    DB: {
      prepare() {
        return { first: async () => ({ stored_bytes: storedBytes }) };
      },
    },
  };
  await assertUploadStorageCapacity(env, 1_000_000);
  await assert.rejects(
    () => assertUploadStorageCapacity(env, 3_000_000),
    new RegExp(UPLOAD_STORAGE_CAPACITY_ERROR),
  );
  storedBytes = 1_000_000;
  await assertUploadStorageCapacity(env, 1_310_720);
});
