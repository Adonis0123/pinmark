import 'fake-indexeddb/auto';
import { expect, it } from 'vitest';
import { readPngSize } from './background/png.js';
import { createPixelStore } from './pixel-store.js';

const blob = (text: string) => new Blob([text], { type: 'image/png' });

it('gives a blob out once, with its bytes and type', async () => {
  const store = createPixelStore('once');
  await store.put('a', blob('abc'), 1);
  const taken = await store.take('a');
  expect([await taken?.text(), taken?.type]).toEqual(['abc', 'image/png']);
  expect(await store.take('a')).toBeUndefined();
});

it('purges by age, the exact time included, and removes by id', async () => {
  const store = createPixelStore('age');
  expect(await store.purge(100)).toBe(0);
  for (const [id, at] of [['a', 1], ['b', 2], ['c', 3]] as const) await store.put(id, blob(id), at);
  expect(await store.purge(2)).toBe(2);
  expect(await store.take('b')).toBeUndefined();
  await store.remove([]);
  await store.remove(['c', 'missing']);
  expect(await store.take('c')).toBeUndefined();
});

it('reads the size of a PNG and rejects anything else', async () => {
  const head = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52];
  const png = (size: number[]) => new Blob([new Uint8Array([...head, ...size])]);
  expect(await readPngSize(png([0, 0, 1, 0, 0, 0, 0, 7]))).toEqual({ w: 256, h: 7 });
  await expect(readPngSize(png([0, 0, 0, 0, 0, 0, 0, 7]))).rejects.toThrow('PNG');
  await expect(readPngSize(png([0, 0]))).rejects.toThrow('PNG');
  await expect(readPngSize(new Blob([]))).rejects.toThrow('PNG');
  await expect(readPngSize(new Blob(['x'.repeat(30)]))).rejects.toThrow('PNG');
});
