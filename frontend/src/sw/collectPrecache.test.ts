// @vitest-environment node
// (the plugin imports Vite/esbuild, which cannot run under jsdom)
import { describe, it, expect } from 'vitest';
import { collectPrecache } from '../../vite.sw-plugin';

const chunk = (fileName: string, o: Partial<{ isEntry: boolean; imports: string[]; css: string[] }> = {}) => ({
  type: 'chunk', fileName, isEntry: !!o.isEntry, imports: o.imports ?? [], dynamicImports: [],
  viteMetadata: { importedCss: new Set(o.css ?? []), importedAssets: new Set() },
}) as any;

describe('collectPrecache', () => {
  it('includes the entry, its transitive static imports and its CSS — and not lazy chunks', () => {
    const bundle = {
      'assets/index-1.js': chunk('assets/index-1.js', { isEntry: true, imports: ['assets/vendor-react-2.js'], css: ['assets/index-3.css'] }),
      'assets/vendor-react-2.js': chunk('assets/vendor-react-2.js', { imports: ['assets/shared-4.js'] }),
      'assets/shared-4.js': chunk('assets/shared-4.js'),
      'assets/LazyPage-5.js': chunk('assets/LazyPage-5.js', { imports: ['assets/shared-4.js'] }), // only reached via import()
      'index.html': { type: 'asset', fileName: 'index.html' },
    } as any;

    expect(collectPrecache(bundle)).toEqual([
      '/assets/index-1.js', '/assets/index-3.css', '/assets/shared-4.js', '/assets/vendor-react-2.js',
    ]);
  });

  it('handles import cycles and missing imports without looping or throwing', () => {
    const bundle = {
      'a.js': chunk('a.js', { isEntry: true, imports: ['b.js', 'gone.js'] }),
      'b.js': chunk('b.js', { imports: ['a.js'] }),
    } as any;
    expect(collectPrecache(bundle)).toEqual(['/a.js', '/b.js']);
  });

  it('is empty when there is no entry chunk', () => {
    expect(collectPrecache({ 'x.js': chunk('x.js') } as any)).toEqual([]);
  });
});
