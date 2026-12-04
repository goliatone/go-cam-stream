import type { StreamRef, StreamStatus } from "../services/contracts";
import type { ViewerAPI } from "../services/api";
import { PlaybackController, type PlaybackSnapshot } from "../services/playback";
import { detachVideo, fullscreen, mediaControls, pictureInPicture } from "../services/browser-media";
import { linkFor, parseLink, withView } from "../services/links";
import { FramePreviews } from "../services/frame-previews";
import type { PlayerPresentation } from "../components/player";
import type { PreviewSource } from "../components/tile-preview";
import type { CatalogStore } from "./catalog";
import { createStore, type Store } from "./store";

/** A playing camera's tile frame is kept this long after it starts, then this often. */
export const FIRST_FRAME_MS = 2000;
export const FRAME_EVERY_MS = 15000;

/** This page's playback session, as the player shows it. */
export interface ViewerInput {
  selection: StreamRef;
  status?: StreamStatus | undefined;
  /** When this page last received a newer observation (performance.now()). */
  statusAt?: number | undefined;
  /** Since when this page has asked for status; unset while it does not. */
  observingSince?: number | undefined;
  presentation: PlayerPresentation;
}
/** A new state also follows each frame kept of a camera. */
export interface PlaybackState {
  viewer?: ViewerInput | undefined;
}
export interface PlaybackStore extends Store<PlaybackState> {
  /** The view the page address asked for; screens resolve it against the catalog. */
  readonly initialSelection: Partial<StreamRef>;
  /** Plays a stream, or none. The page holds at most one session. */
  select(ref: StreamRef | undefined): void;
  /** What a camera's thumbnail shows: the last frame this page played of it. */
  previewFor(camera: string): PreviewSource;
  /** Plays the selection again after its source was reset. */
  recovered(): Promise<void>;
  /** Follows the page's visibility and lifetime; the stop ends the session. */
  start(): () => void;
}

// Replace the address without adding a history entry. Browsers rate-limit
// history updates and may throw; the view itself must not depend on it.
function showAddress(link: string) {
  const next = withView(location.href, link);
  if (next === location.href) return;
  try {
    history.replaceState(history.state, "", next);
  } catch {
    // The address catches up on the next selection or history traversal.
  }
}

