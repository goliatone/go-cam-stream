import type { ComponentChildren, ComponentType } from "preact";
import { useEffect, useState } from "preact/hooks";
import { CameraIcon } from "../components/icon";
import { StaleNotice } from "../screens/live/camera-panel";
import { CatalogMessage } from "../screens/live/live";
import { stores, useStore } from "../stores/store";
import { buttonClass } from "../ui/button";

/** What a screen of the Cameras area gets from the shell: the stale list's notice. */
export interface CameraScreenProps {
  notice?: ComponentChildren;
}

/**
 * A screen of the Cameras area, which loads on its first visit behind an
 * empty placeholder and shows at once on every later one. A failed load
 * offers to try again by loading the page afresh, since a browser may keep a
 * failed module and a new release may have replaced it. The camera list's
 * failure, and with `empty` an empty list, show here without the screen.
 * Screens that load later take these parts from here, as importing them would
 * split the app's first chunk.
 */
export function lazyScreen(load: () => Promise<ComponentType<CameraScreenProps>>, empty = false): ComponentType {
  let View: ComponentType<CameraScreenProps> | undefined;
  return function LazyScreen() {
    const { catalog, loading, error, stale } = useStore(stores.catalog);
    const { onAddCamera } = useStore(stores.management);
    const [, loaded] = useState(0);
    const [failed, setFailed] = useState(false);
    useEffect(() => {
      if (View) return;
      let active = true;
      load().then(
        (view) => {
          View = view;
          if (active) loaded(1);
        },
        () => active && setFailed(true),
      );
      return () => {
        active = false;
      };
    }, []);
    const notice = stale && <StaleNotice refresh={stores.catalog.refresh} />;
    if (!location.pathname.startsWith("/add") && (error || (empty && !loading && !catalog.cameras.length)))
      return (
        <main id="viewer" class="camera-page" tabIndex={-1}>
          <h1 class="view-title">Cameras</h1>
          <CatalogMessage error={error} onAddCamera={empty && onAddCamera ? () => onAddCamera() : undefined}>
            {notice}
          </CatalogMessage>
        </main>
      );
    if (View) return <View notice={notice} />;
    return failed ? (
      <main id="viewer" class="catalog-message" tabIndex={-1}>
        <CameraIcon />
        <h1>Couldn’t load this page</h1>
        <p>Check the connection to Camstream, then try again.</p>
        {/* A link the router leaves to the browser, which loads the page again. */}
        <a class={buttonClass("primary")} href={location.pathname + location.search} target="_self">
          Try again
        </a>
      </main>
    ) : (
      <main id="viewer" tabIndex={-1} aria-busy="true">
        <p class="sr-only" role="status">
          Loading…
        </p>
      </main>
    );
  };
}
