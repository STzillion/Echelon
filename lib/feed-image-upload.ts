import { supabase } from '@/lib/supabase';
import * as Crypto from 'expo-crypto';
import { File } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { Platform } from 'react-native';

const MAX_FEED_WIDTH = 800;
const MAX_FEED_HEIGHT = 1200;

function imageFormat(bytes: Uint8Array, contentType: string): { format: SaveFormat | null; contentType: string } {
  const png = [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value);
  if (png) {
    const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let offset = 8; offset + 12 <= bytes.length;) {
      const length = data.getUint32(offset);
      if (length > bytes.length - offset - 12) break;
      const chunk = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
      if (chunk === 'acTL') return { format: null, contentType: 'image/png' };
      if (chunk === 'IDAT' || chunk === 'IEND') break;
      offset += length + 12;
    }
    return { format: SaveFormat.PNG, contentType: 'image/png' };
  }
  const gif = bytes[0] === 71 && bytes[1] === 73 && bytes[2] === 70;
  const webp = bytes[0] === 82 && bytes[1] === 73 && bytes[2] === 70 && bytes[3] === 70 &&
    bytes[8] === 87 && bytes[9] === 69 && bytes[10] === 66 && bytes[11] === 80;
  if (gif) return { format: null, contentType: 'image/gif' };
  if (webp) return { format: null, contentType: 'image/webp' };
  if (bytes[0] === 255 && bytes[1] === 216) return { format: SaveFormat.JPEG, contentType: 'image/jpeg' };
  if (contentType === 'image/heic' || contentType === 'image/heif') return { format: SaveFormat.JPEG, contentType };
  return { format: null, contentType };
}

async function createThumbnail(uri: string, format: SaveFormat): Promise<ArrayBuffer> {
  const context = ImageManipulator.manipulate(uri, { maxWidth: MAX_FEED_WIDTH, maxHeight: MAX_FEED_HEIGHT });
  let thumbnailUri: string | undefined;
  try {
    const image = await context.renderAsync();
    try {
      const result = await image.saveAsync({ format, compress: 0.8 });
      thumbnailUri = result.uri;
    } finally {
      image.release();
    }
    const response = await fetch(thumbnailUri);
    if (!response.ok) throw new Error('Could not read the generated feed image.');
    return await response.arrayBuffer();
  } finally {
    context.release();
    if (thumbnailUri) {
      try {
        if (Platform.OS === 'web') URL.revokeObjectURL(thumbnailUri);
        else new File(thumbnailUri).delete();
      } catch (error) {
        console.warn('Could not remove temporary feed image:', error);
      }
    }
  }
}

export async function uploadFeedImage(
  userId: string,
  uri: string,
  contentType: string,
  name: string,
  original: ArrayBuffer
): Promise<string> {
  const image = imageFormat(new Uint8Array(original), contentType);
  const { format } = image;
  if (!format) console.warn('This image format will use the original in feeds:', image.contentType);
  const thumbnail = format ? await createThumbnail(uri, format) : null;
  const originalName = `${Crypto.randomUUID()}-${name}`;
  const originalPath = `${userId}/${originalName}`;
  const bucket = supabase.storage.from('files');
  const { error: originalError } = await bucket.upload(originalPath, original, { contentType: image.contentType, upsert: false });
  if (originalError) throw originalError;

  if (!thumbnail || thumbnail.byteLength >= original.byteLength || !format) return originalName;

  const extension = format === SaveFormat.PNG ? 'png' : 'jpg';
  const thumbnailName = `${originalName}.feed.${extension}`;
  try {
    const { error } = await bucket.upload(`${userId}/${thumbnailName}`, thumbnail, {
      contentType: format === SaveFormat.PNG ? 'image/png' : 'image/jpeg',
      upsert: false,
    });
    if (error) throw error;
  } catch (error) {
    try {
      const { error: cleanupError } = await bucket.remove([originalPath]);
      if (cleanupError) console.error('Could not remove original after thumbnail upload failed:', cleanupError);
    } catch (cleanupError) {
      console.error('Could not remove original after thumbnail upload failed:', cleanupError);
    }
    throw error;
  }
  return thumbnailName;
}
