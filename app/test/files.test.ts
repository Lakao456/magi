// How the window touches a file an employee has shown (app/files.cjs). No window and no model call.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join } from 'node:path';
import { test } from 'node:test';
import { openPlain, privateCopy } from '../files.cjs';

function desk() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'office-files-'));
  const work = join(root, 'work');      // where an employee writes
  const own = join(root, 'opened');     // the window's own folder
  mkdirSync(work);
  return { root, work, own };
}

test('opening a shown file opens a read-only copy of it, under the kind that was vetted', async () => {
  const d = desk();
  const file = join(d.work, 'Shot list v2.txt');
  writeFileSync(file, 'one\ntwo\n', { mode: 0o755 });

  const copy = await privateCopy(d.own, 'item_1', file);
  assert.ok(copy.startsWith(d.own + '/') || copy.startsWith(d.own + '\\'), 'the copy is in the window\'s own folder');
  assert.equal(extname(copy), '.txt');
  assert.equal(readFileSync(copy, 'utf8'), 'one\ntwo\n');
  if (process.platform !== 'win32') {
    assert.equal(statSync(copy).mode & 0o777, 0o400, 'nobody may write to it, and it is not marked as a program');
    assert.equal(statSync(dirname(copy)).mode & 0o777, 0o700);
  }

  // What happens to the original's name afterwards changes nothing about the copy that gets opened.
  writeFileSync(join(d.work, 'run.command'), '#!/bin/sh\necho no\n', { mode: 0o755 });
  rmSync(file);
  symlinkSync(join(d.work, 'run.command'), file);
  assert.equal(readFileSync(copy, 'utf8'), 'one\ntwo\n');

  // Opened again, the same copy is used; a changed file gets a copy of its own.
  const plain = join(d.work, 'notes.md');
  writeFileSync(plain, 'first');
  const a = await privateCopy(d.own, 'item_2', plain);
  assert.equal(await privateCopy(d.own, 'item_2', plain), a);
  writeFileSync(plain, 'second, and longer');
  const b = await privateCopy(d.own, 'item_2', plain);
  assert.notEqual(b, a);
  assert.equal(readFileSync(b, 'utf8'), 'second, and longer');

  // An empty file is still a file.
  writeFileSync(join(d.work, 'empty.log'), '');
  assert.equal(readFileSync(await privateCopy(d.own, 'item_3', join(d.work, 'empty.log')), 'utf8'), '');
  rmSync(d.root, { recursive: true, force: true });
});

test('a name that has become a link, a folder or a pipe is not opened or read', async () => {
  const d = desk();
  const program = join(d.work, 'run.command');
  writeFileSync(program, '#!/bin/sh\necho no\n', { mode: 0o755 });

  // The swap this guards against: a picture when it was checked, a link to a program when it is used.
  const picture = join(d.work, 'frame.png');
  writeFileSync(picture, 'a picture');
  renameSync(picture, join(d.work, 'frame-real.png'));
  symlinkSync(program, picture);
  await assert.rejects(privateCopy(d.own, 'item_1', picture), /moved or been replaced/);
  assert.equal(await openPlain(picture), null, 'its bytes are not served either');

  mkdirSync(join(d.work, 'folder.png'));
  await assert.rejects(privateCopy(d.own, 'item_2', join(d.work, 'folder.png')), /moved or been replaced/);
  assert.equal(await openPlain(join(d.work, 'folder.png')), null);
  await assert.rejects(privateCopy(d.own, 'item_3', join(d.work, 'gone.png')), /moved or been replaced/);

  if (process.platform !== 'win32') {
    // A pipe would keep a reader waiting for ever; it is refused without waiting.
    execFileSync('mkfifo', [join(d.work, 'pipe.png')]);
    assert.equal(await openPlain(join(d.work, 'pipe.png')), null);
    await assert.rejects(privateCopy(d.own, 'item_4', join(d.work, 'pipe.png')), /moved or been replaced/);
  }
  assert.deepEqual(readdirSync(d.work).includes('frame-real.png'), true);
  assert.throws(() => readdirSync(d.own), 'nothing was copied');
  rmSync(d.root, { recursive: true, force: true });
});

test('a copy keeps a plain name, and a file that is too large or of no clear kind is left alone', async () => {
  const d = desk();
  const odd = join(d.work, '..hidden  $(rm -rf) `x`.PDF');
  writeFileSync(odd, 'pdf');
  const copy = await privateCopy(d.own, '../../etc/item 9', odd);
  assert.ok(copy.startsWith(d.own), 'an id cannot lead the copy out of the window\'s folder');
  assert.match(copy.slice(d.own.length + 1), /^[A-Za-z0-9_-]+\/[^/\\$`()]+\.pdf$/);
  assert.ok(!/(^|\/)\./.test(copy.slice(d.own.length)), 'no hidden names');

  writeFileSync(join(d.work, 'big.mov'), Buffer.alloc(2048));
  await assert.rejects(privateCopy(d.own, 'item_2', join(d.work, 'big.mov'), 1024), /too large/);
  writeFileSync(join(d.work, 'README'), 'x');
  await assert.rejects(privateCopy(d.own, 'item_3', join(d.work, 'README')), /not opened from here/);
  writeFileSync(join(d.work, 'a.very-long-ending'), 'x');
  await assert.rejects(privateCopy(d.own, 'item_4', join(d.work, 'a.very-long-ending')), /not opened from here/);

  const plain = await openPlain(join(d.work, 'big.mov'));
  assert.equal(plain?.st.size, 2048);
  await plain?.fh.close();
  rmSync(d.root, { recursive: true, force: true });
});
