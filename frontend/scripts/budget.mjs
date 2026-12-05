import { readFile, readdir } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
const dist = new URL('../dist/', import.meta.url);
const manifest = JSON.parse(await readFile(new URL('.vite/manifest.json', dist), 'utf8'));
const closure = (keys, result = new Set()) => {
  for (const key of keys) {
    const chunk = manifest[key];
    if (!chunk) throw Error(`Missing build manifest entry: ${key}`);
    if (result.has(chunk.file)) continue;
    result.add(chunk.file);
    closure(chunk.imports ?? [], result);
  }
  return result;
};
const html = await readFile(new URL('index.html', dist), 'utf8');
const entryFiles = new Set([...html.matchAll(/<script\b[^>]*\bsrc="\/?([^"]+)"/g)].map(match => match[1]));
const entries = Object.keys(manifest).filter(key => entryFiles.has(manifest[key].file));
if (!entries.length || entries.length !== entryFiles.size) throw Error('Missing executable entry in the asset manifest');
const initial = closure(entries);
/** What loading these modules adds to the first load. */
const beyond = keys => {
  const files = closure(keys);
  for (const file of initial) files.delete(file);
  return files;
};
const management = beyond(['src/hooks/use-management.tsx']);
// Each route that loads on its first visit, with the sections a camera page
// loads to show its settings.
const routes = {
  lazy_add_js: beyond(['src/screens/add-camera/add-camera.tsx']),
  lazy_cameras_js: beyond(['src/screens/cameras/cameras.tsx']),
  lazy_camera_page_js: beyond(['src/screens/camera/camera-page.tsx', 'src/components/camera-sections.tsx']),
  lazy_camera_patrol_js: beyond(['src/screens/camera/patrol.tsx']),
  lazy_live_patrol_js: beyond(['src/screens/live/patrol-strip.tsx']),
};
const assets = (await readdir(new URL('assets/', dist))).map(name => `assets/${name}`);
async function measure(files) {
  let bytes = 0;
  for (const file of files) bytes += gzipSync(await readFile(new URL(file, dist))).length;
  return bytes;
}
const sizes = {
  initial_js: await measure([...initial].filter(file => file.endsWith('.js'))),
  lazy_management_js: await measure(management),
  ...Object.fromEntries(await Promise.all(Object.entries(routes).map(async ([key, files]) => [key, await measure(files)]))),
  all_js: await measure(assets.filter(file => file.endsWith('.js'))),
  all_css: await measure(assets.filter(file => file.endsWith('.css'))),
  all_svg: await measure(assets.filter(file => file.endsWith('.svg'))),
};
// The app shell and its routes raised the first load's limit from 23,200.
const limits = { initial_js: 24600, lazy_management_js: 17400, lazy_add_js: 17400, lazy_cameras_js: 17400, lazy_camera_page_js: 17400, lazy_camera_patrol_js: 17400, lazy_live_patrol_js: 17400, all_css: 7700 };
console.log(JSON.stringify({ gzip_bytes: sizes, limits }, null, 2));
// The limit counts on vite.config.ts's plain-dynamic-imports plugin, which
// replaces Vite's preload helper and saves the first load about 620 bytes. A
// Vite or Rolldown upgrade that renames \0vite/preload-helper.js would bring
// the helper back unnoticed, so its preloadError event fails the build.
const helper = [];
for (const file of assets.filter(file => file.endsWith('.js')))
  if ((await readFile(new URL(file, dist), 'utf8')).includes('vite:preloadError')) helper.push(file);
if (helper.length)
  throw Error(`Vite's preload helper is back in ${helper.join(', ')}: the plain-dynamic-imports plugin in vite.config.ts no longer replaces it`);
if (Object.entries(limits).some(([key, limit]) => sizes[key] > limit)) throw Error('Viewer payload budget exceeded');
