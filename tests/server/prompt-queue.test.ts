import { describe, expect, it } from 'vitest';
import { AsyncPromptQueue, QueueClosedError } from '../../server/runtime/prompt-queue';

function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  return (async () => {
    const items: T[] = [];
    for await (const item of iterable) {
      items.push(item);
    }
    return items;
  })();
}

describe('AsyncPromptQueue', () => {
  it('resolves a waiting consumer when an item is pushed', async () => {
    const queue = new AsyncPromptQueue<string>();
    const iterator = queue[Symbol.asyncIterator]();
    const pending = iterator.next();

    queue.push('hello');

    await expect(pending).resolves.toEqual({ value: 'hello', done: false });
    expect(queue.size).toBe(0);
  });

  it('buffers pushed items while no consumer is waiting and reports size', async () => {
    const queue = new AsyncPromptQueue<number>();
    expect(queue.size).toBe(0);

    queue.push(1);
    queue.push(2);
    expect(queue.size).toBe(2);

    const iterator = queue[Symbol.asyncIterator]();
    await expect(iterator.next()).resolves.toEqual({ value: 1, done: false });
    expect(queue.size).toBe(1);
    await expect(iterator.next()).resolves.toEqual({ value: 2, done: false });
    expect(queue.size).toBe(0);
  });

  it('completes a for-await loop after close() is called', async () => {
    const queue = new AsyncPromptQueue<string>();
    const collected = collect(queue);

    queue.close();

    await expect(collected).resolves.toEqual([]);
  });

  it('drains already-buffered items before completing the for-await loop on close()', async () => {
    const queue = new AsyncPromptQueue<string>();
    queue.push('a');
    queue.push('b');
    queue.close();

    await expect(collect(queue)).resolves.toEqual(['a', 'b']);
  });

  it('throws QueueClosedError when pushing after close()', () => {
    const queue = new AsyncPromptQueue<string>();
    queue.close();

    expect(() => queue.push('late')).toThrow(QueueClosedError);
    expect(() => queue.push('later')).toThrow(QueueClosedError);
  });

  it('treats calling close() twice as safe', () => {
    const queue = new AsyncPromptQueue<string>();
    queue.push('one');

    expect(() => queue.close()).not.toThrow();
    expect(() => queue.close()).not.toThrow();
    expect(queue.size).toBe(1);
    expect(() => queue.push('two')).toThrow(QueueClosedError);
  });
});
