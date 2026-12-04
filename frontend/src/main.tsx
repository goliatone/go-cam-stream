import { render } from "preact";
// The shared components' styles, then the layout's; the shell's own follow
// with its module.
import "./ui/index.css";
import "./styles.css";
import { useOptional } from "./components/lazy-management";
import { APIClient } from "./services/api";
import { openRoute } from "./shell/router";
import { Shell } from "./shell/shell";
import { createCatalogStore } from "./stores/catalog";
import type { ManagementState } from "./stores/management";
import { createPlaybackStore } from "./stores/playback";
import { createStore, provideStores } from "./stores/store";

const loadManagement = () => import("./hooks/use-management");
const api = new APIClient();
const catalog = createCatalogStore(api);
const playback = createPlaybackStore(api, catalog);
provideStores({ catalog, playback, management: createStore<ManagementState>({}) });
// The stores live as long as the page.
catalog.start();
playback.start();
// `/` and saved links without a route open Live before the first render.
openRoute();

function Page() {
  const { Content: Management } = useOptional(loadManagement);
  return <><Shell />{Management && <Management />}</>;
}
render(<Page />, document.getElementById("app")!);
