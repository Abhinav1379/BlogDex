export const imageTypes = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
export function validateImage(file) {
  if (!imageTypes[file.type]) throw new Error('Choose a JPG, PNG, or WebP image. Videos are disabled.');
  if (!file.size || file.size > 5 * 1024 * 1024) throw new Error('Images must be between 1 byte and 5 MB.');
  return imageTypes[file.type];
}
