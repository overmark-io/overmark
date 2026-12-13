import { deflateSync } from "node:zlib";

// Image fixtures for the storage and upload tests (screenshots design §10.1). PNGs are built
// here with node:zlib at any size; the WebP and JPEG files are 32 × 32 constants made once in a
// Chromium page (and two with libwebp/libjpeg tools):
//
//   const c = document.createElement("canvas"); c.width = 32; c.height = 32;
//   const g = c.getContext("2d"); g.fillStyle = "#2563eb"; g.fillRect(0, 0, 32, 32);
//   g.fillStyle = "#f91c3d"; g.fillRect(8, 8, 16, 16);
//   c.toDataURL("image/webp", 0.82)   → WEBP_LOSSY   (VP8X + ICCP + VP8)
//   c.toDataURL("image/webp", 1)      → WEBP_LOSSLESS (VP8X + ICCP + VP8L)
//   c.toDataURL("image/jpeg", 0.85)   → JPEG_BASELINE (APP0, APP2 ICC, SOF0)
//   alpha: a clear canvas, fillStyle "rgba(37,99,235,0.5)", fillRect(4, 4, 24, 24), WebP 0.82
//                                     → WEBP_ALPHA (VP8X + ICCP + ALPH + VP8)
//   cjpeg -progressive -quality 85 (the same picture)       → JPEG_PROGRESSIVE (SOF2)
//   img2webp -loop 0 a.png -d 100 b.png -o anim.webp        → WEBP_ANIMATED (ANIM, ANMF)

const b64 = (s: string) => new Uint8Array(Buffer.from(s, "base64"));

export const WEBP_LOSSY = b64(
  `UklGRkQCAABXRUJQVlA4WAoAAAAgAAAAHwAAHwAASUNDUMgBAAAAAAHIAAAAAAQwAABtbnRyUkdCIFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAAAADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAAABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0AAABjAAAADxtbHVjAAAAAAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAAAABimQAAt4UAABjaWFlaIAAAAAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEAAAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADZWUDggVgAAADAEAJ0BKiAAIAA+YS6TRyQioaEoCACADAloALsv6HgH4Afrl/jgCJvv8AD+7hwDb/+ynpLVq2//kCWs1v/AmlCamdvsnF2ZV2lkAAR/1kq7///EOgAA`,
);

export const WEBP_LOSSLESS = b64(
  `UklGRhQCAABXRUJQVlA4WAoAAAAgAAAAHwAAHwAASUNDUMgBAAAAAAHIAAAAAAQwAABtbnRyUkdCIFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAAAADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAAABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0AAABjAAAADxtbHVjAAAAAAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAAAABimQAAt4UAABjaWFlaIAAAAAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEAAAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADZWUDhMJgAAAC8fwAcAD/Cx3JdQX2p9/oMHZNI28W+695iBiP7PAwAAAID62lsA`,
);

export const WEBP_ALPHA = b64(
  `UklGRrwCAABXRUJQVlA4WAoAAAAwAAAAHwAAHwAASUNDUMgBAAAAAAHIAAAAAAQwAABtbnRyUkdCIFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAAAADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAAABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0AAABjAAAADxtbHVjAAAAAAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAAAABimQAAt4UAABjaWFlaIAAAAAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEAAAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADZBTFBIHAAAAAEPMIAREUJRADKQBvq31MCTHQEi+j8BiGXzN8RWUDggqgAAANAGAJ0BKiAAIAA+YSyTRqQioaEoCACADAlsALsyhITHgFM78gX4DzAcwBof/R/+ib/bt5e/aD4XfJAAm+bHkAD+7c7fq70XuQSK6Op8ed44gx5bZ/Om9pfKvdyYWOI/7oXv5UXeF8ku7VZD/h54ELOEAdHK0R0PweN/8P4oB5yS7tVqf4xf+B4+YIKAWuT7gyQEMww3lV19dxCSVwxCEWsBbAtp8NaWAAAA`,
);

