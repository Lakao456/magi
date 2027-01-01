// @ts-check
'use strict';
// How the window touches a file an employee has shown. It never goes by the name twice: a name in a folder an
// employee can write to may be pointed somewhere else between one look and the next (a "picture" swapped for a link
// to a program). So a file is opened once, as itself, and everything after that works from what was opened:
//   - to display a picture or clip, its bytes are read from that one open file;
//   - to open something in its usual app, a read-only copy is made in a folder only the window writes to, under the
//     kind the office vetted, and the copy is what gets opened. Whatever happens to the original's name afterwards,
//     the thing handed to the other app is a plain file of a kind that cannot run.
const fs = require('node:fs');
const path = require('node:path');

/** A file larger than this is not copied to be opened; it can still be shown in its folder. */
const OPEN_MAX = 1024 ** 3;
const MOVED = 'That file has moved or been replaced since it was shown. Use "Show in folder" and look for yourself.';
// Read only; refuse a link as the last part of the name; do not wait on a pipe or a device.
const PLAIN = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);

/**
 * Open a name for reading only if it is a plain file: not a link, and not a folder, pipe or device.
 * The caller closes the handle.
 * @param {string} file
 * @returns {Promise<{ fh: import('node:fs/promises').FileHandle, st: import('node:fs').Stats } | null>}
 */
async function openPlain(file) {
  /** @type {import('node:fs/promises').FileHandle} */
  let fh;
  try { fh = await fs.promises.open(file, PLAIN); } catch { return null; }
  const st = await fh.stat().catch(() => null);
  if (!st || !st.isFile()) { await fh.close().catch(() => {}); return null; }
  return { fh, st };
}

/**
 * A read-only copy of a shown file, in the window's own folder, to be handed to the file's usual app.
 * @param {string} root the window's folder for such copies; employees have no way to write there
 * @param {string} id the item's id
 * @param {string} file where the office found the item; its ending is the kind the office allowed to be opened
 * @param {number} [max] the largest file that is copied, in bytes
 * @returns {Promise<string>} the copy
 */
async function privateCopy(root, id, file, max = OPEN_MAX) {
  const ext = path.extname(file).toLowerCase();
  if (!/^\.[a-z0-9]{1,8}$/.test(ext)) throw new Error('This kind of file is not opened from here. Use "Show in folder" and open it yourself.');
  const opened = await openPlain(file);
  if (!opened) throw new Error(MOVED);
  const { fh, st } = opened;
  try {
    if (st.size > max) throw new Error('This file is too large to open from here. Use "Show in folder" and open it yourself.');
    const stem = path.basename(file, path.extname(file)).normalize('NFC').replace(/[^\p{L}\p{N} ._-]+/gu, '_').replace(/^[. ]+/, '').slice(0, 80) || 'item';
    // One folder per item and per state of the file, so opening it again reuses the copy and a changed file gets a new one.
    const dir = path.join(root, `${id.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64)}-${st.ino}-${Math.round(st.mtimeMs)}-${st.size}`);
    const dest = path.join(dir, stem + ext);
    const have = await fs.promises.lstat(dest).catch(() => null);
    if (have && have.isFile() && have.size === st.size) return dest;
    await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
    const part = `${dest}.part`;
    await fs.promises.rm(part, { force: true });
    // No-one may write to the copy and it is never marked as a program. Read-only also tells the owner it is a copy.
    const out = await fs.promises.open(part, 'wx', 0o400);
    try {
      // Exactly the bytes that were there when the file was opened, read from that one open file.
      const buf = Buffer.allocUnsafe(Math.min(1 << 20, Math.max(1, st.size)));
      for (let at = 0; at < st.size;) {
        const { bytesRead } = await fh.read(buf, 0, Math.min(buf.length, st.size - at), at);
        if (bytesRead === 0) break;
        for (let done = 0; done < bytesRead;) done += (await out.write(buf, done, bytesRead - done)).bytesWritten;
        at += bytesRead;
      }
    } finally { await out.close().catch(() => {}); }
    await fs.promises.rename(part, dest);
    return dest;
  } finally { await fh.close().catch(() => {}); }
}

module.exports = { OPEN_MAX, MOVED, openPlain, privateCopy };
