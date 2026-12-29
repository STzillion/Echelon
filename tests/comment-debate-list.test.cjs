const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

function setup(debates, onShowMore = async () => true) {
  const state = [];
  let stateIndex = 0;
  let hidden = 0;
  const mocks = {
    '@/components/ui/text': { Text: 'Text' },
    '@/lib/compact-ui': { createCompactStyleSheet: (styles) => styles },
    'react-native': { Pressable: 'Pressable', View: 'View' },
    react: {
      useState(initial) {
        const index = stateIndex++;
        if (!(index in state)) state[index] = initial;
        return [state[index], (value) => {
          state[index] = typeof value === 'function' ? value(state[index]) : value;
        }];
      },
    },
    'react/jsx-runtime': {
      jsx: (type, props) => ({ type, props }),
      jsxs: (type, props) => ({ type, props }),
    },
  };
  const source = fs.readFileSync(path.join(__dirname, '..', 'components', 'shared', 'comment-debate-list.tsx'), 'utf8');
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const exports = {};
  vm.runInNewContext(code, {
    exports,
    require(name) {
      if (!(name in mocks)) throw new Error(`Unexpected dependency: ${name}`);
      return mocks[name];
    },
  });
  return {
    collapseDebatesForComments: exports.collapseDebatesForComments,
    render() {
      stateIndex = 0;
      const tree = exports.CommentDebateList({
        debates,
        renderDebate: (debate, connectToNext) => ({ type: 'debate', id: debate.id, connectToNext }),
        onShowMore,
        onHide: () => { hidden++; },
      });
      const [items, showMore, hide] = tree.props.children;
      return {
        ids: Array.from(items, (item) => item.id),
        connectors: Array.from(items, (item) => item.connectToNext),
        showMore,
        hide,
      };
    },
    hidden: () => hidden,
  };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test('shows one debate initially and reveals one more per tap', async () => {
  const subject = setup([{ id: 'first' }, { id: 'second' }, { id: 'third' }]);
  let view = subject.render();
  assert.deepEqual(view.ids, ['first']);
  assert.deepEqual(view.connectors, [false]);
  assert.equal(view.showMore.props.accessibilityLabel, 'Show more debates');
  assert.equal(view.hide.props.accessibilityLabel, 'Hide debates');

  view.showMore.props.onPress();
  await settle();
  view = subject.render();
  assert.deepEqual(view.ids, ['first', 'second']);
  assert.deepEqual(view.connectors, [true, false]);
  view.showMore.props.onPress();
  await settle();
  view = subject.render();
  assert.deepEqual(view.ids, ['first', 'second', 'third']);
  assert.deepEqual(view.connectors, [true, true, false]);
  assert.equal(view.showMore, null);
  view.hide.props.onPress();
  assert.equal(subject.hidden(), 1);
  assert.deepEqual(setup([{ id: 'first' }, { id: 'second' }]).render().ids, ['first']);
});

test('a debate that fails to load stays hidden and can be retried', async () => {
  const subject = setup([{ id: 'first' }, { id: 'second' }], async () => false);
  subject.render().showMore.props.onPress();
  await settle();
  const view = subject.render();
  assert.deepEqual(view.ids, ['first']);
  assert.equal(view.showMore.props.disabled, false);
});

test('a single debate has a hide control but no show-more control', () => {
  const view = setup([{ id: 'only' }]).render();
  assert.deepEqual(view.ids, ['only']);
  assert.equal(view.showMore, null);
  assert.equal(view.hide.props.accessibilityLabel, 'Hide debates');
});

test('collapsing a swiped thread leaves other threads unchanged', () => {
  const { collapseDebatesForComments } = setup([]);
  const before = { root: false, reply: false, other: false, closed: true };
  const after = collapseDebatesForComments(before, [
    { id: 'root' }, { id: 'reply' }, { id: 'closed' }, { id: 'no-debate' },
  ]);
  assert.notEqual(after, before);
  assert.equal(after.root, true);
  assert.equal(after.reply, true);
  assert.equal(after.closed, true);
  assert.equal(after.other, false);
  assert.equal(after['no-debate'], undefined);
  assert.equal(before.root, false);
  assert.equal(collapseDebatesForComments(after, [{ id: 'root' }]), after);
});
