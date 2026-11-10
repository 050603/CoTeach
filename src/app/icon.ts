import { readFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

export const size = { width: 64, height: 64 };
export const contentType = 'image/png';
export const dynamic = 'force-static';

/** Build the browser icon once; keep the full-resolution brand asset for UI use. */
export default async function Icon() {
  const source = await readFile(path.join(process.cwd(), 'public/brand/coteach/icon-color.png'));
  const bytes = await sharp(source).resize(size.width, size.height).png().toBuffer();
  return new Response(new Uint8Array(bytes), { headers: { 'Content-Type': contentType } });
}
