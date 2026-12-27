'use strict';
// Puts the page of the Android app together in android/app/src/main/assets/web: its own files, the fonts and logos
// of Raha for Windows, and one script out of web/*.js and the shared modules of src/lib. No tools from elsewhere needed.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const web = path.join(root, 'android', 'web');
const out = process.argv[2] || path.join(root, 'android', 'app', 'src', 'main', 'assets', 'web');

// What stands in for Node here (web/node.js), and what is not used on a phone at all.
const NODE = { crypto: 'crypto', net: 'net' };
const EMPTY = { http: '{}', path: '{ win32: {} }', './wg': '{}', './sysproxy': '{}' };

const modules = new Map();
function add(file) {
  const id = path.relative(root, file).replace(/\\/g, '/');
  if (modules.has(id)) return id;
  modules.set(id, '');
  const code = fs.readFileSync(file, 'utf8').replace(/require\('([^']+)'\)/g, (_, name) => {
    if (NODE[name]) return `NODE.${NODE[name]}`;
    if (EMPTY[name]) return `(${EMPTY[name]})`;
    if (!name.startsWith('.')) throw new Error(`${id} needs ${name}, which a phone does not have`);
    return `require('${add(path.join(path.dirname(file), `${name}.js`))}')`;
  });
  modules.set(id, code);
  return id;
}

const node = fs.readFileSync(path.join(web, 'node.js'), 'utf8');
const main = add(path.join(web, 'ui.js'));
const script = `// Made by android/scripts/web.js out of android/web and src/lib.
(() => {
const NODE = (() => { const module = {}; ${node}\nreturn module.exports; })();
const { Buffer } = NODE;
const code = {
${[...modules].map(([id, c]) => `'${id}': (module, exports, require) => {\n${c}\n},`).join('\n')}
};
const done = {};
const require = (id) => { if (!done[id]) { done[id] = { exports: {} }; code[id](done[id], done[id].exports, require); } return done[id].exports; };
require('${main}');
})();
`;

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'app.js'), script);
for (const f of ['index.html', 'style.css', 'old.js']) fs.copyFileSync(path.join(web, f), path.join(out, f));
for (const d of ['fonts', 'logos', 'vendor']) fs.cpSync(path.join(root, 'src', 'ui', d), path.join(out, d), { recursive: true });
fs.copyFileSync(path.join(root, 'src', 'ui', 'icon.png'), path.join(out, 'icon.png'));
console.log(`${out}: ${modules.size} modules, ${Math.round(script.length / 1024)} KB`);
