import { Avatar, AvatarImage } from '@/components/ui/avatar';
import { Button, ButtonText } from '@/components/ui/button';
import { HStack } from '@/components/ui/hstack';
import ImageWithText from '@/components/ui/image-with-text';
import { Pressable } from '@/components/ui/pressable';
import { Text } from '@/components/ui/text';
import { VStack } from '@/components/ui/vstack';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/providers/AuthProvider';
import { Post, usedPosts } from '@/providers/PostsProvider';
import { useUploadFile } from '@/providers/uploadfile';
import * as Crypto from 'expo-crypto';
import * as ImagePicker from 'expo-image-picker';
import { router, useLocalSearchParams } from 'expo-router';
import { useVideoPlayer, VideoView } from 'expo-video';
import { Camera, Hash, Images, VideoIcon, X } from 'lucide-react-native';
import React, { useState } from 'react';
import { Alert, Image, Keyboard, KeyboardAvoidingView, Modal, Platform, TouchableWithoutFeedback, View, } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { createCompactStyleSheet } from '@/lib/compact-ui';
import Input from './input';

function DismissKeyboard({ children }: { children: React.ReactNode }) {
  if (Platform.OS === 'web') {
    return <View style={{ flex: 1 }}>{children}</View>;
  }

  return (
    <TouchableWithoutFeedback onPress={Keyboard.dismiss}>
      {children}
    </TouchableWithoutFeedback>
  );
}

