const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');
const React = require('react');

const source = fs.readFileSync(path.join(path.dirname(module.filename), '..', 'screens', 'tabs', 'home', 'index.tsx'), 'utf8');
const sourceFile = ts.createSourceFile('index.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let mediaExpression;

function findPostMedia(node) {
  if (ts.isJsxExpression(node) && node.expression?.getText(sourceFile) === 'renderPostText(displayPost.text)') {
    mediaExpression = node.parent.children.find((child) =>
      ts.isJsxExpression(child) && child.expression?.getText(sourceFile).includes('displayPost.file')
    )?.expression;
  }
  ts.forEachChild(node, findPostMedia);
}
findPostMedia(sourceFile);
assert.ok(mediaExpression, 'Regular post media expression not found');

const code = ts.transpileModule(`result = (${mediaExpression.getText(sourceFile)});`, {
  compilerOptions: { jsx: ts.JsxEmit.React },
}).outputText;
const Image = () => null;
const FeedVideo = () => null;

function renderMedia(file) {
  const context = {
    React, Image, FeedVideo, result: null,
    displayPost: { file, user_id: 'author' },
    Image_Url: 'https://example.test/files/',
    isFocused: true,
    visiblePostIds: new Set(['post']),
    post: { id: 'post' },
    subscribeVideo() {},
    measureVideos() {},
  };
  vm.runInNewContext(code, context);
  return context.result;
}

test('text-only posts do not render a media component', () => {
  for (const file of [null, undefined, '']) {
    assert.equal(renderMedia(file), null);
  }
});

test('posts with an image or video retain their media and URL', () => {
  const image = renderMedia('photo.jpg');
  assert.equal(image.type, Image);
  assert.equal(image.props.source.uri, 'https://example.test/files/author/photo.jpg');

  const video = renderMedia('clip.mp4');
  assert.equal(video.type, FeedVideo);
  assert.equal(video.props.uri, 'https://example.test/files/author/clip.mp4');
});
