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
import { Alert, Image, Keyboard, KeyboardAvoidingView, Platform, ScrollView, TouchableWithoutFeedback, View, } from 'react-native';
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

const DEBATABLE_POST_CHARACTER_LIMIT = 350;

const getCharacterCount = (value: string) => value.length;

const limitCharacters = (value: string, limit: number) => value.slice(0, limit);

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
 
  const isDisabled =
    (!text.trim() && !photo && !video) ||
    isUploading ||
    (isDebate && getCharacterCount(text) > DEBATABLE_POST_CHARACTER_LIMIT);
  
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
      setIsUploading(true);
      try {
        const uploadedName = await uploadFile(
          userId,
          uri,
          type,
          generatedName,
          result.assets[0].fileSize,
          { feedThumbnail: true }
        );
        if (uploadedName) {
          setImageFilename(uploadedName);
        } else {
          setPhoto('');
          setImageFilename(null);
        }
      } finally {
        setIsUploading(false);
      }
    }
  };


  const handleIconPress = (idx: number) => {
    if (isUploading) return;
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

  const handlePostTypeChange = (type: boolean) => {
    setIsDebate(type);
    if (type) {
      setText((currentText) => limitCharacters(currentText, DEBATABLE_POST_CHARACTER_LIMIT));
    }
  };

  const submitPost = async (type: boolean) => {
    setIsDebate(type);

    if (!user) return;
    if (type && getCharacterCount(text) > DEBATABLE_POST_CHARACTER_LIMIT) {
      Alert.alert(
        'Character limit reached',
        `Debatable Posts can have up to ${DEBATABLE_POST_CHARACTER_LIMIT} characters, including spaces.`
      );
      return;
    }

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
            <ScrollView
              style={{ flex: 1 }}
              contentContainerStyle={{ flexGrow: 1 }}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode="on-drag"
              showsVerticalScrollIndicator={false}
            >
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
                        setText(isDebate ? limitCharacters(value, DEBATABLE_POST_CHARACTER_LIMIT) : value);
                      }
                    }}
                    textArray={textArray}
                  />

                  <View style={styles.postTypeSelectorRow}>
                    <Pressable
                      onPress={() => handlePostTypeChange(false)}
                      style={[styles.postTypeChoice, !isDebate && styles.postTypeChoiceSelected]}
                      accessibilityRole="button"
                      accessibilityState={{ selected: !isDebate }}
                    >
                      <Text style={[styles.postTypeChoiceText, !isDebate && styles.postTypeChoiceTextSelected]}>
                        Replies Post
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={() => handlePostTypeChange(true)}
                      style={[styles.postTypeChoice, isDebate && styles.postTypeChoiceSelected]}
                      accessibilityRole="button"
                      accessibilityState={{ selected: isDebate }}
                    >
                      <Text style={[styles.postTypeChoiceText, isDebate && styles.postTypeChoiceTextSelected]}>
                        Debatable Post
                      </Text>
                    </Pressable>
                  </View>
                  {isDebate ? (
                    <Text style={styles.characterCount}>
                      {getCharacterCount(text)}/{DEBATABLE_POST_CHARACTER_LIMIT} characters
                    </Text>
                  ) : null}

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
                        disabled={isUploading}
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
                      <Pressable onPress={() => handleIconPress(idx)} disabled={isUploading} key={idx}>
                        <View>
                          <IconComponent size={23} color="white" strokeWidth={0.9} />
                        </View>
                      </Pressable>
                    ))}
                  </HStack>
                </VStack>
                </HStack>
              </VStack>
            </ScrollView>

            {/* Post Button */}
            <HStack style={styles.footerRow}>
              <Text style={styles.replyInfo}>Anyone can reply or debate</Text>
              <Button
                style={[styles.postButton, { opacity: isDisabled ? 0.6 : 1 }]}
                onPress={() => void submitPost(isDebate)}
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
    flexGrow: 1,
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

  postTypeSelectorRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 8,
  },

  postTypeChoice: {
    borderRadius: 999,
    borderWidth: 1,
    borderColor: '#444',
    backgroundColor: '#181818',
    paddingHorizontal: 12,
    paddingVertical: 6,
  },

  postTypeChoiceSelected: {
    backgroundColor: '#ffffff',
    borderColor: '#ffffff',
  },

  postTypeChoiceText: {
    color: '#d4d4d8',
    fontSize: 13,
    fontWeight: '600',
  },

  postTypeChoiceTextSelected: {
    color: '#111111',
  },

  characterCount: {
    color: '#888',
    fontSize: 12,
    marginTop: 4,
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
    flexShrink: 0,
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
