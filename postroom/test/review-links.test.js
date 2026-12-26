import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

const { REVIEW_DIR, fileUrl, localPath } = await import('../api/_lib/review.js');
const inLink = (url) => Buffer.from(url.split('/')[2], 'base64url').toString('utf8');
const skip = process.platform === 'win32' && 'paths are only translated on the server';

test('review links survive an app update', { skip }, () => {
  const file = path.join(REVIEW_DIR, 'proxies', 'cut.mp4');
  assert.ok(!inLink(fileUrl(file)).startsWith(REVIEW_DIR), 'the link must not name this release\'s folder');
  assert.equal(localPath(inLink(fileUrl(file))), file, 'and it still finds the file');
  const old = '/opt/postroom/releases/3c30ffd8ecef47b5bce0fa9fc7c4e103101eb4fd/.data/review';
  assert.equal(localPath(`${old}/proxies/cut.mp4`), file, 'a link saved before an update finds it too');
  assert.equal(localPath(`${old}/../../.env`), `${old}/../../.env`, 'no way out of the review folder');
});