export const WEBP_ANIMATED = b64(
  "UklGRqIAAABXRUJQVlA4WAoAAAASAAAAHwAAHwAAQU5JTQYAAAD/////AABBTk1GOAAAAAAAAAAAAB8AAB8AAGQAAAJWUDhMIAAAAC8fwAcAD3COo7Pkv8d1/kMLYhpC/9JuUyCi/xNgD7ccQU5NRjYAAAAAAAAAAAAfAAAfAABkAAAAVlA4TB0AAAAvH8AHEA8wHJM/PfMf8BDTEPqXdpsCEf2fAHu45QA=",
);

export const JPEG_BASELINE = b64(
  `/9j/4AAQSkZJRgABAQAAAQABAAD/4gHYSUNDX1BST0ZJTEUAAQEAAAHIAAAAAAQwAABtbnRyUkdCIFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAAAADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAAABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0AAABjAAAADxtbHVjAAAAAAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAAAABimQAAt4UAABjaWFlaIAAAAAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEAAAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADb/2wBDAAUDBAQEAwUEBAQFBQUGBwwIBwcHBw8LCwkMEQ8SEhEPERETFhwXExQaFRERGCEYGh0dHx8fExciJCIeJBweHx7/2wBDAQUFBQcGBw4ICA4eFBEUHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh7/wAARCAAgACADASIAAhEBAxEB/8QAFgABAQEAAAAAAAAAAAAAAAAAAgAG/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/EABYBAQEBAAAAAAAAAAAAAAAAAAADB//EACMRAAEDAgUFAAAAAAAAAAAAABEGEhMAIwECFRZhMUFCUWL/2gAMAwEAAhEDEQA/AMYkbVVIpNEitPee4AHGPuoIlE7pnvxxt8XFzvrKA3nrQRgJtSa3LaYwdySeMPVFsidrQX5JHeLQ1v1mJdx0qMEKRN63FdYw9iSOcPVESttrT2JJG+TQ13zmJdx0pgkJtN6JLde8dgAecfdFstt0wWI43eTi5vzlAbz1r//Z`,
);

export const JPEG_PROGRESSIVE = b64(
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAUDBAQEAwUEBAQFBQUGBwwIBwcHBw8LCwkMEQ8SEhEPERETFhwXExQaFRERGCEYGh0dHx8fExciJCIeJBweHx7/2wBDAQUFBQcGBw4ICA4eFBEUHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh7/wgARCAAgACADASIAAhEBAxEB/8QAFgABAQEAAAAAAAAAAAAAAAAABgAH/8QAFgEBAQEAAAAAAAAAAAAAAAAAAAQH/9oADAMBAAIQAxAAAAHMKS6HaakpokpqEpqj/8QAFBABAAAAAAAAAAAAAAAAAAAAQP/aAAgBAQABBQIH/8QAHhEAAQIHAQAAAAAAAAAAAAAAEQUSAAEVIjFBUWH/2gAIAQMBAT8BRESqPva0aOT7LkLaJS2XucdDA9n2ERbpb7HOGxg+T7C2t1RljWnZyPJcj//EAB8RAAADCQAAAAAAAAAAAAAAAAUREgABExUjMUFRYf/aAAgBAgEBPwEfH5RDpqUeSsXH7YAH5vEppSWTufHaYfAJvDqJSeDuXXaYAAJREqKUWCsfX7b/xAAUEAEAAAAAAAAAAAAAAAAAAABA/9oACAEBAAY/Agf/xAAUEAEAAAAAAAAAAAAAAAAAAABA/9oACAEBAAE/IQf/2gAMAwEAAgADAAAAEBikov/EABkRAAEFAAAAAAAAAAAAAAAAAAARMXGR0f/aAAgBAwEBPxDTgoEk5hwWCwYw4LBYMacFAknP/8QAGBEBAAMBAAAAAAAAAAAAAAAAEQBxkdH/2gAIAQIBAT8Q4TGg0CdJjALLOkxgFlnCY0GgT//EABQQAQAAAAAAAAAAAAAAAAAAAED/2gAIAQEAAT8QB//Z",
);

