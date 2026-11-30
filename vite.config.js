import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { buildDirectory } from './scripts/build-paths.js';

const runtimeLicenses = [
  'earcut/LICENSE', 'svgpath/LICENSE', 'dxf-parser/LICENSE', 'loglevel/LICENSE-MIT', 'morphdom/LICENSE', 'opentype.js/LICENSE',
  'lucide-static/LICENSE', '@fontsource-variable/manrope/LICENSE', '@fontsource-variable/space-grotesk/LICENSE',
];

export default defineConfig({
  base: './',
  build: { outDir: buildDirectory, emptyOutDir: true, legalComments: 'inline' },
  plugins: [
    viteSingleFile(),
    {
      name: 'openroute-licenses',
      apply: 'build',
      transformIndexHtml: {
        order: 'pre',
        handler(html) {
          const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
          const sections = [read('./LICENSE'), read('./docs/CLIPPER-NOTICE.md'),
            ...runtimeLicenses.map(path => `${path}\n${read(`./node_modules/${path}`)}`)];
          return html.replace('</html>', `<!-- OpenRoute and bundled licenses\n${sections.join('\n\n').replaceAll('--', '—')}\n-->\n</html>`);
        },
      },
    },
  ],
});
