import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  CHAT_DRAFTS_STORAGE_KEY,
  loadChatDrafts,
  pruneChatDrafts,
  pruneStoredChatDrafts,
  saveChatDrafts
} from '../../src/utils/chatDraftStorage';

function installFakeLocalStorage() {
  const store = new Map<string, string>();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const fake = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      let current = 0;
      for (const key of store.keys()) {
        if (current === index) return key;
        current += 1;
      }
      return null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    }
  };
  Object.defineProperty(globalThis, 'localStorage', {
    value: fake,
    configurable: true,
    writable: true
  });
  return {
    store,
    restore() {
      if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
      else Reflect.deleteProperty(globalThis, 'localStorage');
    }
  };
}

test('chat drafts roundtrip through localStorage', () => {
  const fake = installFakeLocalStorage();
  try {
    saveChatDrafts({
      'session-a': 'hello from a',
      'session-b': 'draft for b'
    });
    assert.equal(fake.store.get(CHAT_DRAFTS_STORAGE_KEY), JSON.stringify({
      'session-a': 'hello from a',
      'session-b': 'draft for b'
    }));
    assert.deepEqual(loadChatDrafts(), {
      'session-a': 'hello from a',
      'session-b': 'draft for b'
    });
  } finally {
    fake.restore();
  }
});

test('chat draft load ignores invalid JSON and never throws', () => {
  const fake = installFakeLocalStorage();
  try {
    fake.store.set(CHAT_DRAFTS_STORAGE_KEY, '{not-json');
    assert.deepEqual(loadChatDrafts(), {});
    fake.store.set(CHAT_DRAFTS_STORAGE_KEY, JSON.stringify(['nope']));
    assert.deepEqual(loadChatDrafts(), {});
    fake.store.set(CHAT_DRAFTS_STORAGE_KEY, JSON.stringify({ keep: 'yes', drop: 12 }));
    assert.deepEqual(loadChatDrafts(), { keep: 'yes' });
  } finally {
    fake.restore();
  }
});

test('chat draft save swallows storage failures', () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    value: {
      getItem() {
        throw new Error('blocked');
      },
      setItem() {
        throw new Error('quota');
      }
    },
    configurable: true,
    writable: true
  });
  try {
    assert.deepEqual(loadChatDrafts(), {});
    saveChatDrafts({ 'session-a': 'still safe' });
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});

test('chat drafts prune missing session ids', () => {
  const fake = installFakeLocalStorage();
  try {
    saveChatDrafts({
      keep: 'alive',
      gone: 'stale',
      alsoGone: 'old'
    });
    assert.deepEqual(pruneChatDrafts(loadChatDrafts(), ['keep', 'other']), { keep: 'alive' });
    assert.deepEqual(pruneStoredChatDrafts(['keep']), { keep: 'alive' });
    assert.deepEqual(loadChatDrafts(), { keep: 'alive' });
  } finally {
    fake.restore();
  }
});

test('ChatComposer handles paste and drop of images on the composer card', () => {
  const composer = fs.readFileSync(
    path.join(process.cwd(), 'src', 'components', 'chat', 'ChatComposer.tsx'),
    'utf8'
  );
  const attach = fs.readFileSync(
    path.join(process.cwd(), 'src', 'components', 'chat', 'ChatImageAttach.tsx'),
    'utf8'
  );
  assert.equal(composer.includes('onPaste'), true);
  assert.equal(composer.includes('onDrop'), true);
  assert.equal(composer.includes('onDragOver'), true);
  assert.equal(composer.includes('preventDefault'), true);
  assert.equal(composer.includes('firstChatImageFile'), true);
  assert.equal(composer.includes('attachFile'), true);
  assert.equal(attach.includes('data-testid="attach-chat-image"'), true);
  assert.equal(attach.includes('attachFile'), true);
  assert.equal(attach.includes('VISION_DEFAULTS.maxImagesPerTurn'), true);
});