/** The playback session, its video element and the frames kept of each camera. */
export function createPlaybackStore(api: ViewerAPI, catalog: CatalogStore): PlaybackStore {
  const store = createStore<PlaybackState>({});
  const frames = new FramePreviews();
  const cameras = () => catalog.get().catalog.cameras;
  let alive = true;
  let snapshot: PlaybackSnapshot | undefined;
  let needsPlay = false;
  let paused = false;
  let controls = mediaControls(null);
  let video: HTMLVideoElement | null = null;
  // The media the video shows and its camera.
  let media: MediaStream | null = null;
  let mediaCamera: string | undefined;
  // Address of the view on screen. Fragment links such as the skip link add
  // same-document history entries; traversing them must not leave the address
  // naming a camera this page no longer shows.
  let viewLink: string | undefined;
  let live: string | undefined;
  let liveTimer: ReturnType<typeof setTimeout> | undefined;
  let denied = false;
  // Nothing is kept of a camera that left the list, or once the page unloads.
  const keepFrame = (node: HTMLVideoElement | null) => {
    const camera = mediaCamera;
    if (node && camera && node.srcObject && node.srcObject === media && cameras().some((item) => item.id === camera))
      frames.capture(camera, node);
  };
  // The video shows the session's media. The player binds its video once the
  // session is published, so media that arrives first is shown on binding.
  function showMedia() {
    const node = video;
    const stream = snapshot?.media ?? null;
    if (!node || node.srcObject === stream) return;
    // A stop or a new connection replaces the media; keep what it showed.
    keepFrame(node);
    node.srcObject = media = stream;
    mediaCamera = stream ? snapshot?.selection.camera_id : undefined;
    node.muted = true;
    needsPlay = paused = false;
    controls = mediaControls(node);
    if (stream)
      void node.play().catch(() => {
        if (alive && video === node && media === stream) {
          needsPlay = true;
          publish();
        }
      });
  }
  const controller = new PlaybackController(api, (next) => {
    if (!alive) return;
    snapshot = next;
    showMedia();
    // Playback refused for lost access means the list changed; load it again.
    if (next?.error?.code === "access_denied" && !denied) catalog.reload();
    denied = next?.error?.code === "access_denied";
    // A playing camera's frame is kept soon after it starts and then
    // periodically, so its tile stays close to what this page last saw.
    const playing = next?.state === "playing" ? next.selection.camera_id : undefined;
    if (playing !== live) {
      live = playing;
      clearTimeout(liveTimer);
      if (playing)
        liveTimer = setTimeout(function keep() {
          keepFrame(video);
          liveTimer = setTimeout(keep, FRAME_EVERY_MS);
        }, FIRST_FRAME_MS);
    }
    publish();
  });

  // Stable ref preserves the video node and its browser-owned PiP presentation
  // across status updates. Selection changes unmount and detach the old node.
  function bindVideo(node: HTMLVideoElement | null) {
    const old = video;
    if (old && old !== node) {
      // Leaving a camera, or opening the grid, keeps its last frame.
      keepFrame(old);
      old.onplaying = old.ontimeupdate = old.onwaiting = old.onloadedmetadata = old.onemptied = old.onpause = old.onplay = old.onerror = null;
      void detachVideo(old);
    }
    video = node;
    if (!node) return;
    node.muted = true;
    const playing = () => {
      if (!alive || video !== node) return;
      if (!node.paused && node.readyState >= 2) {
        controller.playing();
        needsPlay = false;
      }
      controls = mediaControls(node);
      publish();
    };
    node.onplaying = node.ontimeupdate = playing;
    // A picture-in-picture pause button, a media key or the OS can pause
    // live video. Media keeps arriving, so show Paused and offer Play.
    node.onpause = () => {
      if (alive && video === node && node.srcObject) {
        paused = true;
        publish();
      }
    };
    node.onplay = () => {
      if (alive && video === node) {
        paused = false;
        publish();
      }
    };
    node.onwaiting = () => controller.waiting();
    node.onerror = () => controller.mediaError();
    // Controls depend on the element's media. Removing it empties the
    // element, so iPhone's video-only fullscreen must not stay enabled.
    node.onloadedmetadata = node.onemptied = () => {
      if (alive && video === node) {
        controls = mediaControls(node);
        publish();
      }
    };
    controls = mediaControls(node);
    showMedia();
    publish();
  }

  function publish() {
    const moving = live;
    store.set({
      viewer: snapshot && {
        selection: snapshot.selection,
        status: snapshot.status,
        statusAt: snapshot.statusAt,
        observingSince: snapshot.observingSince,
        presentation: {
          state: snapshot.state,
          recoverBy: snapshot.recoverBy,
          retryAt: snapshot.retryAt,
          error: snapshot.error,
          transport: snapshot.transport,
          needsPlay,
          paused,
          reloadRequired: snapshot.reloadRequired ?? false,
          controls,
          videoRef: bindVideo,
          actions: {
            onMove:
              moving && api.move && cameras().some((camera) => camera.id === moving && camera.can_move)
                ? (direction) => api.move!(moving, direction)
                : undefined,
            // The controller reports progress through snapshots and publishes
            // connecting at once, so the player's pending action ends here
            // rather than holding every control until media arrives.
            onRetry: () => {
              void controller.retry();
            },
            // Ends this page's session; the stopped view offers Play (retry).
            onStop: () => controller.stop(),
            // Media keeps arriving while paused; the pause event shows Play.
            onPause: () => video?.pause(),
            onPlay: async () => {
              const node = video;
              if (!node) return;
              const shown = node.srcObject;
              await node.play();
              if (alive && video === node && node.srcObject === shown) {
                needsPlay = false;
                publish();
              }
            },
            onMute: async (muted) => {
              const node = video;
              if (!node) return;
              node.muted = muted;
              try {
                await node.play();
              } catch (error) {
                node.muted = true;
                throw error;
              }
            },
            onFullscreen: (target) => (video ? fullscreen(video, target) : Promise.resolve()),
            onPictureInPicture: () => (video ? pictureInPicture(video) : Promise.resolve()),
          },
        },
      },
    });
  }

  // Each frame kept publishes a new state, so thumbnails render again.
  frames.subscribe(publish);
  // Frames go with the cameras that leave the list, and all of them when
  // access is denied. A failed refresh keeps them.
  catalog.subscribe(() => {
    const { catalog: list, error } = catalog.get();
    if (error?.code === "access_denied") frames.clear();
    else if (!error) frames.retain(list.cameras.map((camera) => camera.id));
    // Moving depends on the camera's catalog entry.
    if (snapshot) publish();
  });

  return {
    ...store,
    initialSelection: parseLink(location.search),
    select(ref) {
      const camera = ref && cameras().find((item) => item.id === ref.camera_id);
      const stream = camera?.streams.find((item) => item.id === ref!.stream_id);
      needsPlay = paused = false;
      void controller.select(ref, stream?.capabilities);
      // Keep the address on the effective view without adding history entries.
      // Loading, denied and empty states leave it alone, so a reload retries it.
      if (camera) showAddress((viewLink = linkFor(camera, ref!.stream_id)));
    },
    previewFor: (camera) => frames.previewFor(camera),
    recovered: async () => {
      await controller.stop();
      await controller.retry();
    },
    start() {
      const visibility = () => controller.observe(document.visibilityState !== "hidden");
      // A page opened in a background tab starts hidden.
      visibility();
      const pagehide = (event: PageTransitionEvent) => {
        // Frames live only as long as the page, and none is kept as it goes.
        mediaCamera = undefined;
        frames.clear();
        if (event.persisted) {
          void controller.select(undefined);
          return;
        }
        void controller.dispose(true).catch(() => {});
      };
      const popstate = () => {
        if (viewLink) showAddress(viewLink);
      };
      document.addEventListener("visibilitychange", visibility);
      window.addEventListener("pagehide", pagehide);
      window.addEventListener("popstate", popstate);
      return () => {
        alive = false;
        clearTimeout(liveTimer);
        document.removeEventListener("visibilitychange", visibility);
        window.removeEventListener("pagehide", pagehide);
        window.removeEventListener("popstate", popstate);
        if (video) void detachVideo(video);
        frames.clear();
        void controller.dispose().catch(() => {});
      };
    },
  };
}
