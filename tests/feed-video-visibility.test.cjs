const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

const source = fs.readFileSync(path.join(__dirname, '..', 'components', 'shared', 'feed-video.tsx'), 'utf8');
const code = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const loaded = {};
vm.runInNewContext(code, {
  exports: loaded,
  require(name) {
    if (name === 'react-native') return { View: () => null };
    if (name === '@/screens/video/postVideo') return { PostVideo: () => null };
    return require(name);
  },
});

const { isVideoInViewport } = loaded;
const viewport = { x: 0, y: 100, width: 300, height: 800 };

test('requires one percent of the viewport when a video is partially visible', () => {
  assert.equal(isVideoInViewport({ x: 0, y: 892, width: 100, height: 200 }, viewport), true);
  assert.equal(isVideoInViewport({ x: 0, y: 893, width: 100, height: 200 }, viewport), false);
  assert.equal(isVideoInViewport({ x: 0, y: -92, width: 100, height: 200 }, viewport), true);
  assert.equal(isVideoInViewport({ x: 0, y: -93, width: 100, height: 200 }, viewport), false);
});

test('accepts a fully visible short video but rejects offscreen or empty video bounds', () => {
  assert.equal(isVideoInViewport({ x: 0, y: 200, width: 100, height: 4 }, viewport), true);
  assert.equal(isVideoInViewport({ x: 0, y: 900, width: 100, height: 200 }, viewport), false);
  assert.equal(isVideoInViewport({ x: 300, y: 200, width: 100, height: 200 }, viewport), false);
  assert.equal(isVideoInViewport({ x: 0, y: 200, width: 0, height: 200 }, viewport), false);
});
