import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readTextChunk, writeTextChunk } from '../scripts/png-text-chunk.js';

// A fixture screenshot starts life as Chromium's own bytes and this repo adds one
// `tEXt` note to them. Get that framing wrong and the picture stops being a
// picture, so the framing is checked directly rather than through a viewer.
const SAMPLE = readFileSync(new URL(
  './fixtures/default-content/assets/example-shop-order-204-before.png',
  import.meta.url,
));

const IEND_BYTES = 12; // length, 'IEND', no data, CRC — the chunk every PNG ends with.

test('a written tEXt chunk reads back, and the picture is untouched around it', () => {
  const keyword = 'Standards note';
  const text = 'rendered from a mock screen';
  const stamped = writeTextChunk(SAMPLE, keyword, text);

  assert.equal(readTextChunk(stamped, keyword), text);
  assert.equal(readTextChunk(stamped, 'nothing of the sort'), null, 'an absent keyword reads as null');
  assert.deepEqual([stamped.readUInt32BE(16), stamped.readUInt32BE(20)],
    [SAMPLE.readUInt32BE(16), SAMPLE.readUInt32BE(20)], 'the picture keeps its pixel size');
  assert.equal(stamped.subarray(stamped.length - IEND_BYTES).toString('hex'),
    SAMPLE.subarray(SAMPLE.length - IEND_BYTES).toString('hex'), 'the original IEND chunk survives');
  // The picture already carried one note under this keyword, so writing it again
  // replaces it: the file grows by exactly the text, which is only true if the
  // old chunk went away and no other byte moved.
  const bare = writeTextChunk(SAMPLE, keyword, '');
  assert.equal(writeTextChunk(bare, keyword, text).length, bare.length + text.length,
    'the note costs exactly its own bytes, no chunk stacking');
});

test('stamping twice keeps one note and updates it', () => {
  const twice = writeTextChunk(writeTextChunk(SAMPLE, 'Note', 'first'), 'Note', 'second');

  assert.equal(readTextChunk(twice, 'Note'), 'second');
  assert.equal(twice.toString('latin1').split('tEXtNote\x00').length - 1, 1,
    'the earlier note is replaced rather than stacked');
});

test('bytes that are not a well-formed chunked PNG are rejected outright', () => {
  assert.throws(() => readTextChunk(Buffer.from('not a png at all'), 'Note'), /not a PNG file/);

  const truncated = SAMPLE.subarray(0, SAMPLE.length - 6);
  assert.throws(() => readTextChunk(truncated, 'Note'), /before its IEND/);

  // A chunk header that promises more bytes than the file holds.
  const overPromised = Buffer.concat([
    SAMPLE.subarray(0, SAMPLE.length - IEND_BYTES),
    Buffer.from([0, 0, 0, 40]),
    Buffer.from('IDAT', 'latin1'),
    Buffer.alloc(4), // the CRC slot the header implies is there
  ]);
  assert.throws(() => readTextChunk(overPromised, 'Note'), /middle of a chunk/);

  const corrupted = Buffer.from(SAMPLE);
  corrupted[corrupted.length - 5] ^= 0xff; // a byte of the IEND CRC
  assert.throws(() => readTextChunk(corrupted, 'Note'), /bad CRC/);
});
