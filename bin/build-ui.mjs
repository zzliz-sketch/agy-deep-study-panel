/**
 * 将 ui/app.html 与本地 vendor 资源打包成单个零外部脚本依赖的 dist/app.bundle.html
 * （满足 Antigravity MCP Apps 单文件 HTML 与默认严格 CSP 要求）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const vendorDir = path.join(rootDir, 'vendor');
const uiHtmlPath = path.join(rootDir, 'ui', 'app.html');
const outPath = path.join(rootDir, 'dist', 'app.bundle.html');

function safeInlineScript(jsCode) {
  return jsCode.replace(/<\/script/gi, '<\\/script');
}

function safeInlineStyle(cssCode) {
  return cssCode.replace(/<\/style/gi, '<\\/style');
}

/**
 * 将 ESM 格式的 ext-apps.mjs 末尾的 `export{a as b, ...}` 转为挂载到 window.__MCP_EXT_APPS__，
 * 以便无缝内联到单个 <script type="module"> 中（无外部 import，完全符合 CSP）。
 */
function transformExtAppsToInline(esmCode) {
  const exportRegex = /export\s*\{([\s\S]*?)\}\s*;?\s*$/;
  const match = esmCode.match(exportRegex);
  if (!match) {
    throw new Error('Could not find trailing export{...} block in vendor/ext-apps.mjs');
  }
  const specifiers = match[1]
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((item) => {
      const m = item.match(/^([A-Za-z0-9_$]+)\s+as\s+([A-Za-z0-9_$]+)$/);
      if (m) return `${m[2]}: ${m[1]}`;
      return `${item}: ${item}`;
    });

  const bodyWithoutExport = esmCode.slice(0, match.index);
  return `${bodyWithoutExport}\nwindow.__MCP_EXT_APPS__ = { ${specifiers.join(', ')} };\n`;
}

function build() {
  const template = fs.readFileSync(uiHtmlPath, 'utf8');
  const katexCss = fs.readFileSync(path.join(vendorDir, 'katex.min.css'), 'utf8');
  const markedJs = fs.readFileSync(path.join(vendorDir, 'marked.min.js'), 'utf8');
  const katexJs = fs.readFileSync(path.join(vendorDir, 'katex.min.js'), 'utf8');
  const hljsJs = fs.readFileSync(path.join(vendorDir, 'highlight.min.js'), 'utf8');
  const extAppsRaw = fs.readFileSync(path.join(vendorDir, 'ext-apps.mjs'), 'utf8');
  const extAppsInline = transformExtAppsToInline(extAppsRaw);

  const vendorScriptsBlock = [
    `<script>${safeInlineScript(markedJs)}</script>`,
    `<script>${safeInlineScript(katexJs)}</script>`,
    `<script>${safeInlineScript(hljsJs)}</script>`,
  ].join('\n  ');

  const katexStyleTag = `<style>${safeInlineStyle(katexCss)}</style>`;

  let bundled = template;
  bundled = bundled.replace('<!-- INLINE_KATEX_CSS -->', () => katexStyleTag);
  bundled = bundled.replace('<!-- INLINE_VENDOR_SCRIPTS -->', () => vendorScriptsBlock);
  bundled = bundled.replace('/* INLINE_EXT_APPS_SDK */', () => safeInlineScript(extAppsInline));

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, bundled, 'utf8');
  console.log(`Built ${outPath} (${(bundled.length / 1024).toFixed(1)} KB)`);
}

build();
