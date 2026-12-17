// Builds dist/blind-draw-test.html: one self-contained page with the real engine, bots and UI.
// Run: node test/build-test.js
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');

let html = read('public/index.html');
const b64 = f => fs.readFileSync(path.join(root, 'public/fonts', f)).toString('base64');
const css = read('public/app.css')
  .replace(/url\(fonts\/gabarito\.woff2\)/g, `url(data:font/woff2;base64,${b64('gabarito.woff2')})`)
  .replace(/url\(fonts\/lilita\.woff2\)/g, `url(data:font/woff2;base64,${b64('lilita.woff2')})`);
const inline = js => `<script>\n${js.replace(/<\/script/gi, '<\\/script')}\n</script>`;

html = html
  .replace(/\s*<link rel="preload"[^>]*>/g, '')
  .replace('<link rel="stylesheet" href="app.css">', `<style>\n${css}\n</style>`)
  .replace('<title>Blind Draw: draw it without looking</title>', '<title>Blind Draw (test build)</title>')
  .replace('<script src="/socket.io/socket.io.js"></script>', '')
  .replace('<script src="transport-socket.js"></script>',
    [inline(read('shared/words.js')), inline(read('shared/core.js')), inline(read('test/transport-local.js'))].join('\n'))
  .replace('<script src="app.js"></script>', inline(read('public/app.js')))
  .replace(/src="logo\.webp"/g, `src="data:image/webp;base64,${fs.readFileSync(path.join(root, 'public/logo.webp')).toString('base64')}"`);

fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
const out = path.join(root, 'dist/blind-draw-test.html');
fs.writeFileSync(out, html);
console.log('wrote', out, Math.round(html.length / 1024) + ' KB');
