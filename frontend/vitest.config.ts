import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "jsdom",
    restoreMocks: true,
    // styles.test.ts imports the viewer's stylesheets as text with `?raw`; every
    // other CSS import stays an empty module.
    css: { include: [/\/src\/(?:styles|ui\/[\w-]+)\.css\?raw$/] },
  },
});
