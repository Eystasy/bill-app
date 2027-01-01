/** Browser image helpers: compress uploads to <= 100KB and re-encode (drops EXIF/GPS). */

export async function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => {
      const result = String(fr.result || '');
      resolve(result.includes(',') ? result.slice(result.indexOf(',') + 1) : result);
    };
    fr.onerror = () => reject(new Error('读取图片失败'));
    fr.readAsDataURL(blob);
  });
}

export function base64ToBlob(base64: string, type = 'image/jpeg'): Blob {
  const raw = base64.includes(',') ? base64.slice(base64.indexOf(',') + 1) : base64;
  const bin = atob(raw);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type });
}

export async function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result));
    fr.onerror = () => reject(new Error('读取文件失败'));
    fr.readAsDataURL(blob);
  });
}

interface SourceImage {
  source: CanvasImageSource;
  width: number;
  height: number;
  close: () => void;
}

async function loadSource(file: Blob): Promise<SourceImage> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        close: () => bitmap.close(),
      };
    } catch {
      // iOS 15 Safari has partial createImageBitmap support; fall through to <img>.
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('无法读取这张图片'));
      el.src = url;
    });
    return {
      source: img,
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      close: () => URL.revokeObjectURL(url),
    };
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  }
}

function canvasToJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => {
        if (b) resolve(b);
        else reject(new Error('图片压缩失败'));
      },
      'image/jpeg',
      quality,
    );
  });
}

/**
 * Re-encode an image on a canvas until it is at most `max` bytes.
 * Re-encoding removes EXIF metadata (including GPS) on every platform.
 */
export async function compressImage(file: Blob, max = 100 * 1024, startMaxDim = 1080): Promise<Blob> {
  const img = await loadSource(file);
  try {
    if (!img.width || !img.height) throw new Error('图片尺寸无效');
    let w = Math.min(img.width, startMaxDim);
    while (w >= 320) {
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(w));
      c.height = Math.max(1, Math.round((img.height * w) / img.width));
      const ctx = c.getContext('2d');
      if (!ctx) throw new Error('浏览器不支持图片压缩');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(img.source, 0, 0, c.width, c.height);
      for (const q of [0.86, 0.72, 0.58, 0.44, 0.32]) {
        const blob = await canvasToJpeg(c, q);
        if (blob.size <= max) return blob;
      }
      w = Math.round(w * 0.85);
    }
    throw new Error('图片无法压缩到 100KB 以内，请裁剪后重试');
  } finally {
    img.close();
  }
}

/** Downscale avatars to a friendly square and keep them under 100KB. */
export async function compressAvatar(file: Blob): Promise<string> {
  const blob = await compressImage(file, 100 * 1024, 512);
  return blobToDataUrl(blob);
}

export function isImageBlob(blob: Blob): boolean {
  return /^image\/(jpeg|png|webp|jpg)$/i.test(blob.type) || blob.size > 0;
}
