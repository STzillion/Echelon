
import { supabase } from '@/lib/supabase';
import { uploadFeedImage } from '@/lib/feed-image-upload';
import { useAuth } from '@/providers/AuthProvider';
import React, { useState } from 'react';
import { Alert } from 'react-native';
import { Post } from './PostsProvider';

const MAX_UPLOAD_BYTES = 50_000_000;

export function useUploadFile() {
  const { user } = useAuth();
  const [isUploading, setIsUploading] = useState(false);

  const uploadFile = async (
    id: string,
    uri: string,
    type: string,
    name: string,
    fileSize?: number,
    options?: { feedThumbnail?: boolean }
  ): Promise<string | null> => {
    try {
      if (fileSize !== undefined && fileSize >= MAX_UPLOAD_BYTES) {
        Alert.alert(
          'File too large',
          'Uploads must be smaller than 50 MB. Choose a smaller file.'
        );
        return null;
      }

      setIsUploading(true);

      const res = await fetch(uri);
      if (!res.ok) throw new Error('Could not read the selected file.');
      const arrayBuffer = await res.arrayBuffer();

      if (arrayBuffer.byteLength >= MAX_UPLOAD_BYTES) {
        Alert.alert(
          'File too large',
          'Uploads must be smaller than 50 MB. Choose a smaller file.'
        );
        return null;
      }

      if (options?.feedThumbnail) {
        if (!type.startsWith('image/')) {
          Alert.alert('Upload failed', 'Please select an image.');
          return null;
        }
        return await uploadFeedImage(id, uri, type, name, arrayBuffer);
      }

      const { data: { user: authUser } } = await supabase.auth.getUser();
      const authUid = authUser?.id;

      const path = `${id}/${name}`;
      console.log('=== UPLOAD DEBUG ===');
      console.log('Uploading to path:', path);
      console.log('ID passed:', id);
      console.log('Auth UID from Supabase:', authUid);
      console.log('IDs match?', id === authUid);
      console.log('Bucket: files');
      console.log('Content type:', type);
      console.log('====================');

      const { error } = await supabase.storage
        .from('files')
        .upload(`${id}/${name}`, arrayBuffer, {
          contentType: type,
          upsert: true,
        });

      if (error) throw error;
      return name;
    } catch (err) {
      console.error('Upload failed:', err);
      Alert.alert('Upload failed', 'Could not upload the file. Please try again.');
      return null;
    } finally {
      setIsUploading(false);
    }
  };

  return { uploadFile, isUploading };
}

export const PostContext = React.createContext({
  addpost: (post: Post) => {},
  useUploadFile: (id: string, uri: string, type: string | null, name: string) => () => Promise.resolve<string | null>(null),
  
});
