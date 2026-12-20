const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

const source = fs.readFileSync(path.join(__dirname, '..', 'lib', 'feed-image-upload.ts'), 'utf8');
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;

function setup({ thumbnailSize = 10, failThumbnail = false, failResize = false, platform = 'web' } = {}) {
  const uploads = [];
  const removals = [];
  const manipulations = [];
  const revoked = [];
  const deletedFiles = [];
  const bucket = {
    async upload(name, bytes, options) {
      uploads.push({ name, size: bytes.byteLength, options });
      if (uploads.length === 2 && failThumbnail) throw new Error('Thumbnail upload failed');
      return { error: null };
    },
    async remove(paths) {
      removals.push(...paths);
      return { error: null };
    },
  };
  const mocks = {
    '@/lib/supabase': { supabase: { storage: { from: () => bucket } } },
    'expo-crypto': { randomUUID: () => 'unique-id' },
    'expo-file-system': { File: class {
      constructor(uri) { this.uri = uri; }
      delete() { deletedFiles.push(this.uri); }
    } },
    'expo-image-manipulator': {
      SaveFormat: { JPEG: 'jpeg', PNG: 'png' },
      ImageManipulator: {
        manipulate(uri, options) {
          manipulations.push({ uri, options });
          return {
            async renderAsync() {
              if (failResize) throw new Error('Image processing failed');
              return {
                async saveAsync(saveOptions) {
                  manipulations[0].saveOptions = saveOptions;
                  return { uri: 'blob:thumbnail' };
                },
                release() {},
              };
            },
            release() {},
          };
        },
      },
    },
    'react-native': { Platform: { OS: platform } },
  };
  const loaded = {};
  vm.runInNewContext(code, {
    exports: loaded,
    require(name) {
      if (!(name in mocks)) throw new Error(`Unexpected dependency: ${name}`);
      return mocks[name];
    },
    fetch: async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(thumbnailSize) }),
    URL: { revokeObjectURL: (uri) => revoked.push(uri) },
    console: { warn() {}, error() {} },
  });
  return { upload: loaded.uploadFeedImage, uploads, removals, manipulations, revoked, deletedFiles };
}

function imageBytes(signature, size = 100) {
  const bytes = new Uint8Array(size);
  bytes.set(signature);
  return bytes.buffer;
}

test('uploads a bounded JPEG thumbnail and retains the original', async () => {
  const subject = setup();
  const result = await subject.upload('author', 'file:photo', 'image/jpeg', 'post.jpg', imageBytes([255, 216]));
  assert.equal(result, 'unique-id-post.jpg.feed.jpg');
  assert.equal(subject.uploads[0].name, 'author/unique-id-post.jpg');
  assert.equal(subject.uploads[0].size, 100);
  assert.equal(subject.uploads[1].name, `author/${result}`);
  assert.equal(subject.uploads[1].size, 10);
  assert.equal(subject.uploads[1].options.contentType, 'image/jpeg');
  assert.equal(subject.manipulations[0].options.maxWidth, 800);
  assert.equal(subject.manipulations[0].options.maxHeight, 1200);
  assert.equal(subject.manipulations[0].saveOptions.compress, 0.8);
  assert.equal(subject.revoked[0], 'blob:thumbnail');
});

test('preserves PNG transparency and uses the original when it is smaller', async () => {
  const png = imageBytes([137, 80, 78, 71, 13, 10, 26, 10]);
  const subject = setup();
  const result = await subject.upload('author', 'file:photo', 'image/jpeg', 'post.jpg', png);
  assert.equal(result, 'unique-id-post.jpg.feed.png');
  assert.equal(subject.uploads[0].options.contentType, 'image/png');
  assert.equal(subject.uploads[1].options.contentType, 'image/png');
  assert.equal(subject.manipulations[0].saveOptions.format, 'png');

  const larger = setup({ thumbnailSize: 101 });
  assert.equal(await larger.upload('author', 'file:photo', 'image/png', 'post.png', png), 'unique-id-post.png');
  assert.equal(larger.uploads.length, 1);
});

test('keeps animated image formats unchanged', async () => {
  const apng = imageBytes([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0, 97, 99, 84, 76]);
  for (const [type, bytes] of [
    ['image/gif', imageBytes([71, 73, 70])],
    ['image/webp', imageBytes([82, 73, 70, 70, 0, 0, 0, 0, 87, 69, 66, 80])],
    ['image/png', apng],
  ]) {
    const subject = setup();
    assert.equal(await subject.upload('author', 'file:photo', type, 'post.jpg', bytes), 'unique-id-post.jpg');
    assert.equal(subject.uploads.length, 1);
    assert.equal(subject.manipulations.length, 0);
    assert.equal(subject.uploads[0].options.contentType, type);
  }
});

test('removes the original if thumbnail upload throws', async () => {
  const subject = setup({ failThumbnail: true });
  await assert.rejects(
    subject.upload('author', 'file:photo', 'image/jpeg', 'post.jpg', imageBytes([255, 216])),
    /Thumbnail upload failed/
  );
  assert.equal(subject.removals[0], 'author/unique-id-post.jpg');
});

test('cleans up the native temporary file and does not upload when processing fails', async () => {
  const native = setup({ platform: 'ios' });
  await native.upload('author', 'file:photo', 'image/jpeg', 'post.jpg', imageBytes([255, 216]));
  assert.equal(native.deletedFiles[0], 'blob:thumbnail');

  const failure = setup({ failResize: true });
  await assert.rejects(
    failure.upload('author', 'file:photo', 'image/jpeg', 'post.jpg', imageBytes([255, 216])),
    /Image processing failed/
  );
  assert.equal(failure.uploads.length, 0);
});
