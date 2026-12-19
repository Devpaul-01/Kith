import { describe, it, expect } from 'vitest';
import { returnPathFrom } from './returnPath';

describe('returnPathFrom', () => {
  it('returns the path, query and hash the person asked for', () => {
    expect(returnPathFrom({ from: { pathname: '/app/timeline', search: '?tab=past', hash: '#top' } })).toBe('/app/timeline?tab=past#top');
  });

  it('returns just the path when there is no query or hash', () => {
    expect(returnPathFrom({ from: { pathname: '/app/containers/123' } })).toBe('/app/containers/123');
  });

  it.each([
    ['no state', null],
    ['no from', {}],
    ['a non-string pathname', { from: { pathname: 42 } }],
    ['a path outside the app', { from: { pathname: '/login' } }],
    ['the landing page', { from: { pathname: '/' } }],
    ['a protocol-relative URL', { from: { pathname: '//evil.com/app/x' } }],
    ['an absolute URL', { from: { pathname: 'https://evil.com/app/x' } }],
    ['a backslash trick', { from: { pathname: '/app/\\evil.com' } }],
  ])('refuses %s', (_label, state) => {
    expect(returnPathFrom(state)).toBeNull();
  });

  it('drops a malformed query or hash rather than passing it through', () => {
    expect(returnPathFrom({ from: { pathname: '/app/timeline', search: 'x=1', hash: 'y' } })).toBe('/app/timeline');
  });
});
