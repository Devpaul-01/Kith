import { describe, it, expect } from 'vitest';
import { classifyRouteError, isChunkLoadError } from './routeError';

describe('isChunkLoadError', () => {
  it.each([
    'Failed to fetch dynamically imported module: http://x.test/assets/LoginPage-abc.js',
    'error loading dynamically imported module: http://x.test/assets/a.js',
    'Importing a module script failed.',
    'Loading chunk 12 failed.',
    'Loading CSS chunk 7 failed.',
    'Unable to preload CSS for /assets/index-abc.css',
  ])('recognises %s', (message) => expect(isChunkLoadError(new TypeError(message))).toBe(true));

  it('recognises webpack-style ChunkLoadError by name', () => {
    expect(isChunkLoadError(Object.assign(new Error('x'), { name: 'ChunkLoadError' }))).toBe(true);
  });

  it('does not mistake real bugs for chunk failures', () => {
    expect(isChunkLoadError(new TypeError("Cannot read properties of undefined (reading 'id')"))).toBe(false);
    expect(isChunkLoadError(new Error('Network Error'))).toBe(false); // an API failure, not a missing chunk
    expect(isChunkLoadError(null)).toBe(false);
    expect(isChunkLoadError(undefined)).toBe(false);
    expect(isChunkLoadError('Failed to fetch dynamically imported module')).toBe(false); // not an Error object
    expect(isChunkLoadError({ status: 404 })).toBe(false);
  });
});

describe('classifyRouteError', () => {
  const chunk = new TypeError('Failed to fetch dynamically imported module: /assets/x.js');
  it('offline + missing chunk => offline (page never downloaded)', () => expect(classifyRouteError(chunk, false)).toBe('offline'));
  it('online + missing chunk => outdated (a deploy removed it)', () => expect(classifyRouteError(chunk, true)).toBe('outdated'));
  it('anything else => other, online or not', () => {
    expect(classifyRouteError(new Error('boom'), true)).toBe('other');
    expect(classifyRouteError(new Error('boom'), false)).toBe('other');
  });
});
