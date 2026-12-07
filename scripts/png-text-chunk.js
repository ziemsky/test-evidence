// The slice of PNG framing needed to keep a note inside the picture itself.
//
// A committed screenshot is a binary nobody can diff, so the only honest way to
// record what it was rendered from is to carry that note in the file. A `tEXt`
// chunk is the standard place for it: a keyword, a NUL, and a latin-1 string.
// This reads and rewrites one such chunk, leaving every other byte of the file
// untouched, so a check can ask a PNG where it came from.

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let bit = 0; bit < 8; bit += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

// Every chunk of the file in order, each verified against its own CRC, so a
// corrupt or truncated picture fails here rather than silently losing a chunk.
function chunksOf(png) {
  if (!png.subarray(0, 8).equals(SIGNATURE)) throw new Error('not a PNG file');
  const chunks = [];
  for (let offset = 8; offset + 12 <= png.length;) {
    const length = png.readUInt32BE(offset);
    const end = offset + 12 + length;
    if (end > png.length) throw new Error('PNG ends in the middle of a chunk');
    const type = png.subarray(offset + 4, offset + 8).toString('latin1');
    const body = png.subarray(offset + 4, end - 4);
    if (png.readUInt32BE(end - 4) !== crc32(body)) throw new Error(`${type} chunk has a bad CRC`);
    chunks.push({ type, data: png.subarray(offset + 8, end - 4) });
    offset = end;
    if (type === 'IEND') break;
  }
  // A PNG that stops before its IEND is a truncated file, not a shorter one.
  if (chunks.length === 0 || chunks[chunks.length - 1].type !== 'IEND') {
    throw new Error('PNG ends before its IEND chunk');
  }
  return chunks;
}

function encodeChunk({ type, data }) {
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  chunk.write(type, 4, 'latin1');
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, 8 + data.length)), 8 + data.length);
  return chunk;
}

function splitText(data) {
  const separator = data.indexOf(0);
  if (separator < 0) return null;
  return {
    keyword: data.subarray(0, separator).toString('latin1'),
    text: data.subarray(separator + 1).toString('latin1'),
  };
}

/** The text stored under `keyword`, or null when the file carries no such chunk. */
export function readTextChunk(png, keyword) {
  for (const chunk of chunksOf(png)) {
    if (chunk.type !== 'tEXt') continue;
    const entry = splitText(chunk.data);
    if (entry && entry.keyword === keyword) return entry.text;
  }
  return null;
}

/** `png` with one `tEXt` chunk for `keyword` holding `text`, replacing any earlier one. */
export function writeTextChunk(png, keyword, text) {
  if (!keyword.length || keyword.length > 79) throw new Error('a tEXt keyword is 1 to 79 characters');
  const chunks = chunksOf(png);
  const iend = chunks.findIndex((chunk) => chunk.type === 'IEND');
  if (iend < 0) throw new Error('PNG has no IEND chunk');
  const body = chunks.slice(0, iend).filter((chunk) => {
    const entry = chunk.type === 'tEXt' ? splitText(chunk.data) : null;
    return !(entry && entry.keyword === keyword);
  });
  const data = Buffer.concat([
    Buffer.from(keyword, 'latin1'),
    Buffer.from([0]),
    Buffer.from(text, 'latin1'),
  ]);
  return Buffer.concat([
    SIGNATURE,
    ...body.map(encodeChunk),
    encodeChunk({ type: 'tEXt', data }),
    encodeChunk(chunks[iend]),
  ]);
}
