// Bundles src/ and its libraries into one self-contained file: dist/page_merger.html
import { build } from 'esbuild';
import fs from 'node:fs';

const result = await build({
  entryPoints: ['src/ui.js'],
  bundle: true, minify: true, write: false, metafile: true,
  format: 'esm', platform: 'browser', target: 'es2022', charset: 'ascii', logLevel: 'warning',
});

// This project's licence and those of the libraries must travel with the file, so they are embedded in it.
const packages = new Set(Object.keys(result.metafile.inputs)
  .map((f) => f.match(/.*node_modules\/(?:@[^/]+\/)?[^/]+/)?.[0]).filter(Boolean));
const separator = `\n\n${'='.repeat(70)}\n\n`;
const licences = [`Page merger\n\n${fs.readFileSync('LICENSE', 'utf8').trim()}`, ...[...packages].sort().map((dir) => {
  const { name, version, license } = JSON.parse(fs.readFileSync(`${dir}/package.json`, 'utf8'));
  const files = fs.readdirSync(dir).filter((f) => /^(licen[cs]e|copying|notice)/i.test(f));
  if (!files.length) throw new Error(`No licence file found for ${name}`);
  const text = files.map((f) => fs.readFileSync(`${dir}/${f}`, 'utf8').trim()).join('\n\n');
  return `${name} ${version} (${license})\n\n${text}`;
})].join(separator);

const safe = (s) => s.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');
const html = fs.readFileSync('src/page.html', 'utf8')
  .replace('/*BUNDLE*/', () => safe(result.outputFiles[0].text))
  .replace('/*LICENCES*/', () => safe(licences));

fs.mkdirSync('dist', { recursive: true });
fs.writeFileSync('dist/page_merger.html', html);
console.log(`dist/page_merger.html (${(html.length / 1e6).toFixed(1)} MB)`);
