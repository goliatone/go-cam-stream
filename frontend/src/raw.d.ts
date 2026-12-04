/** Vite imports a file's text with the `?raw` suffix. */
declare module "*?raw" {
  const text: string;
  export default text;
}

declare module "*.svg?no-inline" { const url: string; export default url; }

/** Vite's import of every file matching a pattern, here as text, keyed by path. */
interface ImportMeta {
  glob<T>(
    pattern: string,
    options: { query: "?raw"; import: "default"; eager: true },
  ): Record<string, T>;
}
