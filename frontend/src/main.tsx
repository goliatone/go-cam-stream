import { render } from "preact";
import { useOptional } from "./components/lazy-management";
import { App } from "./app";
import { APIClient } from "./services/api";
import { createCatalogStore } from "./stores/catalog";
import type { ManagementState } from "./stores/management";
import { createPlaybackStore } from "./stores/playback";
import { createStore, provideStores } from "./stores/store";
import "./ui/index.css";
import "./styles.css";

const loadManagement = () => import("./hooks/use-management");
const api = new APIClient();
const catalog = createCatalogStore(api);
const playback = createPlaybackStore(api, catalog);
provideStores({ catalog, playback, management: createStore<ManagementState>({}) });
// The stores live as long as the page.
catalog.start();
playback.start();

function LiveViewer() {
  const { Content: Management } = useOptional(loadManagement);
  return <><App />{Management && <Management />}</>;
}
render(<LiveViewer />, document.getElementById("app")!);
