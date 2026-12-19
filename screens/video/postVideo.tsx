import { VideoView, useVideoPlayer } from 'expo-video';
import { useEffect, useState } from 'react';
import { Platform, Pressable, View } from 'react-native';
import { createCompactStyleSheet } from '@/lib/compact-ui';

interface SocialVideoPlayerProps {
  uri: string;
  isVisible: boolean; // Track if in viewport
  enforceVisibility?: boolean;
}

export function PostVideo({ uri, isVisible, enforceVisibility = false }: SocialVideoPlayerProps) {
  const [isMuted, setIsMuted] = useState(true);
  const [showControls, setShowControls] = useState(false);
  const [aspectRatio, setAspectRatio] = useState<number | null>(null);

  const player = useVideoPlayer(uri, (player) => {
    player.loop = true;
    player.muted = true;
  });

  useEffect(() => {
    if (isVisible) {
      player.play();
    } else {
      player.pause();
    }
  }, [isVisible, player]);

  useEffect(() => {
    if (!enforceVisibility) return;
    const sub = player.addListener('playingChange', ({ isPlaying }) => {
      if (isPlaying && !isVisible) player.pause();
    });
    return () => sub.remove();
  }, [enforceVisibility, isVisible, player]);

  useEffect(() => {
    const sub = player.addListener('statusChange', (payload) => {
      if (payload.status === 'readyToPlay') {
        const size = player.videoTrack?.size;
        if (size?.width && size?.height) {
          setAspectRatio(size.width / size.height);
        }
      }
    });

    return () => sub.remove();
  }, []);

  const toggleMute = () => {
    player.muted = !isMuted;
    setIsMuted(!isMuted);
  };

  function getContainerStyle(aspectRatio: number | null): import("react-native").StyleProp<import("react-native").ViewStyle> {
    const displayAspectRatio = aspectRatio ?? (Platform.OS === 'web' ? 16 / 9 : null);
    if (!displayAspectRatio) {
      return {};
    }
    return {
      height: Platform.OS === 'web' ? 'auto' : undefined,
      aspectRatio: displayAspectRatio,
    };
  }

  return (
    <View style={[styles.container, getContainerStyle(aspectRatio)]}>
      <Pressable onPress={() => setShowControls(true)} style={styles.videoPressable}>
        <VideoView
          player={player}
          style={styles.video}
          contentFit="contain"
          nativeControls={showControls}
        />
      </Pressable>

      {/*<Pressable style={styles.muteButton} onPress={toggleMute}>
        {isMuted ? <VolumeX size={15} color="white" /> : <Volume2 size={15} color="white" />}
      </Pressable>
      */}
    </View>
  );
}


const styles = createCompactStyleSheet({
  container: {
    width: '100%',
    height: Platform.OS === 'web' ? 'auto' : 300,
    position: 'relative',
    borderRadius: 12,
    overflow: 'hidden',
  },
  videoPressable: {
    width: '100%',
    height: '100%',
    borderRadius: 12,
    overflow: 'hidden',
  },
  video: {
    width: '100%',
    height: '100%',
    borderRadius: 12,
  },
  muteButton: {
    position: 'absolute',
    bottom: 10,
    right: 10,
    backgroundColor: 'rgba(0,0,0,0.5)',
    padding: 5,
    borderRadius: 50,
  },
});