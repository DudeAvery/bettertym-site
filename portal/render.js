// Draws a site page from its template and content, right in the browser, for the
// portal's live preview. It understands the part of the Jinja template language the
// Better Tym templates use, with the same filters as build.py, and gives the same output.

const esc = (v) => String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escAttr = (v) => esc(v).replace(/"/g, "&quot;");
const SAFE_URL = /^(https?:|mailto:|tel:|#|\/)/i;

export const FILTERS = {
  t: esc,
  a: escAttr,
  md(v) {
    const text = String(v);
    const re = /\[([^\]]+)\]\(([^)\s]+)\)/g;
    let out = "", pos = 0, m;
    while ((m = re.exec(text))) {
      out += esc(text.slice(pos, m.index));
      out += SAFE_URL.test(m[2]) ? `<a href="${escAttr(m[2])}">${esc(m[1])}</a>` : esc(m[0]);
      pos = m.index + m[0].length;
    }
    return out + esc(text.slice(pos));
  },
  j: (v) => JSON.stringify(String(v)).slice(1, -1).replace(/<\//g, "<\\/"),
  digits: (v) => String(v).replace(/\D/g, ""),
  nodot: (v) => String(v).replace(/\.+$/, ""),
};

// ---------- template -> tokens ----------
function tokenize(src) {
  const tokens = [];
  const re = /\{\{([\s\S]*?)\}\}|\{%([\s\S]*?)%\}/g;
  let pos = 0, m, trimNext = false;
  while ((m = re.exec(src))) {
    let text = src.slice(pos, m.index);
    if (trimNext && text.startsWith("\n")) text = text.slice(1);
    if (text) tokens.push({ type: "text", value: text });
    trimNext = false;
    if (m[1] !== undefined) tokens.push({ type: "out", value: m[1].trim() });
    else {
      let tag = m[2], keepNewline = false;
      if (tag.endsWith("+")) { tag = tag.slice(0, -1); keepNewline = true; }
      tokens.push({ type: "tag", value: tag.trim() });
      trimNext = !keepNewline; // trim_blocks
    }
    pos = re.lastIndex;
  }
  let rest = src.slice(pos);
  if (trimNext && rest.startsWith("\n")) rest = rest.slice(1);
  if (rest) tokens.push({ type: "text", value: rest });
  return tokens;
}

// ---------- tokens -> tree ----------
function buildTree(tokens) {
  let i = 0;
  function block(stops) {
    const nodes = [];
    while (i < tokens.length) {
      const t = tokens[i];
      if (t.type === "tag") {
        const word = t.value.split(/\s+/)[0];
        if (stops.includes(word)) return nodes;
        i++;
        if (word === "for") {
          const m = /^for\s+(\w+)\s+in\s+([\s\S]+)$/.exec(t.value);
          if (!m) throw new Error(`Can't read: {% ${t.value} %}`);
          const body = block(["endfor"]);
          i++;
          nodes.push({ type: "for", name: m[1], list: m[2], body });
        } else if (word === "if") {
          const cond = t.value.slice(2).trim();
          const yes = block(["else", "endif"]);
          let no = [];
          if (tokens[i].value === "else") { i++; no = block(["endif"]); }
          i++;
          nodes.push({ type: "if", cond, yes, no });
        } else throw new Error(`Unknown tag: {% ${t.value} %}`);
      } else {
        nodes.push(t);
        i++;
      }
    }
    if (stops.length) throw new Error(`Missing {% ${stops[0]} %}`);
    return nodes;
  }
  return block([]);
}

// ---------- expressions ----------
// Handles: names, a.b, a[0], "strings", numbers, [lists], not, and, or,
// x if cond else y, and filters (x | t | nodot).
function evaluate(src, scope) {
  const toks = [];
  const re = /\s*(?:("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|(\d+(?:\.\d+)?)|([A-Za-z_]\w*)|(==|!=|[.\[\]|(),]))/y;
  let m;
  while (re.lastIndex < src.length) {
    const at = re.lastIndex;
    m = re.exec(src);
    if (!m) {
      if (/^\s*$/.test(src.slice(at))) break;
      throw new Error(`Can't read expression: ${src}`);
    }
    if (m[1]) toks.push({ k: "str", v: JSON.parse(m[1][0] === "'" ? `"${m[1].slice(1, -1).replace(/"/g, '\\"')}"` : m[1]) });
    else if (m[2]) toks.push({ k: "num", v: Number(m[2]) });
    else if (m[3]) toks.push({ k: "name", v: m[3] });
    else toks.push({ k: "op", v: m[4] });
  }
  let p = 0;
  const peek = () => toks[p];
  const isWord = (w) => peek() && peek().k === "name" && peek().v === w;
  const isOp = (o) => peek() && peek().k === "op" && peek().v === o;
  const take = (o) => { if (!isOp(o)) throw new Error(`Expected ${o} in: ${src}`); p++; };

  function ternary() {
    const value = orExpr();
    if (isWord("if")) {
      p++;
      const cond = orExpr();
      if (!isWord("else")) throw new Error(`Expected else in: ${src}`);
      p++;
      const other = ternary();
      return truthy(cond) ? value : other;
    }
    return value;
  }
  function orExpr() { let v = andExpr(); while (isWord("or")) { p++; const r = andExpr(); v = truthy(v) ? v : r; } return v; }
  function andExpr() { let v = notExpr(); while (isWord("and")) { p++; const r = notExpr(); v = truthy(v) ? r : v; } return v; }
  function notExpr() { if (isWord("not")) { p++; return !truthy(notExpr()); } return compare(); }
  function compare() {
    let v = filtered();
    if (isOp("==")) { p++; return v === filtered(); }
    if (isOp("!=")) { p++; return v !== filtered(); }
    return v;
  }
  function filtered() {
    let v = postfix();
    while (isOp("|")) {
      p++;
      const name = peek().v;
      p++;
      if (!FILTERS[name]) throw new Error(`Unknown filter: ${name}`);
      v = FILTERS[name](v);
    }
    return v;
  }
  function postfix() {
    let v = primary();
    for (;;) {
      if (isOp(".")) { p++; const k = peek().v; p++; v = lookup(v, k); }
      else if (isOp("[")) { p++; const k = ternary(); take("]"); v = lookup(v, k); }
      else return v;
    }
  }
  function primary() {
    const t = peek();
    if (!t) throw new Error(`Unexpected end of: ${src}`);
    if (t.k === "str" || t.k === "num") { p++; return t.v; }
    if (isOp("(")) { p++; const v = ternary(); take(")"); return v; }
    if (isOp("[")) {
      p++;
      const list = [];
      while (!isOp("]")) { list.push(ternary()); if (isOp(",")) p++; }
      take("]");
      return list;
    }
    if (t.k === "name") {
      p++;
      if (t.v === "true" || t.v === "True") return true;
      if (t.v === "false" || t.v === "False") return false;
      if (!(t.v in scope)) throw new Error(`"${t.v}" is missing from the content`);
      return scope[t.v];
    }
    throw new Error(`Can't read expression: ${src}`);
  }
  function lookup(obj, key) {
    if (obj == null || !(key in Object(obj))) throw new Error(`"${key}" is missing from the content (in ${src})`);
    return obj[key];
  }
  const v = ternary();
  if (p < toks.length) throw new Error(`Can't read expression: ${src}`);
  return v;
}

function truthy(v) {
  if (Array.isArray(v)) return v.length > 0;
  return !!v;
}
function show(v) {
  if (v === true) return "True";
  if (v === false) return "False";
  if (v == null) return "None";
  return String(v);
}

function run(nodes, scope, out) {
  for (const n of nodes) {
    if (n.type === "text") out.push(n.value);
    else if (n.type === "out") out.push(show(evaluate(n.value, scope)));
    else if (n.type === "if") run(truthy(evaluate(n.cond, scope)) ? n.yes : n.no, scope, out);
    else if (n.type === "for") {
      const list = evaluate(n.list, scope) ?? [];
      list.forEach((item, i) => {
        const loop = { index: i + 1, index0: i, first: i === 0, last: i === list.length - 1, length: list.length };
        run(n.body, { ...scope, [n.name]: item, loop }, out);
      });
    }
  }
}

const cache = new Map();
export function render(template, content, extra = {}) {
  let tree = cache.get(template);
  if (!tree) {
    tree = buildTree(tokenize(template));
    cache.set(template, tree);
  }
  const out = [];
  run(tree, { year: new Date().getFullYear(), ...content, ...extra }, out);
  return out.join("");
}
