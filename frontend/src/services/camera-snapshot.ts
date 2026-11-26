import { drawVideoFrame } from "./frame-previews";

function usable(video: HTMLVideoElement | null | undefined): video is HTMLVideoElement {
  const source = video?.srcObject;
  return !!video && !video.paused && source instanceof MediaStream &&
    source.getVideoTracks().some(track => track.readyState === "live" && !track.muted);
}

export async function downloadCameraSnapshot(getVideo: () => HTMLVideoElement | null | undefined): Promise<boolean> {
  const video = getVideo();
  if (!usable(video)) return false;
  const source = video.srcObject;
  try {
    const canvas = drawVideoFrame(video);
    if (!canvas) return false;
    const image = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", 0.9));
    if (!image || getVideo() !== video || !usable(video) || video.srcObject !== source) return false;

    const url = URL.createObjectURL(image);
    try {
      const link = document.createElement("a");
      link.href = url;
      link.download = `camstream-${new Date().toISOString().replaceAll(":", "-")}.jpg`;
      document.body.append(link);
      try { link.click(); }
      finally { link.remove(); }
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    return true;
  } catch {
    return false;
  }
}