function crc32(bytes: Uint8Array): number {
  let c = ~0;
  for (const b of bytes) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

/** One PNG chunk with its length and CRC. */
export function pngChunk(type: string, data: Uint8Array = new Uint8Array()): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(Buffer.from(type, "latin1"), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  return new Uint8Array(Buffer.concat(parts));
}

const SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function ihdr(width: number, height: number, depth = 8, colour = 2): Uint8Array {
  const d = new Uint8Array(13);
  const view = new DataView(d.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  d[8] = depth;
  d[9] = colour;
  return pngChunk("IHDR", d);
}

export interface PngOptions {
  /** Chunks inserted before the first IDAT (e.g. `tEXt`, `acTL`). */
  before?: Uint8Array[];
  /** Chunks inserted after IDAT, before IEND. */
  after?: Uint8Array[];
  /** RGB of each pixel; default blocks of colour so a decoded image is recognisable. */
  pixel?: (x: number, y: number) => [number, number, number];
  /** Header dimensions that differ from the pixel data (a forged IHDR). */
  header?: { width: number; height: number };
}

/** A real, decodable RGB PNG of `width` × `height`. */
export function makePng(width: number, height: number, options: PngOptions = {}): Uint8Array {
  const pixel =
    options.pixel ??
    ((x: number, y: number): [number, number, number] =>
      (Math.floor(x / 64) + Math.floor(y / 64)) % 2 === 0 ? [37, 99, 235] : [249, 28, 61]);
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixel(x, y);
      raw[row + 1 + x * 3] = r;
      raw[row + 2 + x * 3] = g;
      raw[row + 3 + x * 3] = b;
    }
  }
  const h = options.header ?? { width, height };
  return concatBytes(
    SIGNATURE,
    ihdr(h.width, h.height),
    ...(options.before ?? []),
    pngChunk("IDAT", new Uint8Array(deflateSync(raw))),
    ...(options.after ?? []),
    pngChunk("IEND"),
  );
}

/** A `tEXt` chunk. */
export const textChunk = (key: string, value: string) =>
  pngChunk("tEXt", new Uint8Array(Buffer.from(`${key}\0${value}`, "latin1")));

/** An `acTL` chunk (APNG). */
export const actlChunk = () => pngChunk("acTL", new Uint8Array(8));

/** A JPEG APP1 segment with a fake EXIF payload holding `marker` text. */
export function exifSegment(marker: string): Uint8Array {
  const payload = Buffer.concat([Buffer.from("Exif\0\0", "latin1"), Buffer.from(marker)]);
  const head = Buffer.from([0xff, 0xe1, 0, 0]);
  head.writeUInt16BE(payload.length + 2, 2);
  return concatBytes(head, payload);
}

/** A JPEG COM segment. */
export function commentSegment(text: string): Uint8Array {
  const payload = Buffer.from(text);
  const head = Buffer.from([0xff, 0xfe, 0, 0]);
  head.writeUInt16BE(payload.length + 2, 2);
  return concatBytes(head, payload);
}

/** `jpeg` with `segments` inserted right after SOI. */
export function withJpegSegments(jpeg: Uint8Array, ...segments: Uint8Array[]): Uint8Array {
  return concatBytes(jpeg.subarray(0, 2), ...segments, jpeg.subarray(2));
}

/** A WebP RIFF chunk (padded to even length). */
export function webpChunk(type: string, data: Uint8Array): Uint8Array {
  const head = Buffer.alloc(8);
  head.write(type, 0, "latin1");
  head.writeUInt32LE(data.length, 4);
  return concatBytes(head, data, data.length % 2 ? new Uint8Array(1) : new Uint8Array());
}

/** `webp` (a VP8X file) with `chunks` appended and the EXIF/XMP flags set; RIFF size fixed. */
export function withWebpChunks(webp: Uint8Array, ...chunks: Uint8Array[]): Uint8Array {
  const out = Buffer.from(concatBytes(webp, ...chunks));
  out[20] = (out[20] as number) | 0x0c;
  out.writeUInt32LE(out.length - 8, 4);
  return new Uint8Array(out);
}
