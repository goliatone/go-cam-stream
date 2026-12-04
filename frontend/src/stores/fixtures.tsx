import { useRef, useState } from "preact/hooks";
import { App } from "../app";
import type { CameraList, CatalogRevision, ErrorBody, StreamRef } from "../services/contracts";
import type { PreviewSource } from "../components/tile-preview";
import type { CatalogState, CatalogStore } from "./catalog";
import type { ManagementState } from "./management";
import type { PlaybackState, PlaybackStore, ViewerInput } from "./playback";
import { createStore, provideStores, type Stores } from "./store";

/**
 * What fixture stores hold, and where their actions report. Tests and the
 * preview harness give these values directly; nothing is fetched or played.
 */
export interface FixtureProps extends ManagementState {
  catalog: CameraList;
  loading?: boolean | undefined;
  error?: ErrorBody | undefined;
  catalogStale?: boolean | undefined;
  viewer?: ViewerInput | undefined;
  /** The view the page address asks for. */
  initialSelection?: Partial<StreamRef> | undefined;
  /** The camera the screen asks the playback store to play. */
  onSelect?: ((selection: StreamRef | undefined) => void) | undefined;
  onReload?: (() => void) | undefined;
  /** The catalog's refresh; a revision it resolves to is the one returned. */
  refreshCatalog?: ((minimum?: CatalogRevision) => Promise<unknown>) | undefined;
  onRecovered?: (() => Promise<void>) | undefined;
  previewFor?: ((camera: string) => PreviewSource) | undefined;
  /**
   * Reports what a management host publishes. The management store then
   * follows the host rather than these props.
   */
  onManagement?: ((state: ManagementState) => void) | undefined;
}

const catalogState = (props: FixtureProps): CatalogState => ({
  catalog: props.catalog,
  loading: props.loading ?? false,
  error: props.error,
  stale: props.catalogStale ?? false,
});
const managementState = ({
  onAddCamera,
  cameraSettings,
  watchSelection,
  onReconnect,
  recoveryPending,
  management,
  viewpointPicker,
  clipTools,
}: FixtureProps): ManagementState => ({
  onAddCamera,
  cameraSettings,
  watchSelection,
  onReconnect,
  recoveryPending,
  management,
  viewpointPicker,
  clipTools,
});

/** Stores that hold the values `props()` gives and report actions to it. */
export function fixtureStores(props: () => FixtureProps): Stores {
  const catalog: CatalogStore = {
    ...createStore(catalogState(props())),
    refresh: async (minimum) => (await props().refreshCatalog?.(minimum)) as CatalogRevision | undefined,
    reload: () => props().onReload?.(),
    start: () => () => {},
  };
  const playback: PlaybackStore = {
    ...createStore<PlaybackState>({ viewer: props().viewer }),
    initialSelection: props().initialSelection ?? {},
    select: (ref) => props().onSelect?.(ref),
    previewFor: (camera) => props().previewFor?.(camera) ?? { kind: "none" },
    recovered: async () => {
      await props().onRecovered?.();
    },
    start: () => () => {},
  };
  const management = createStore(managementState(props()));
  management.subscribe(() => props().onManagement?.(management.get()));
  return { catalog, playback, management };
}

/**
 * Fixture stores that follow `props` on every render, provided to the page
 * as `main.tsx` provides the real ones.
 */
export function useFixtureStores(props: FixtureProps): Stores {
  const latest = useRef(props);
  latest.current = props;
  const [stores] = useState(() => fixtureStores(() => latest.current));
  provideStores(stores);
  stores.catalog.set(catalogState(props));
  stores.playback.set({ viewer: props.viewer });
  if (!props.onManagement) stores.management.set(managementState(props));
  return stores;
}

/** The viewer page reading fixture stores. */
export function FixtureApp(props: FixtureProps) {
  useFixtureStores(props);
  return <App />;
}
