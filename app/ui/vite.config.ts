import fs from 'node:fs';
import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

/** Licences a library built into the window may have. Anything else stops the build: ask before adding it. */
const ALLOWED = /^(MIT|ISC|Apache-2\.0|BSD-2-Clause|BSD-3-Clause|0BSD)$/;
/** Built in through the stylesheet, which the bundler does not see as modules. */
const IN_THE_STYLES = ['tailwindcss', 'tw-animate-css', 'shadcn'];

/**
 * Every library that ends up inside the built window, with its licence text, written to dist/licenses. Worked out
 * from what was really bundled, so the list cannot fall behind the code.
 */
function licences(): Plugin {
  /** Where an installed library is: beside this file, or further up (the whole program shares one node_modules). */
  const locate = (name: string) => {
    for (let dir = import.meta.dirname; ; dir = path.dirname(dir)) {
      const at = path.join(dir, 'node_modules', name);
      if (fs.existsSync(path.join(at, 'package.json'))) return at;
      if (dir === path.dirname(dir)) throw new Error(`${name} is not installed.`);
    }
  };
  return {
    name: 'magi-licences',
    apply: 'build',
    generateBundle() {
      const found = new Map<string, string>();
      for (const id of this.getModuleIds()) {
        const at = id.lastIndexOf('/node_modules/');
        if (at < 0 || id.includes('\0')) continue;
        const parts = id.slice(at + 14).split('/');
        const name = parts[0].startsWith('@') ? `${parts[0]}/${parts[1]}` : parts[0];
        found.set(name, id.slice(0, at + 14) + name);
      }
      for (const name of IN_THE_STYLES) found.set(name, locate(name));
      const list: string[] = [];
      for (const [name, dir] of [...found].sort(([a], [b]) => a.localeCompare(b))) {
        const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as { version: string; license?: string };
        const file = fs.readdirSync(dir).find((f) => /^licen[cs]e/i.test(f));
        if (!pkg.license || !ALLOWED.test(pkg.license)) this.error(`${name} is under "${pkg.license}", which is not on the list of licences this window may include.`);
        if (!file) this.error(`${name} has no licence file to carry along.`);
        list.push(`${name} ${pkg.version} (${pkg.license})`);
        this.emitFile({ type: 'asset', fileName: `licenses/${name.replace('/', '__')}.txt`, source: `${name} ${pkg.version}\nLicence: ${pkg.license}\n\n${fs.readFileSync(path.join(dir, file!), 'utf8')}` });
      }
      this.emitFile({ type: 'asset', fileName: 'licenses/README.txt', source: `Built into this window, each under its own licence (texts beside this file):\n\n${list.join('\n')}\n` });
    },
  };
}

// The window is served by the app itself at office://app/, under a content policy that allows scripts and styles
// from the app only: no inline script, no inline style element, no data: addresses, no network. So the build is
// plain files with relative addresses, nothing inlined, and no helper script added to the page.
export default defineConfig({
  root: import.meta.dirname,
  base: './',
  plugins: [react(), tailwindcss(), licences()],
  resolve: { alias: { '@': path.resolve(import.meta.dirname, 'src') } },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'esnext',
    modulePreload: { polyfill: false },
    assetsInlineLimit: 0,
    cssCodeSplit: false,
    sourcemap: false,
    chunkSizeWarningLimit: 1500,
  },
});
