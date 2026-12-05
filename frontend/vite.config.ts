import { readFileSync } from "node:fs";
import { Agent } from "node:https";
import { defineConfig } from "vite";

// Development only. Production uses the same-origin Serve ingress. Never inject
// identity headers or disable TLS verification. An optional CA trusts the local
// controlled-media test ingress without altering the browser or system trust.
const origin = process.env.CAMSTREAM_API_ORIGIN;
if (
  origin &&
  (new URL(origin).protocol !== "https:" || new URL(origin).origin !== origin)
)
  throw new Error("CAMSTREAM_API_ORIGIN must be an HTTPS origin");
const ca = process.env.CAMSTREAM_DEV_CA;
// Vite wraps each dynamic import in a helper that first fetches the chunk's
// stylesheets and preloads its imports. With one stylesheet and module
// preloading off it has nothing to fetch, yet it costs the first load about
// 620 gzip bytes, so the import runs on its own. The app does not listen for
// the helper's vite:preloadError event.
const preloadHelper = "\0vite/preload-helper.js";
export default defineConfig({
  plugins: [
    {
      name: "plain-dynamic-imports",
      enforce: "pre",
      resolveId: (id) => (id === preloadHelper ? id : undefined),
      load: (id) =>
        id === preloadHelper
          ? "export const __vitePreload = (load) => load();"
          : undefined,
    },
  ],
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    ...(origin
      ? {
          proxy: {
            "/api": {
              target: origin,
              changeOrigin: true,
              secure: true,
              ...(ca ? { agent: new Agent({ ca: readFileSync(ca) }) } : {}),
              configure(proxy) {
                proxy.on("proxyReq", (outgoing, incoming) => {
                  // The same-origin local browser request becomes a request to Serve.
                  if (
                    incoming.headers.origin ===
                      `http://${incoming.headers.host}` &&
                    /^(127\.0\.0\.1|localhost):[0-9]+$/.test(
                      incoming.headers.host ?? "",
                    )
                  )
                    outgoing.setHeader("Origin", origin);
                });
              },
            },
          },
        }
      : {}),
  },
  preview: { host: "127.0.0.1" },
  // Native dynamic imports fetch optional dialogs only when requested. Small
  // shared styles load with the viewer, in one stylesheet. The manifest
  // supports payload accounting.
  build: {
    target: "es2022",
    modulePreload: false,
    cssCodeSplit: false,
    manifest: true,
    rolldownOptions: {
      output: {
        codeSplitting: {
          // Field, Checkbox and Segmented load as one chunk, which the add
          // dialog, the settings and the recordings views share; as two
          // chunks they cost the management payload about 150 bytes more.
          // Their dependencies stay where they are: Preact is in the viewer's
          // chunk, which does not import them.
          groups: [
            { name: "viewer", test: /src[\\/]main\.tsx$/, includeDependenciesRecursively: true },
            {
              name: "form-controls",
              test: /src[\\/](ui[\\/](field|choice|stepper|check-list)\.tsx|components[\\/]connection-check\.tsx|services[\\/]management-copy\.ts)$/,
              includeDependenciesRecursively: false,
            },
          ],
        },
      },
    },
  },
});
