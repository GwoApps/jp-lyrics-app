import type { CoverObject } from './cover-store.ts';
import type { CoverWidth } from './cover-thumb.ts';

interface ImagesBinding {
  input(stream: ReadableStream<Uint8Array>): {
    transform(options: { width: number; height: number; fit: 'scale-down' }): {
      output(options: { format: 'image/webp'; quality: number }): Promise<{ response(): Response }>;
    };
  };
}

const QUALITY = 80;

/** Resolve only the deployment binding; never send Spotify/external URLs here. */
async function cloudflareEnv(): Promise<{ IMAGES?: ImagesBinding } | null> {
  try {
    const { getCloudflareContext } = await import('@opennextjs/cloudflare');
    const { env } = await getCloudflareContext({ async: true });
    return env;
  } catch {
    return null;
  }
}

/** Return a smaller representation or let the caller serve the original. */
export async function resizeCover(cover: CoverObject, width: CoverWidth): Promise<CoverObject | null> {
  // Keep GIFs untouched, including animations. Only process uploaded raster art.
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(cover.mime)) return null;
  try {
    const env = await cloudflareEnv();
    let bytes: ArrayBuffer;
    if (env) {
      if (!env.IMAGES) return null;
      const result = await env.IMAGES.input(new Blob([cover.bytes]).stream())
        .transform({ width, height: width, fit: 'scale-down' })
        .output({ format: 'image/webp', quality: QUALITY });
      const response = result.response();
      if (!response.ok || response.headers.get('Content-Type') !== 'image/webp') return null;
      bytes = await response.arrayBuffer();
    } else {
      const { default: sharp } = await import('sharp');
      const image = sharp(Buffer.from(cover.bytes), { limitInputPixels: 16_000_000 });
      const metadata = await image.metadata();
      if (!metadata.format || !['jpeg', 'png', 'webp'].includes(metadata.format) || (metadata.pages ?? 1) > 1) return null;
      if (Math.max(metadata.width, metadata.height) <= width) return null;
      const webp = await image.rotate().resize(width, width, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality: QUALITY }).toBuffer();
      bytes = new Uint8Array(webp).buffer;
    }
    return bytes.byteLength > 0 && bytes.byteLength < cover.bytes.byteLength ? { bytes, mime: 'image/webp' } : null;
  } catch {
    return null;
  }
}