export default () => {
  const { user } = useAuth();
  const { addPost } = usedPosts();
  const [text, setText] = useState('');
  const {updatePost} = usedPosts();
  //const isImagePostEnabled = useAppStore((state) => state.isImagePostEnabled);
  const [photo, setPhoto] = useState<string>('');          
  const [ImageFilename, setImageFilename] = useState<string | null>(null); 
  const [VideoFilename, setVideoFilename] = useState<string | null>(null); 
  const [isUploading, setIsUploading] = useState(false);
  const [isDebate, setIsDebate] = useState(false);
  const [showPostTypeSelection, setShowPostTypeSelection] = useState(false);
  const { cameraPhotoUri } = useLocalSearchParams<{ cameraPhotoUri?: string }>();
  const [video, setVideo] = useState<string | null>(null);
  const regex = /(#\w+)|(@\w+)|([^#@]+)/g;
  const textArray = Array.from(text.matchAll(regex), m => m[0]);



 
  const post: Post = {
    id: 'temp-id',
    user_id: (user as any)?.id || '',
    text,
    file: '',
    created_at: new Date().toISOString(),
  };
 
  const isDisabled = (!text.trim() && !photo && !video) || isUploading;
  
   const videoPlayer = useVideoPlayer(video, (player) => {
    player.loop = true;
  });

  React.useEffect(() => {
    if (video) {
      videoPlayer.play();
    } else {
      videoPlayer.pause();
    }
  }, [video, videoPlayer]);

  // Upload file to Supabase 
  const uploadFile = useUploadFile().uploadFile;

  const pickVideo = async () => {
    const { data: { user } } = await supabase.auth.getUser();
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['videos'],
      allowsEditing: false,
      quality: 1,
    });
    

    if (!result.canceled && result.assets?.[0]) {
      const videoUri = result.assets[0].uri;
      const videoId = result.assets[0].assetId ?? Crypto.randomUUID();
      const VideogeneratedName = `${Date.now()}.mp4`;

      console.log('=== PICK VIDEO DEBUG ===');
      console.log('Video URI:', videoUri);
      console.log('Generated name:', VideogeneratedName);


      const userId = (user as any)?.id;
      if (!userId) {
        Alert.alert('Upload error', 'User not signed in.');
        setVideo(null);
        setIsUploading(false);
        return;
      }

      setVideo(videoUri);
      setIsUploading(true);

      const uploadVideo = await uploadFile(
        userId,
        videoUri,
        'video/mp4',
        VideogeneratedName,
        result.assets[0].fileSize
      );

      setIsUploading(false);

      if (uploadVideo) {
        setVideoFilename(uploadVideo);
      } else {
        setVideo(null);
        setVideoFilename(null);
      }
    }
  };

  const addphoto = async () => {
    const { data: { user } } = await supabase.auth.getUser();
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsEditing: true,
      aspect: [4, 3],
      quality: 1,
    });

    

    if (!result.canceled && result.assets?.[0]?.uri) {
      const uri = result.assets[0].uri;
      const type = result.assets[0].mimeType ?? 'image/jpeg';
      const id = result.assets[0].assetId ?? Crypto.randomUUID();
      setPhoto(uri);

      
      const userId = (user as any)?.id;
      if (!userId) {
        Alert.alert('Upload error', 'User not signed in.');
        setPhoto('');
        setImageFilename(null);
        return;
      }
      const generatedName = `${Date.now()}.jpg`;
      const uploadedName = await uploadFile(
        userId,
        uri,
        type,
        generatedName,
        result.assets[0].fileSize
      );



      if (uploadedName) {
        setImageFilename(uploadedName);
      } else {
       
        setPhoto('');
        setImageFilename(null);
      }
    }
  };


  const handleIconPress = (idx: number) => {
    if (idx === 0) {
      addphoto();
    }
    else if(idx ===1){
      router.push({
        pathname:'/camera',
        params: {threadId: null}
      });
    }
    else if (idx === 2) {
      pickVideo();
    };
  }

  const submitPost = async (type: boolean) => {
    setIsDebate(type);

    if (!user) return;

     console.log('=== BEFORE INSERT ===');
     console.log('ImageFilename:', ImageFilename);
     console.log('VideoFilename:', VideoFilename);
     console.log('Will save:', ImageFilename || VideoFilename);
     console.log('=====================');

     console.log({
        id: post.id,
        parent_id: post.parent_id,
        text: post.text,
        user_id: post.user_id,
        created_at: post.created_at,
      });


    const mediaFile = VideoFilename ?? ImageFilename ?? null;
    const tagName = textArray.find((t) => t?.startsWith('#')) ?? null;

    try {
      if (tagName) {
        await supabase.from('Tag').upsert({ name: tagName, updated_at: new Date() }).select();
      }

      // Inserting post and request the related Tag row
      
      const { data, error } = await supabase
        .from('Post')
        .insert({
          id: Crypto.randomUUID(),
          user_id: (user as any)?.id,
          text,
          file: mediaFile,
          tag_name: tagName,
          debate_side: type ? 'root' : null,
        })
        .select('*, Tag(name)');

      if (error) {
        console.error('Post insert error:', error);
        return;
      }

      if (data && data[0]) {
        // Fetch user info for the new post
        const { data: userData, error: userError } = await supabase
          .from('User')
          .select('id, username, avatar')
          .eq('id', (user as any)?.id)
          .single();

        if (userError) {
          console.log('User fetch error:', userError);
        }

        
        const postWithUser = {
          ...data[0],
          isDebate: type,
          debate_side: type ? 'root' : null,
          user:
            userData || {
              id: (user as any)?.id,
              username: (user as any)?.username,
              avatar: (user as any)?.avatar,
            },
        };

        addPost(postWithUser);
        router.back();
      }
    } catch (err) {
      console.error('onPress error:', err);
    }
  };

  const handlePostTypeSelection = () => {
    if (isDisabled || isUploading) return;

    if (Platform.OS === 'web') {
      setShowPostTypeSelection(true);
      return;
    }

    Alert.alert(
      'Post type',
      'Do you want to post a debate or a regular post?',
      [
        {
          text: 'Regular post',
          onPress: () => submitPost(false),
        },
        {
          text: 'Debate',
          onPress: () => submitPost(true),
        },
        {
          text: 'Cancel',
          style: 'cancel',
        },
      ]
    );
  };

  const choosePostType = (type: boolean) => {
    setShowPostTypeSelection(false);
    void submitPost(type);
  };

  const icons = [Images, Camera, VideoIcon, Hash];



  return (
    <View style={styles.screenBackground}>
      <SafeAreaView style={[styles.container, Platform.OS === 'web' && styles.webContainer]}>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        keyboardVerticalOffset={75}
      >
        <DismissKeyboard>
          <VStack style={{ flex: 1, justifyContent: 'space-between' }}>
            {/* Header */}
            <HStack style={styles.headerRow}>
              <Button
                onPress={() => router.back()}
                size="md"
                variant="link"
                style={styles.cancelButton}
              >
                <ButtonText style={styles.cancelText}>Cancel</ButtonText>
              </Button>
              <Text style={styles.headerTitle}>New opinion</Text>
              <View style={{ width: 40 }} />
            </HStack>

            {/* Main content */}
            <VStack style={styles.body}>
              <HStack style={styles.composeRow}>
                {(user as any)?.avatar ? (
                  <Image
                    source={{ uri:  `${process.env.EXPO_PUBLIC_SUPABASE_URL}/storage/v1/object/public/files/${(user as any)?.id}/${(user as any)?.avatar}` }}
                    style={[styles.grayCircleAvatar, styles.avatarMarginTop]}
                    onError={(e) => console.log('Avatar load failed:', (user as any)?.avatar, e.nativeEvent)}
                  />
                ) : (
                  <View style={[styles.grayCircleAvatar, styles.avatarMarginTop]}>
                    <Text style={styles.grayCircleText}>
                      {(user as any)?.username?.[0]?.toUpperCase() || '?'}
                    </Text>
                  </View>
                )}

                <VStack style={styles.inputArea}>
                  <Text style={styles.username}>
                    {(user as any)?.username || 'Unknown'}
                  </Text>
                  <Input 
                    value={{
                      id: 'temp-id',
                      user_id: (user as any)?.id || '',
                      text: text,
                      file: '',
                      created_at: new Date().toISOString(),
                    }}
                    onChange={(id, key, value) => {
                      if (key === 'text') {
                        setText(value);
                      }
                    }}
                    textArray={textArray}
                  />

                  {/* Local preview */}
                  {photo ? (
                    <View style={styles.imagePreviewContainer}>
                      <ImageWithText
                        textArray={textArray}
                        source={{ uri: photo }}
                        style={styles.imagePreview}
                      />
                      <Pressable
                        accessibilityLabel="Remove image"
                        accessibilityRole="button"
                        onPress={() => {
                          setPhoto('');
                          setImageFilename(null);
                        }}
                        style={styles.removeImageButton}
                      >
                        <X size={14} color="#ffffff" />
                      </Pressable>
                    </View>
                  ) : null}
                  {/* Video preview */}
                  {video ? (
                    <VideoView
                      player={videoPlayer}
                      style={{ width: 200, height: 200, borderRadius: 10, marginTop: 8 }}
                      contentFit="contain"
                      nativeControls={true}
                    />
                  ) : null}

                  <HStack style={styles.actionIconsRow}>
                    {icons.map((IconComponent, idx) => (
                      <Pressable onPress={() => handleIconPress(idx)} key={idx}>
                        <View>
                          <IconComponent size={23} color="white" strokeWidth={0.9} />
                        </View>
                      </Pressable>
                    ))}
                  </HStack>
                </VStack>
              </HStack>
            </VStack>

            {/* Post Button */}
            <HStack style={styles.footerRow}>
              <Text style={styles.replyInfo}>Anyone can reply or debate</Text>
              <Button
                style={[styles.postButton, { opacity: isDisabled ? 0.6 : 1 }]}
                onPress={handlePostTypeSelection}
                disabled={isDisabled || isUploading}
              >
                <ButtonText style={styles.postButtonText}>
                  {isUploading ? 'Uploading...' : 'Post'}
                </ButtonText>
              </Button>
            </HStack>
          </VStack>
        </DismissKeyboard>
      </KeyboardAvoidingView>
      </SafeAreaView>
      <Modal
        transparent
        animationType="fade"
        visible={showPostTypeSelection}
        onRequestClose={() => setShowPostTypeSelection(false)}
      >
        <View style={styles.postTypeModalBackdrop}>
          <View style={styles.postTypeModal}>
            <Text style={styles.postTypeTitle}>Post type</Text>
            <Text style={styles.postTypeDescription}>
              Do you want to post a debate or a regular post?
            </Text>
            <Pressable
              onPress={() => choosePostType(false)}
              style={styles.postTypeOption}
              accessibilityRole="button"
            >
              <Text style={styles.postTypeOptionText}>Regular post</Text>
            </Pressable>
            <Pressable
              onPress={() => choosePostType(true)}
              style={styles.postTypeOption}
              accessibilityRole="button"
            >
              <Text style={styles.postTypeOptionText}>Debate</Text>
            </Pressable>
            <Pressable
              onPress={() => setShowPostTypeSelection(false)}
              style={styles.postTypeCancel}
              accessibilityRole="button"
            >
              <Text style={styles.postTypeCancelText}>Cancel</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = createCompactStyleSheet({
  screenBackground: {
    flex: 1,
    backgroundColor: '#0f0f0f',
  },
  container: {
    flex: 1,
    backgroundColor: '#0f0f0f',
  },
  webContainer: {
    width: '100%',
    maxWidth: 560,
    alignSelf: 'center',
    marginTop: 64,
    paddingHorizontal: 20,
    backgroundColor: '#0f0f0f',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.08)',
  },
  postTypeModalBackdrop: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
    backgroundColor: 'rgba(0, 0, 0, 0.72)',
  },
  postTypeModal: {
    width: '100%',
    maxWidth: 360,
    padding: 20,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#333',
    backgroundColor: '#181818',
  },
  postTypeTitle: {
    color: '#fff',
    fontSize: 18,
    fontWeight: '700',
  },
  postTypeDescription: {
    color: '#a1a1aa',
    fontSize: 14,
    lineHeight: 20,
    marginTop: 6,
    marginBottom: 16,
  },
  postTypeOption: {
    minHeight: 48,
    justifyContent: 'center',
    paddingHorizontal: 12,
    borderRadius: 10,
    backgroundColor: '#222',
    marginTop: 8,
  },
  postTypeOptionText: {
    color: '#fff',
    fontSize: 15,
    fontWeight: '600',
  },
  postTypeCancel: {
    alignItems: 'center',
    paddingVertical: 12,
    marginTop: 4,
  },
  postTypeCancelText: {
    color: '#a1a1aa',
    fontSize: 14,
    fontWeight: '600',
  },

  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingTop: 28,
    paddingBottom: 8,
  },

  cancelButton: {
    width: 56,
  },

  cancelText: {
    color: '#b0b0b0',
    fontSize: 15,
  },

  headerTitle: {
    flex: 2,
    textAlign: 'center',
    fontWeight: 'bold',
    color: 'white',
    fontSize: 16,
    marginLeft: -28,
  },

  body: {
    flex: 1,
    paddingHorizontal: 16,
    paddingTop: 12,
  },

  composeRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    marginBottom: 12,
    borderRadius: 18,
    padding: 16,
  },

  inputArea: {
    flex: 1,
    marginLeft: 12,
  },

  username: {
    color: 'white',
    fontWeight: 'bold',
    fontSize: 16,
    marginBottom: 2,
  },

  inputBox: {
    backgroundColor: '#0f0f0f',
    borderRadius: 14,
    padding: 0,
    minHeight: 40,
    justifyContent: 'flex-start',
    marginBottom: 8,
  },

  inputText: {
    color: 'white',
    fontSize: 14,
    minHeight: 40,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },

  imagePreviewContainer: {
    position: 'relative',
    width: 100,
    height: 100,
    marginTop: 8,
    borderRadius: 10,
    overflow: 'hidden',
  },

  imagePreview: {
    width: '100%',
    height: '100%',
    borderRadius: 10,
  },

  removeImageButton: {
    position: 'absolute',
    top: 5,
    right: 5,
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: 'rgba(0, 0, 0, 0.75)',
    alignItems: 'center',
    justifyContent: 'center',
  },

  actionIconsRow: {
    flexDirection: 'row',
    marginTop: 8,
    marginBottom: 8,
    justifyContent: 'flex-start',
    gap: 38,
  },

  footerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingBottom: 16,
  },

  replyInfo: {
    color: '#888',
    fontSize: 15,
  },

  postButton: {
    borderRadius: 9999,
    paddingHorizontal: 24,
    paddingVertical: 8,
    backgroundColor: '#fffefeff',
    shadowColor: '#ffffffff',
    shadowOpacity: 0.08,
    shadowRadius: 6,
    elevation: 1,
  },

  postButtonText: {
    color: '#111111',
    fontWeight: '700',
  },

  grayCircleAvatar: {
    backgroundColor: '#232323',
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },

  grayCircleText: {
    color: '#fff',
    fontSize: 14,
    fontWeight: 'bold',
    textAlign: 'center',
  },

  avatarMarginTop: {
    marginTop: 8,
  },
});
