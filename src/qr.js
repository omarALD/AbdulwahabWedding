import QRCodeCore from 'qrcode/lib/core/qrcode.js';

const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

// Precompute CRC32 table for PNG chunks
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBytes = new TextEncoder().encode(type);
  const chunk = new Uint8Array(4 + 4 + data.length + 4);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length, false);
  chunk.set(typeBytes, 4);
  chunk.set(data, 8);
  const crcInput = chunk.subarray(4, 8 + data.length);
  view.setUint32(8 + data.length, crc32(crcInput), false);
  return chunk;
}

async function zlibDeflate(rawBytes) {
  const stream = new Blob([rawBytes]).stream().pipeThrough(new CompressionStream('deflate'));
  const compressedBuffer = await new Response(stream).arrayBuffer();
  return new Uint8Array(compressedBuffer);
}

/**
 * Generate a crisp 8-bit indexed PNG buffer for a QR code string.
 * Matches server.js styling: width=768, margin=2, dark=#111827, light=#FFFFFF.
 */
export async function generateQrPng(text, { width = 768, margin = 2 } = {}) {
  const qr = QRCodeCore.create(text, { errorCorrectionLevel: 'M' });
  const moduleCount = qr.modules.size;
  const moduleData = qr.modules.data;
  const totalModules = moduleCount + margin * 2;
  const size = Math.max(totalModules, width);

  // Build filtered scanlines: 1 filter byte (0) + size palette-index bytes per row
  const rowStride = 1 + size;
  const raw = new Uint8Array(size * rowStride);

  for (let y = 0; y < size; y++) {
    const modY = Math.floor((y * totalModules) / size) - margin;
    const rowOffset = y * rowStride;
    raw[rowOffset] = 0; // Filter type 0 (None)

    if (modY < 0 || modY >= moduleCount) continue;

    const modRowStart = modY * moduleCount;
    for (let x = 0; x < size; x++) {
      const modX = Math.floor((x * totalModules) / size) - margin;
      if (modX >= 0 && modX < moduleCount && moduleData[modRowStart + modX]) {
        raw[rowOffset + 1 + x] = 1; // Palette index 1 = #111827
      }
    }
  }

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, size, false);
  ihdrView.setUint32(4, size, false);
  ihdr[8] = 8; // Bit depth
  ihdr[9] = 3; // Color type: Indexed-color
  ihdr[10] = 0; // Compression method
  ihdr[11] = 0; // Filter method
  ihdr[12] = 0; // Interlace method

  // Palette: index 0 = #FFFFFF (light), index 1 = #111827 (dark)
  const plte = new Uint8Array([0xff, 0xff, 0xff, 0x11, 0x18, 0x27]);
  const idatData = await zlibDeflate(raw);

  const chunks = [
    PNG_SIGNATURE,
    makeChunk('IHDR', ihdr),
    makeChunk('PLTE', plte),
    makeChunk('IDAT', idatData),
    makeChunk('IEND', new Uint8Array(0)),
  ];

  const totalLength = chunks.reduce((sum, c) => sum + c.length, 0);
  const png = new Uint8Array(totalLength);
  let offset = 0;
  for (const c of chunks) {
    png.set(c, offset);
    offset += c.length;
  }

  return png;
}
