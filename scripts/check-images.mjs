import assert from 'node:assert/strict';
import { validateImage } from '../shared/images.mjs';
assert.equal(validateImage({ type: 'image/jpeg', size: 1024 }), 'jpg');
assert.equal(validateImage({ type: 'image/png', size: 5 * 1024 * 1024 }), 'png');
assert.equal(validateImage({ type: 'image/webp', size: 1 }), 'webp');
for (const type of ['video/mp4', 'image/svg+xml', 'text/html', '']) {
  assert.throws(() => validateImage({ type, size: 1024 }), /Videos are disabled/);
}
for (const size of [0, 5 * 1024 * 1024 + 1]) {
  assert.throws(() => validateImage({ type: 'image/png', size }), /5 MB/);
}
console.log('Image validation checks passed.');
