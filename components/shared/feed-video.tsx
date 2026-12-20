import { PostVideo } from '@/screens/video/postVideo';
import React from 'react';
import { View } from 'react-native';

type FeedViewport = { x: number; y: number; width: number; height: number };
type MeasureVideo = (viewport: FeedViewport, isCurrent: () => boolean) => void;

export function isVideoInViewport(video: FeedViewport, viewport: FeedViewport) {
  const visibleHeight = Math.min(video.y + video.height, viewport.y + viewport.height) - Math.max(video.y, viewport.y);
  const entirelyVisible = video.y >= viewport.y && video.y + video.height <= viewport.y + viewport.height;
  return video.width > 0 && video.height > 0 &&
    video.x < viewport.x + viewport.width && video.x + video.width > viewport.x &&
    visibleHeight > 0 && (entirelyVisible || visibleHeight >= viewport.height * 0.01);
}

export function useFeedVideoVisibility() {
  const viewportRef = React.useRef<React.ComponentRef<typeof View>>(null);
  const videoMeasurements = React.useRef(new Set<MeasureVideo>());
  const measurementVersion = React.useRef(0);
  const measureVideos = React.useCallback(() => {
    const version = ++measurementVersion.current;
    const viewport = viewportRef.current;
    if (!viewport) return;
    viewport.measureInWindow((x, y, width, height) => {
      const isCurrent = () => measurementVersion.current === version && viewportRef.current === viewport;
      if (!isCurrent() || width <= 0 || height <= 0) return;
      videoMeasurements.current.forEach((measure) => measure({ x, y, width, height }, isCurrent));
    });
  }, []);
  const subscribeVideo = React.useCallback((measure: MeasureVideo) => {
    videoMeasurements.current.add(measure);
    measureVideos();
    return () => { videoMeasurements.current.delete(measure); };
  }, [measureVideos]);
  React.useEffect(() => () => { measurementVersion.current += 1; }, []);

  return { viewportRef, measureVideos, subscribeVideo };
}

export function FeedVideo({
  uri,
  isFocused,
  isPostVisible = true,
  subscribe,
  measureVideos,
}: {
  uri: string;
  isFocused: boolean;
  isPostVisible?: boolean;
  subscribe: (measure: MeasureVideo) => () => void;
  measureVideos: () => void;
}) {
  const viewRef = React.useRef<React.ComponentRef<typeof View>>(null);
  const [isVisible, setIsVisible] = React.useState(false);

  React.useEffect(() => subscribe((viewport, isCurrent) => {
    const view = viewRef.current;
    if (!view) return;
    view.measureInWindow((x, y, width, height) => {
      if (!isCurrent() || viewRef.current !== view) return;
      setIsVisible(isVideoInViewport({ x, y, width, height }, viewport));
    });
  }), [subscribe]);

  return (
    <View cssInterop={false} ref={viewRef} collapsable={false} onLayout={measureVideos}>
      <PostVideo
        uri={uri}
        isVisible={isFocused && isPostVisible && isVisible}
        enforceVisibility
      />
    </View>
  );
}
