import type { CameraSummary, StreamSummary } from "../services/contracts";
import { useOptional } from "./lazy-management";

const loadClips = () => import("./clip-tools");
const loadTalk = () => import("./talk-control");

export default function PlayerTools({ camera, stream, epoch, live, clips, talk }: {
  camera: CameraSummary; stream: StreamSummary; epoch: string | undefined; live: boolean; clips: boolean; talk: boolean;
}) {
  const { Content: Clips, failed: clipsFailed } = useOptional(loadClips, clips);
  const { Content: Talk, failed: talkFailed } = useOptional(loadTalk, talk);
  return <>
    {clips && Clips && <Clips camera={camera} stream={stream} epoch={epoch} live={live} />}
    {talk && Talk && epoch && <Talk camera={camera.id} epoch={epoch} live={live} />}
    {(clips && clipsFailed || talk && talkFailed) && <p role="status">Couldn’t load controls.</p>}
  </>;
}
