'use strict';
// node --expose-internals test/texts.js: every Persian text in the code, for lang.test.js. Uses the parser inside Node.
const acorn = require('internal/deps/acorn/acorn/dist/acorn');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const js = (d) => fs.readdirSync(path.join(root, d)).filter((f) => f.endsWith('.js')).map((f) => `${d}/${f}`);
const files = [...js('src/lib'), ...js('src/ui'), ...js('android/web'), 'src/main.js'].filter((f) => !['src/lib/lang.js', 'android/web/old.js'].includes(f));
const FA = /[\u0600-\u06FF]/;
const out = { keys: {}, bare: [] };
for (const file of files) {
  const ast = acorn.parse(fs.readFileSync(path.join(root, file), 'utf8'), { ecmaVersion: 'latest', sourceType: 'script', allowReturnOutsideFunction: true, locations: true });
  const visit = (n, parent, inFn) => {
    const within = inFn || /Function/.test(n.type);
    let key = null;
    if (n.type === 'Literal' && typeof n.value === 'string' && FA.test(n.value)) key = n.value;
    if (n.type === 'TemplateLiteral' && n.quasis.some((q) => FA.test(q.value.cooked))) key = n.quasis.map((q) => q.value.cooked).reduce((a, x, i) => `${a}{${i - 1}}${x}`);
    if (key !== null) {
      out.keys[key] ||= `${file}:${n.loc.start.line}`;
      const asked = (parent.type === 'CallExpression' && parent.callee.name === 'tr') || (parent.type === 'TaggedTemplateExpression' && parent.tag.name === 'tr');
      // Tables of the shared modules are made before the language is known; whoever shows them asks for the text then.
      if (!asked && (within || !file.startsWith('src/lib/'))) out.bare.push(`${file}:${n.loc.start.line} ${key}`);
    }
    for (const [k, v] of Object.entries(n)) if (k !== 'loc') for (const x of [v].flat()) if (typeof x?.type === 'string') visit(x, n, within);
  };
  visit(ast, null, false);
}
for (const f of ['src/ui/index.html', 'android/web/index.html']) {
  for (const m of fs.readFileSync(path.join(root, f), 'utf8').matchAll(/data-t>([^<]+)<|aria-label="([^"]+)"|<title>([^<]+)</g)) out.keys[m[1] || m[2] || m[3]] ||= f;
}
console.log(JSON.stringify(out));
