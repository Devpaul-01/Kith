// tests/setup.ts
//
// Loaded once before every test file (see vitest.config.ts's
// setupFiles). Extends Vitest's `expect` with jest-dom's DOM-specific
// matchers (toBeInTheDocument, toHaveTextContent, etc.) used throughout
// the component/hook tests in this directory.

import '@testing-library/jest-dom';

// jsdom's Blob/File lack arrayBuffer(), which every browser has and uploads rely on.
if (!Blob.prototype.arrayBuffer) {
  Blob.prototype.arrayBuffer = function arrayBuffer(this: Blob) {
    return new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.onerror = () => reject(reader.error);
      reader.readAsArrayBuffer(this);
    });
  };
}
