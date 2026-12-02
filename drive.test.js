const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const { webcrypto, createHash } = require('node:crypto');

function fixture(email) {
  const files = new Map();
  const starts = new Map();
  const counts = { uploads: 0 };
  let sequence = 0;
  let requestedScope;
  const google = { accounts: { oauth2: { initTokenClient(options) {
    requestedScope = options.scope;
    return { requestAccessToken: () => options.callback({ access_token: 'drive-access', expires_in: 3600 }) };
  } } } };
  const context = vm.createContext({ google, URL, Blob, AbortSignal, Uint8Array, crypto: webcrypto,
    async fetch(input, init) {
      assert.equal(init.headers.Authorization, 'Bearer drive-access');
      const url = new URL(input);
      const id = url.pathname.split('/').at(-1);
      const json = value => Response.json(value);
      if (id === 'about') return json({ user: { emailAddress: email } });
      if (id === 'generateIds') return json({ ids: ['drive-' + ++sequence] });
      if (url.searchParams.has('upload_id')) {
        const info = starts.get(url.searchParams.get('upload_id'));
        files.set(info.id, { info, bytes: Buffer.from(await init.body.arrayBuffer()) });
        counts.uploads++;
        return json({ id: info.id });
      }
      if (url.searchParams.get('uploadType') === 'resumable') {
        const info = JSON.parse(init.body);
        starts.set(info.id, info);
        return new Response(null, { headers: { Location: 'https://www.googleapis.com/upload/drive/v3/files?upload_id=' + info.id } });
      }
      if (url.searchParams.get('uploadType') === 'multipart') {
        const body = await init.body.text();
        const [, raw, bytes] = body.match(/\r\n\r\n(\{.*\})\r\n.*\r\nContent-Type: application\/octet-stream\r\n\r\n([\s\S]*?)\r\n--wenura-/);
        const info = JSON.parse(raw);
        assert.deepEqual(info.parents, ['appDataFolder']);
        files.set(info.id, { info, bytes: Buffer.from(bytes) });
        counts.uploads++;
        return json({ id: info.id });
      }
      const stored = files.get(id);
      if (!stored) return new Response(null, { status: 404 });
      if (url.searchParams.get('alt') === 'media') return new Response(stored.bytes);
      return json({
        size: String(stored.bytes.length), appProperties: stored.info.appProperties,
        sha256Checksum: createHash('sha256').update(stored.bytes).digest('hex')
      });
    }
  });
  vm.runInContext(fs.readFileSync(require.resolve('./public/private-drive.js'), 'utf8'), context);
  return { create: context.WenuraDrive.create, counts, scope: () => requestedScope };
}

test('private Drive rejects an account different from the Firebase owner', async () => {
  const { create } = fixture('different@example.test');
  await assert.rejects(create('web-client', async () => 'owner@example.test').authorize(), { code: 'DRIVE_AUTH' });
});

test('private Drive uses limited scope, stable IDs, and resumable large file upload', async () => {
  const { create, counts, scope } = fixture('owner@example.test');
  const drive = create('web-client', async () => 'owner@example.test');
  await assert.rejects(drive.reserve(), { code: 'DRIVE_AUTH' });
  await drive.authorize();
  assert.equal(scope(), 'https://www.googleapis.com/auth/drive.appdata');
  const key = await drive.reserve();
  const blob = new Blob(['invoice test']);
  await drive.upload(key, 'upload-a', blob);
  await drive.upload(key, 'upload-a', blob);
  assert.equal(counts.uploads, 1);
  assert.equal(await (await drive.download(key)).text(), 'invoice test');
  const large = new Blob([new Uint8Array(6 * 1024 * 1024)]);
  const largeKey = await drive.reserve();
  await drive.upload(largeKey, 'upload-b', large);
  assert.equal((await drive.download(largeKey)).size, large.size);
  drive.clear();
  await assert.rejects(drive.download(largeKey), { code: 'DRIVE_AUTH' });
});
