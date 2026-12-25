const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Reads the size from the header; decoding a full screenshot just for this costs a frame. */
export async function readPngSize(blob: Blob): Promise<{ w: number; h: number }> {
  const head = new DataView(await blob.slice(0, 24).arrayBuffer());
  const isPng = head.byteLength === 24 && SIGNATURE.every((byte, i) => head.getUint8(i) === byte);
  const size = isPng ? { w: head.getUint32(16), h: head.getUint32(20) } : { w: 0, h: 0 };
  if (size.w === 0 || size.h === 0) throw new Error('The screenshot is not a valid PNG');
  return size;
}
