// Text → Blocks: turns an Arduino C++ sketch into a Blockly workspace
// (JSON, loaded with Blockly.serialization.workspaces.load).
//
// Everything that has a matching block becomes that block (pinMode,
// digitalWrite, delay, Serial, if/else, while, for, variables, maths,
// comparisons, int functions…). Anything else — library calls, arrays,
// switch, unusual types — becomes a grey "code" block holding the exact
// C++ text, so the sketch still compiles to the same program. Nothing is
// dropped except comments that sit inside a converted expression.
//
// Pure function, no Blockly dependency: also used from Node to build the
// tutorial docs (module.exports at the bottom).
(function (root) {
  "use strict";

  // ---------------- Tokenizer ----------------
  const OPS = [">>=", "<<=", "->", "++", "--", "<<", ">>", "<=", ">=", "==", "!=", "&&", "||", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "::"];
  const NUM_RE = /^(?:0[xX][\da-fA-F]+|0[bB][01]+|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)[uUlLfF]*/;

  function tokenize(src) {
    const toks = [];
    const comments = [];
    let i = 0;
    let line = 1;
    let lineStart = true;
    const n = src.length;
    while (i < n) {
      const c = src[i];
      if (c === "\n") { line++; i++; lineStart = true; continue; }
      if (c === " " || c === "\t" || c === "\r" || c === "\f" || c === "\v") { i++; continue; }
      if (c === "/" && src[i + 1] === "/") {
        let j = src.indexOf("\n", i);
        if (j < 0) j = n;
        comments.push({ s: i, e: j, line, text: src.slice(i + 2, j).trim() });
        i = j;
        continue;
      }
      if (c === "/" && src[i + 1] === "*") {
        let j = src.indexOf("*/", i + 2);
        j = j < 0 ? n : j + 2;
        const body = src.slice(i + 2, Math.max(i + 2, j - 2));
        comments.push({ s: i, e: j, line, text: body.split("\n").map((l) => l.replace(/^\s*\*?\s?/, "")).join("\n").trim() });
        line += (body.match(/\n/g) || []).length;
        i = j;
        continue;
      }
      if (c === "#" && lineStart) {
        let j = i;
        while (j < n && src[j] !== "\n") {
          if (src[j] === "\\" && src[j + 1] === "\n") { j += 2; line++; } else j++;
        }
        toks.push({ t: "pp", v: src.slice(i, j).replace(/\s*\/\/.*$/, "").trim(), s: i, e: j, line });
        i = j;
        continue;
      }
      lineStart = false;
      if (/[A-Za-z_]/.test(c)) {
        let j = i + 1;
        while (j < n && /\w/.test(src[j])) j++;
        toks.push({ t: "id", v: src.slice(i, j), s: i, e: j, line });
        i = j;
        continue;
      }
      if (/\d/.test(c) || (c === "." && /\d/.test(src[i + 1] || ""))) {
        const m = src.slice(i, i + 64).match(NUM_RE);
        const len = m ? m[0].length : 1;
        toks.push({ t: "num", v: src.slice(i, i + len), s: i, e: i + len, line });
        i += len;
        continue;
      }
      if (c === '"' || c === "'") {
        let j = i + 1;
        while (j < n && src[j] !== c && src[j] !== "\n") j += src[j] === "\\" ? 2 : 1;
        j = Math.min(j + 1, n);
        toks.push({ t: c === '"' ? "str" : "chr", v: src.slice(i, j), s: i, e: j, line });
        i = j;
        continue;
      }
      const op = OPS.find((o) => src.startsWith(o, i)) || c;
      toks.push({ t: "op", v: op, s: i, e: i + op.length, line });
      i += op.length;
    }
    return { toks, comments };
  }

  // ---------------- Parser ----------------
  class ParseError extends Error {
    constructor(msg, tok) {
      super(msg);
      this.line = tok ? tok.line : 0;
    }
  }

  const QUALIFIERS = new Set(["const", "static", "volatile", "unsigned", "signed", "long", "short", "register", "extern", "inline", "struct"]);
  const STMT_KEYWORDS = new Set(["if", "else", "while", "do", "for", "switch", "case", "default", "return", "break", "continue", "goto", "sizeof", "new", "delete", "true", "false"]);
  const CAST_TYPES = new Set(["int", "long", "short", "float", "double", "char", "byte", "bool", "boolean", "unsigned", "signed", "word", "uint8_t", "int8_t", "uint16_t", "int16_t", "uint32_t", "int32_t", "size_t", "const"]);
  const BIN_LEVELS = [["||"], ["&&"], ["|"], ["^"], ["&"], ["==", "!="], ["<", "<=", ">", ">="], ["<<", ">>"], ["+", "-"], ["*", "/", "%"]];
  const ASSIGN_OPS = new Set(["=", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "<<=", ">>="]);

  class Parser {
    constructor(toks) {
      this.toks = toks;
      this.i = 0;
    }
    peek(k = 0) { return this.toks[this.i + k]; }
    is(v, k = 0) { const t = this.peek(k); return !!t && t.v === v && t.t !== "str" && t.t !== "chr"; }
    next() {
      const t = this.toks[this.i++];
      if (!t) throw new ParseError("Unexpected end of code", this.toks[this.toks.length - 1]);
      return t;
    }
    expect(v) {
      const t = this.next();
      if (t.v !== v) throw new ParseError(`Expected "${v}" but found "${t.v}"`, t);
      return t;
    }
    accept(v) { if (this.is(v)) { this.i++; return true; } return false; }
    last() { return this.toks[this.i - 1]; }

    // Skips a balanced (...) / [...] / {...} group starting at the current token.
    skipGroup() {
      const open = this.next();
      const close = { "(": ")", "[": "]", "{": "}" }[open.v];
      let depth = 1;
      while (depth > 0) {
        const t = this.next();
        if (t.t !== "op") continue;
        if (t.v === open.v) depth++;
        else if (t.v === close) depth--;
      }
      return this.last();
    }

    // ----- expressions -----
    parseExpr() { return this.parseAssign(); }
    parseAssign() {
      const left = this.parseTernary();
      const t = this.peek();
      if (t && t.t === "op" && ASSIGN_OPS.has(t.v)) {
        this.i++;
        const value = this.parseAssign();
        return { k: "assign", op: t.v, target: left, value, s: left.s, e: value.e };
      }
      return left;
    }
    parseTernary() {
      const cond = this.parseBinary(0);
      if (this.is("?")) {
        this.i++;
        const a = this.parseAssign();
        this.expect(":");
        const b = this.parseAssign();
        return { k: "ternary", cond, a, b, s: cond.s, e: b.e };
      }
      return cond;
    }
    parseBinary(level) {
      if (level >= BIN_LEVELS.length) return this.parseUnary();
      let left = this.parseBinary(level + 1);
      for (;;) {
        const t = this.peek();
        if (!t || t.t !== "op" || !BIN_LEVELS[level].includes(t.v)) return left;
        this.i++;
        const right = this.parseBinary(level + 1);
        left = { k: "binary", op: t.v, l: left, r: right, s: left.s, e: right.e };
      }
    }
    parseUnary() {
      const t = this.peek();
      if (!t) throw new ParseError("Unexpected end of code", this.toks[this.toks.length - 1]);
      if (t.t === "op" && ["!", "-", "+", "~", "++", "--", "*", "&"].includes(t.v)) {
        this.i++;
        const arg = this.parseUnary();
        return { k: "unary", op: t.v, arg, s: t.s, e: arg.e };
      }
      if (t.t === "id" && t.v === "sizeof") {
        this.i++;
        const g = this.is("(") ? this.skipGroup() : this.next();
        return { k: "opaque", s: t.s, e: g.e };
      }
      // C-style cast: (int) x, (unsigned long) y
      if (t.v === "(" && t.t === "op") {
        let j = 1;
        while (this.peek(j) && this.peek(j).t === "id" && CAST_TYPES.has(this.peek(j).v)) j++;
        if (j > 1 && this.is(")", j)) {
          this.i += j + 1;
          const arg = this.parseUnary();
          return { k: "cast", arg, s: t.s, e: arg.e };
        }
      }
      return this.parsePostfix();
    }
    parsePostfix() {
      let e = this.parsePrimary();
      for (;;) {
        const t = this.peek();
        if (!t || t.t !== "op") return e;
        if (t.v === "(") {
          this.i++;
          const args = [];
          if (!this.is(")")) {
            do { args.push(this.parseAssign()); } while (this.accept(","));
          }
          const close = this.expect(")");
          e = { k: "call", callee: e, args, s: e.s, e: close.e };
        } else if (t.v === "[") {
          this.i++;
          const idx = this.parseExpr();
          const close = this.expect("]");
          e = { k: "index", obj: e, idx, s: e.s, e: close.e };
        } else if (t.v === "." || t.v === "->") {
          this.i++;
          const prop = this.next();
          if (prop.t !== "id") throw new ParseError("Expected a name after " + t.v, prop);
          e = { k: "member", obj: e, prop: prop.v, s: e.s, e: prop.e };
        } else if (t.v === "++" || t.v === "--") {
          this.i++;
          e = { k: "postfix", op: t.v, arg: e, s: e.s, e: t.e };
        } else return e;
      }
    }
    parsePrimary() {
      const t = this.next();
      if (t.t === "num") return { k: "num", v: t.v, s: t.s, e: t.e };
      if (t.t === "str") {
        let e = t.e;
        let value = decodeString(t.v);
        let joined = false;
        while (this.peek() && this.peek().t === "str") {
          const nt = this.next();
          value += decodeString(nt.v);
          e = nt.e;
          joined = true;
        }
        return { k: "str", v: value, joined, s: t.s, e };
      }
      if (t.t === "chr") return { k: "chr", v: t.v, s: t.s, e: t.e };
      if (t.t === "id") {
        let name = t.v;
        let e = t.e;
        while (this.is("::") && this.peek(1) && this.peek(1).t === "id") {
          this.i++;
          const nt = this.next();
          name += "::" + nt.v;
          e = nt.e;
        }
        return { k: "id", v: name, s: t.s, e };
      }
      if (t.v === "(") {
        const inner = this.parseExpr();
        const close = this.expect(")");
        return { k: "paren", inner, s: t.s, e: close.e };
      }
      if (t.v === "{") {
        this.i--;
        const close = this.skipGroup();
        return { k: "opaque", s: t.s, e: close.e };
      }
      throw new ParseError(`Unexpected "${t.v}"`, t);
    }

    // ----- declarations -----
    looksLikeDecl() {
      let j = 0;
      let quals = 0;
      while (this.peek(j) && this.peek(j).t === "id" && QUALIFIERS.has(this.peek(j).v)) { j++; quals++; }
      const t = this.peek(j);
      if (!t || t.t !== "id" || STMT_KEYWORDS.has(t.v)) return false;
      const after = this.peek(j + 1);
      if (!after) return false;
      // "unsigned x = 1;" / "long t;" — the qualifiers are the type
      if (quals > 0 && after.t === "op" && ["=", ";", "[", ","].includes(after.v)) return true;
      // Foo<Bar> x
      if (after.v === "<") {
        let k = j + 2;
        while (this.peek(k) && this.peek(k).v !== ">" && this.peek(k).v !== ";") k++;
        return !!this.peek(k) && this.peek(k).v === ">" && !!this.peek(k + 1) && this.peek(k + 1).t === "id";
      }
      let k = j + 1;
      while (this.peek(k) && (this.peek(k).v === "*" || this.peek(k).v === "&")) k++;
      const name = this.peek(k);
      if (!name || name.t !== "id" || STMT_KEYWORDS.has(name.v)) return false;
      const end = this.peek(k + 1);
      return !!end && end.t === "op" && ["=", ";", "[", ",", "(", ")"].includes(end.v);
    }
    parseDecl() {
      const start = this.peek();
      const typeToks = [];
      for (;;) {
        const t = this.peek();
        const nt = this.peek(1);
        if (!t) throw new ParseError("Unexpected end of code", start);
        if (t.t === "id" && !QUALIFIERS.has(t.v) && typeToks.some((x) => x.t === "id" && !QUALIFIERS.has(x.v)) && nt && ["=", ";", "[", ",", "("].includes(nt.v)) break;
        if (t.t === "id" && typeToks.length > 0 && typeToks.every((x) => QUALIFIERS.has(x.v)) && nt && ["=", ";", "[", ","].includes(nt.v) && !QUALIFIERS.has(t.v)) {
          // "unsigned x" — but "unsigned long x" keeps going (long is a qualifier)
          break;
        }
        if (t.v === "<") {
          while (!this.is(">")) typeToks.push(this.next());
        }
        typeToks.push(this.next());
      }
      const decls = [];
      do {
        while (this.is("*") || this.is("&")) typeToks.push(this.next());
        const nameTok = this.next();
        if (nameTok.t !== "id") throw new ParseError("Expected a variable name", nameTok);
        const d = { name: nameTok.v, s: nameTok.s, e: nameTok.e, isArray: false, isCtor: false, isList: false, init: null };
        while (this.is("[")) { d.isArray = true; d.e = this.skipGroup().e; }
        if (this.is("(")) {
          d.isCtor = true;
          const save = this.i;
          try {
            this.i++;
            d.args = [];
            if (!this.is(")")) { do { d.args.push(this.parseAssign()); } while (this.accept(",")); }
            d.e = this.expect(")").e;
          } catch (err) {
            if (!(err instanceof ParseError)) throw err;
            this.i = save;
            d.args = null;
            d.e = this.skipGroup().e;
          }
        }
        if (this.accept("=")) {
          if (this.is("{")) { d.isList = true; d.listS = this.peek().s; d.e = this.skipGroup().e; d.listE = d.e; }
          else { d.init = this.parseAssign(); d.e = d.init.e; }
        }
        decls.push(d);
      } while (this.accept(","));
      const semi = this.expect(";");
      const type = typeToks.map((t) => t.v).join(" ").replace(/\s*([*&<>])\s*/g, "$1");
      return { k: "decl", type, typeToks, decls, s: start.s, e: semi.e };
    }

    // ----- statements -----
    parseStatement() {
      const start = this.i;
      try {
        return this.parseStatementStrict();
      } catch (err) {
        if (!(err instanceof ParseError)) throw err;
        this.i = start;
        return this.parseRawStatement();
      }
    }
    // Swallows one statement we can't understand, so it can be kept as text.
    parseRawStatement() {
      const first = this.peek();
      if (!first) throw new ParseError("Unexpected end of code");
      let depth = 0;
      let last = first;
      for (;;) {
        const t = this.peek();
        if (!t) break;
        if (depth === 0 && t.v === "}" && t.t === "op") break;
        this.i++;
        last = t;
        if (t.t !== "op") continue;
        if (t.v === "(" || t.v === "[" || t.v === "{") depth++;
        else if (t.v === ")" || t.v === "]" || t.v === "}") {
          depth--;
          if (depth === 0 && t.v === "}") {
            if (this.is(";")) last = this.next();
            break;
          }
        } else if (t.v === ";" && depth === 0) break;
      }
      return { k: "raw", s: first.s, e: last.e };
    }
    parseBlockBody() {
      const open = this.expect("{");
      const body = [];
      while (!this.is("}")) {
        if (!this.peek()) throw new ParseError('Missing "}"', open);
        body.push(this.parseStatement());
      }
      const close = this.next();
      return { k: "block", body, s: open.s, e: close.e };
    }
    parseStatementStrict() {
      const t = this.peek();
      if (!t) throw new ParseError("Unexpected end of code");
      if (t.t === "pp") { this.i++; return { k: "raw", s: t.s, e: t.e }; }
      if (t.t === "op" && t.v === "{") return this.parseBlockBody();
      if (t.t === "op" && t.v === ";") { this.i++; return { k: "empty", s: t.s, e: t.e }; }
      if (t.t === "id") {
        switch (t.v) {
          case "if": {
            this.i++;
            this.expect("(");
            const cond = this.parseExpr();
            this.expect(")");
            const then = this.parseStatement();
            let other = null;
            if (this.is("else")) { this.i++; other = this.parseStatement(); }
            return { k: "if", cond, then, other, s: t.s, e: (other || then).e };
          }
          case "while": {
            this.i++;
            this.expect("(");
            const cond = this.parseExpr();
            this.expect(")");
            const body = this.parseStatement();
            return { k: "while", cond, body, s: t.s, e: body.e };
          }
          case "do": {
            this.i++;
            const body = this.parseStatement();
            this.expect("while");
            this.expect("(");
            const cond = this.parseExpr();
            this.expect(")");
            const semi = this.expect(";");
            return { k: "dowhile", cond, body, s: t.s, e: semi.e };
          }
          case "for": {
            this.i++;
            const open = this.expect("(");
            let init = null;
            if (this.is(";")) this.i++;
            else if (this.looksLikeDecl()) init = this.parseDecl();
            else { const ex = this.parseExpr(); const semi = this.expect(";"); init = { k: "expr", expr: ex, s: ex.s, e: semi.e }; }
            const cond = this.is(";") ? null : this.parseExpr();
            this.expect(";");
            const update = this.is(")") ? null : this.parseExpr();
            const close = this.expect(")");
            const body = this.parseStatement();
            return { k: "for", init, cond, update, body, headS: open.s, headE: close.e, s: t.s, e: body.e };
          }
          case "switch": {
            this.i++;
            this.expect("(");
            const expr = this.parseExpr();
            const close = this.expect(")");
            const body = this.parseBlockBody();
            return { k: "switch", expr, body, headE: close.e, s: t.s, e: body.e };
          }
          case "case":
          case "default": {
            this.i++;
            let depth = 0;
            while (!(depth === 0 && this.is(":"))) {
              const x = this.next();
              if (x.v === "(") depth++;
              else if (x.v === ")") depth--;
            }
            const colon = this.next();
            return { k: "label", s: t.s, e: colon.e };
          }
          case "return": {
            this.i++;
            const expr = this.is(";") ? null : this.parseExpr();
            const semi = this.expect(";");
            return { k: "return", expr, s: t.s, e: semi.e };
          }
          case "break":
          case "continue": {
            this.i++;
            const semi = this.expect(";");
            return { k: t.v, s: t.s, e: semi.e };
          }
          default:
            break;
        }
        if (this.looksLikeDecl()) return this.parseDecl();
      }
      const expr = this.parseExpr();
      const semi = this.expect(";");
      return { k: "expr", expr, s: expr.s, e: semi.e };
    }
  }

  function decodeString(lit) {
    const body = lit.slice(1, -1);
    return body.replace(/\\(x[0-9a-fA-F]{1,2}|[0-7]{1,3}|.)/g, (m, c) => {
      if (c[0] === "x") return String.fromCharCode(parseInt(c.slice(1), 16));
      if (/^[0-7]/.test(c)) return String.fromCharCode(parseInt(c, 8));
      return { n: "\n", t: "\t", r: "\r", "0": "\0", "\\": "\\", '"': '"', "'": "'", a: "\x07", b: "\b", f: "\f", v: "\v" }[c] ?? c;
    });
  }

  // ---------------- Top level ----------------
  // Splits the sketch into preprocessor lines, global declarations and
  // function definitions.
  function parseTopLevel(toks) {
    const p = new Parser(toks);
    const items = [];
    while (p.peek()) {
      const t = p.peek();
      if (t.t === "pp") { p.i++; items.push({ k: "pp", s: t.s, e: t.e, text: t.v }); continue; }
      if (t.v === ";" && t.t === "op") { p.i++; continue; }
      const startIdx = p.i;
      // Scan the header up to ";" / "{" at depth 0.
      let j = p.i;
      let depth = 0;
      let hasAssign = false;
      let stop = null;
      for (; j < toks.length; j++) {
        const x = toks[j];
        if (x.t !== "op") continue;
        if (x.v === "(" || x.v === "[") depth++;
        else if (x.v === ")" || x.v === "]") depth--;
        else if (depth === 0 && x.v === "=") hasAssign = true;
        else if (depth === 0 && (x.v === ";" || x.v === "{")) { stop = x.v; break; }
      }
      const first = toks[startIdx];
      const isTypeKeyword = ["struct", "class", "enum", "union", "namespace", "typedef", "template"].includes(first.v);
      if (stop === "{" && !hasAssign && !isTypeKeyword) {
        const fn = tryParseFunction(p, startIdx, j);
        if (fn) { items.push(fn); continue; }
      }
      // Anything else: keep the text as-is (and learn variable names from it).
      p.i = startIdx;
      let decl = null;
      if (p.looksLikeDecl()) {
        try { decl = p.parseDecl(); } catch (_) { decl = null; p.i = startIdx; }
      }
      if (!decl) {
        const raw = p.parseRawStatement();
        items.push({ k: "global", s: raw.s, e: raw.e, decl: null });
      } else {
        items.push({ k: "global", s: decl.s, e: decl.e, decl });
      }
    }
    return items;
  }

  function tryParseFunction(p, startIdx, braceIdx) {
    const toks = p.toks;
    // Header: <ret type tokens> name ( params ) [const]
    let close = braceIdx - 1;
    if (toks[close].v !== ")") return null;
    let depth = 0;
    let open = close;
    for (; open >= startIdx; open--) {
      if (toks[open].v === ")") depth++;
      else if (toks[open].v === "(") { depth--; if (depth === 0) break; }
    }
    const nameTok = toks[open - 1];
    if (!nameTok || nameTok.t !== "id" || open - 1 <= startIdx - 1) return null;
    const retToks = toks.slice(startIdx, open - 1);
    if (!retToks.length || retToks.some((t) => t.v === "::")) return null;
    const paramToks = toks.slice(open + 1, close);
    const params = [];
    let cur = [];
    let d = 0;
    for (const t of paramToks) {
      if (t.v === "(" || t.v === "[" || t.v === "<") d++;
      else if (t.v === ")" || t.v === "]" || t.v === ">") d--;
      if (t.v === "," && d === 0) { params.push(cur); cur = []; } else cur.push(t);
    }
    if (cur.length) params.push(cur);
    const paramList = params
      .filter((ts) => !(ts.length === 1 && ts[0].v === "void"))
      .map((ts) => {
        const named = ts.filter((t) => t.v !== "=");
        const eq = ts.findIndex((t) => t.v === "=");
        const decl = eq >= 0 ? ts.slice(0, eq) : named;
        const name = decl[decl.length - 1];
        return { name: name ? name.v : "", type: decl.slice(0, -1).map((t) => t.v).join(" ").replace(/\s*([*&])\s*/g, "$1"), hasDefault: eq >= 0, isArray: ts.some((t) => t.v === "[") };
      });
    p.i = braceIdx;
    let body;
    let bodyOk = true;
    try {
      body = p.parseBlockBody();
    } catch (err) {
      if (!(err instanceof ParseError)) throw err;
      // Unbalanced body — keep the whole function as text.
      p.i = braceIdx;
      try { p.skipGroup(); } catch (_) { throw err; }
      bodyOk = false;
      body = { k: "block", body: [], s: toks[braceIdx].s, e: p.last().e };
    }
    return {
      k: "function",
      name: nameTok.v,
      ret: retToks.map((t) => t.v).join(" "),
      params: paramList,
      body,
      bodyOk,
      s: toks[startIdx].s,
      headE: toks[close].e,
      e: body.e,
    };
  }

  // ---------------- AST → Blockly JSON ----------------
  const PIN_OPTIONS = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12", "13", "A0", "A1", "A2", "A3", "A4", "A5"];
  const PWM_PINS = ["3", "5", "6", "9", "10", "11"];
  const ANALOG_PINS = ["A0", "A1", "A2", "A3", "A4", "A5"];
  const BAUDS = ["9600", "19200", "38400", "57600", "115200"];
  const SCALAR_TYPES = new Set([
    "int", "long", "short", "unsigned", "signed", "float", "double", "bool", "boolean", "byte", "char", "word", "String",
    "size_t", "uint8_t", "int8_t", "uint16_t", "int16_t", "uint32_t", "int32_t", "unsigned int", "unsigned long", "long int",
    "unsigned char", "unsigned short", "long long", "unsigned long long", "signed char",
  ]);
  const COMPARE = { "==": "EQ", "!=": "NEQ", "<": "LT", "<=": "LTE", ">": "GT", ">=": "GTE" };
  const ARITH = { "+": "ADD", "-": "MINUS", "*": "MULTIPLY", "/": "DIVIDE" };

  function stripQualifiers(type) {
    return type.replace(/\b(const|static|volatile|register|extern|inline)\b/g, "").replace(/\s+/g, " ").trim();
  }
  function isScalarType(type) {
    return SCALAR_TYPES.has(stripQualifiers(type));
  }

  // opts.pinParts: { "13": [{ tag: "wokwi-led", pin: "A" }], … } — which
  // parts are wired to each Arduino pin, so pin reads/writes become that
  // part's extension block (see "Extension blocks" below).
  function convert(src, opts) {
    src = String(src || "").replace(/\r\n?/g, "\n");
    const { toks, comments } = tokenize(src);
    // Same text with comments blanked out (newlines kept): what raw code
    // blocks are cut from, so a "// note" can never swallow the code after
    // it once a statement is joined onto one line.
    let codeOnly = src;
    for (const c of comments) {
      codeOnly = codeOnly.slice(0, c.s) + codeOnly.slice(c.s, c.e).replace(/[^\n]/g, " ") + codeOnly.slice(c.e);
    }
    const items = parseTopLevel(toks);

    const vars = new Map(); // name → { id, type }
    const constValues = new Map(); // name → literal text (const ints / #defines)
    const functions = new Map(); // name → { kind: "void"|"int", params: [names] }
    const stats = { blocks: 0, code: 0 };
    const usedTypes = new Set();
    const usedComments = new Set();

    const addVar = (name, type) => {
      if (!vars.has(name)) vars.set(name, { id: "var_" + name, type: type || "int" });
      return vars.get(name);
    };
    // Raw code text; library objects adopted by an extension block are
    // renamed to the block's object name (outside string literals).
    const text = (s, e) => {
      let t = codeOnly.slice(s, e).replace(/\s*\n\s*/g, " ").trim();
      if (renames.size) {
        t = t.split(/("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/).map((part, i) => (i % 2 ? part : part.replace(/\b[A-Za-z_]\w*\b/g, (w) => renames.get(w) || w))).join("");
      }
      return t;
    };
    const count = (b) => { stats.blocks++; usedTypes.add(b.type); if (/^arduino_code/.test(b.type)) stats.code++; return b; };

    // ---- pass 1: names ----
    for (const it of items) {
      if (it.k === "pp") {
        const m = it.text.match(/^#\s*define\s+([A-Za-z_]\w*)\s+(\S+)\s*$/);
        if (m && /^(-?\d+|A[0-5])$/.test(m[2])) constValues.set(m[1], m[2]);
      } else if (it.k === "global" && it.decl) {
        const constant = /\bconst\b/.test(it.decl.type);
        for (const d of it.decl.decls) {
          if (constant && d.init && d.init.k === "num" && /^\d+$/.test(d.init.v)) constValues.set(d.name, d.init.v);
          if (constant && d.init && d.init.k === "id" && /^A[0-5]$/.test(d.init.v)) constValues.set(d.name, d.init.v);
          if (!d.isArray && !d.isCtor && !d.isList && isScalarType(it.decl.type) && !/[*&]/.test(it.decl.type)) addVar(d.name, stripQualifiers(it.decl.type));
        }
      } else if (it.k === "function" && it.bodyOk && it.name !== "setup" && it.name !== "loop") {
        const intParams = it.params.every((p) => stripQualifiers(p.type) === "int" && !p.hasDefault && !p.isArray && p.name);
        if (intParams && (it.ret === "void" || it.ret === "int")) {
          functions.set(it.name, { kind: it.ret, params: it.params.map((p) => p.name) });
        }
      }
    }

    // ---- helpers ----
    const resolvePin = (expr, allowed) => {
      if (!expr) return null;
      let v = null;
      if (expr.k === "num" && /^\d+$/.test(expr.v)) v = expr.v;
      else if (expr.k === "id") {
        if (expr.v === "LED_BUILTIN") v = "13";
        else if (/^A[0-5]$/.test(expr.v)) v = expr.v;
        else if (constValues.has(expr.v)) v = constValues.get(expr.v);
      } else if (expr.k === "paren") return resolvePin(expr.inner, allowed);
      if (v === null) return null;
      if (allowed === ANALOG_PINS && /^[0-5]$/.test(v)) v = "A" + v;
      if (/^\d+$/.test(v) && Number(v) >= 14 && Number(v) <= 19) v = "A" + (Number(v) - 14);
      return allowed.includes(v) ? v : null;
    };
    const rawExpr = (e) => count({ type: "arduino_code_expr", fields: { CODE: text(e.s, e.e) } });
    const rawStmt = (s, e) => count({ type: "arduino_code", fields: { CODE: text(s, e) } });
    const number = (n) => count({ type: "math_number", fields: { NUM: n } });
    const varGet = (name) => count({ type: "variables_get", fields: { VAR: { id: vars.get(name).id } } });
    const isVar = (e) => e && e.k === "id" && vars.has(e.v);

    // ================= Extension blocks =================
    // Text that matches what an "Add Extension" block produces becomes that
    // block. Pin-based parts are recognised from the circuit (opts.pinParts:
    // Arduino pin → [{ tag, pin }] of the parts wired to it), library parts
    // from their object declarations (any object name — renamed to the
    // name the extension block uses).
    const pinParts = (opts && opts.pinParts) || {};
    const partOn = (pin, tagRe, ownRe) => (pinParts[pin] || []).find((p) => tagRe.test(p.tag) && (!ownRe || ownRe.test(p.pin)));
    const anyPart = (tagRe) => Object.values(pinParts).some((list) => list.some((p) => tagRe.test(p.tag)));
    const pinOfPart = (tagRe, ownRe) => {
      for (const [pin, list] of Object.entries(pinParts)) if (list.some((p) => tagRe.test(p.tag) && ownRe.test(p.pin))) return pin;
      return null;
    };
    const callOf = (e) => {
      if (!e || e.k !== "call") return null;
      if (e.callee.k === "id") return { fn: e.callee.v, args: e.args };
      if (e.callee.k === "member" && e.callee.obj.k === "id") return { obj: e.callee.obj.v, fn: e.callee.prop, args: e.args };
      return null;
    };
    const isLevel = (e) => {
      if (!e) return null;
      if (e.k === "id" && (e.v === "HIGH" || e.v === "LOW")) return e.v;
      if (e.k === "num" && (e.v === "1" || e.v === "0")) return e.v === "1" ? "HIGH" : "LOW";
      return null;
    };
    const norm = (e) => codeOnly.slice(e.s, e.e).replace(/\s+/g, "");
    const intOf = (e) => {
      if (!e) return null;
      if (e.k === "num" && /^\d+$/.test(e.v)) return Number(e.v);
      if (e.k === "unary" && e.op === "-" && e.arg.k === "num" && /^\d+$/.test(e.arg.v)) return -Number(e.arg.v);
      if (e.k === "id" && constValues.has(e.v) && /^-?\d+$/.test(constValues.get(e.v))) return Number(constValues.get(e.v));
      if (e.k === "paren") return intOf(e.inner);
      return null;
    };

    // digitalRead(pin) == LEVEL on a part → its "is pressed / detected" block.
    const READ_RULES = [
      [/^wokwi-pushbutton(-6mm)?$/, null, "LOW", "button_is_pressed"],
      [/^wokwi-pir-motion-sensor$/, null, "HIGH", "pir_motion_detected"],
      [/^wokwi-slide-switch$/, null, "HIGH", "slide_switch_is_on"],
      [/^wokwi-tilt-switch$/, null, "HIGH", "tilt_switch_is_tilted"],
      [/^wokwi-heart-beat-sensor$/, null, "HIGH", "heart_rate_pulse_detected"],
      [/^wokwi-dip-switch-8$/, /^\d[ab]$/, "HIGH", "dip_switch_is_on", (own) => ({ INDEX: own[0] })],
      [/^wokwi-flame-sensor$/, /DOUT/, "LOW", "flame_detected"],
      [/^wokwi-gas-sensor$/, /DOUT/, "LOW", "gas_detected"],
      [/sound-sensor$/, /DOUT/, "LOW", "sound_detected"],
      [/^wokwi-analog-joystick$/, /^SEL$/, "LOW", "joystick_button_is_pressed"],
      [/^wokwi-ky-040$/, /^CLK$/, "HIGH", "encoder_clk_read"],
      [/^wokwi-ky-040$/, /^DT$/, "HIGH", "encoder_dt_read"],
      [/^wokwi-ky-040$/, /^SW$/, "LOW", "encoder_button_is_pressed"],
      [/^wokwi-rotary-dialer$/, /^DIAL$/, "LOW", "dialer_is_dialing"],
      [/^wokwi-rotary-dialer$/, /^PULSE$/, "LOW", "dialer_pulse_active"],
      [/^custom-ir-obstacle$/, /^OUT$/, "LOW", "sensor_module_digital", () => ({ KIND: "IR" })],
      [/^custom-line-sensor$/, /^DO$/, "HIGH", "sensor_module_digital", () => ({ KIND: "LINE" })],
      [/^custom-touch-sensor$/, /^SIG$/, "HIGH", "sensor_module_digital", () => ({ KIND: "TOUCH" })],
      [/^custom-hall-sensor$/, /^OUT$/, "LOW", "sensor_module_digital", () => ({ KIND: "HALL" })],
    ];
    const ANALOG_RULES = [
      [/^wokwi-potentiometer$/, /^SIG$/, "potentiometer_read"],
      [/^wokwi-slide-potentiometer$/, /^SIG$/, "slide_potentiometer_read"],
      [/^wokwi-photoresistor-sensor$/, /^AO$/, "light_sensor_read"],
      [/^wokwi-ntc-temperature-sensor$/, /^OUT$/, "ntc_temperature_read"],
      [/^wokwi-flame-sensor$/, /^AOUT$/, "flame_analog_read"],
      [/^wokwi-gas-sensor$/, /^AOUT$/, "gas_analog_read"],
      [/sound-sensor$/, /^AOUT$/, "sound_analog_read"],
      [/^wokwi-analog-joystick$/, /^HORZ$/, "joystick_axis_read", { AXIS: "X" }],
      [/^wokwi-analog-joystick$/, /^VERT$/, "joystick_axis_read", { AXIS: "Y" }],
    ];
    const WRITE_RULES = [
      [/^wokwi-led$/, /^A$/, "led_on_off"],
      [/^wokwi-buzzer$/, null, "buzzer_on_off"],
      [/^custom-relay-module$/, /^SIG$/, "relay_set"],
      [/^wokwi-led-bar-graph$/, /^A\d+$/, "led_bar_segment"],
      [/^wokwi-7segment$/, /^(A|B|C|D|E|F|G|DP)$/, "seven_segment_set", (own) => ({ SEGMENT: own })],
    ];
    const readBlock = (pinExpr, level) => {
      const pin = resolvePin(pinExpr, PIN_OPTIONS);
      if (!pin) return null;
      for (const [tagRe, ownRe, lvl, type, extra] of READ_RULES) {
        const part = partOn(pin, tagRe, ownRe);
        if (part && lvl === level) return count({ type, fields: { ...(extra ? extra(part.pin) : {}), PIN: pin } });
      }
      return null;
    };

    // ---- library objects ----
    const objects = new Map(); // original name → { kind, gen, cfg }
    const renames = new Map();
    const droppedGlobals = new Set(); // global items replaced by blocks
    const setupPrepend = []; // set-up blocks the text has no single line for
    const STD_KEYMAP = "{{'1','2','3','A'},{'4','5','6','B'},{'7','8','9','C'},{'*','0','#','D'}}";
    const globalDecl = (name) => items.find((it) => it.k === "global" && it.decl && it.decl.decls.some((d) => d.name === name));
    const listInts = (d) => (d && d.isList ? codeOnly.slice(d.listS, d.listE).replace(/[{}\s]/g, "").split(",").filter(Boolean) : null);
    const usedOutside = (name, spans) => {
      const re = new RegExp("\\b" + name + "\\b", "g");
      let m;
      while ((m = re.exec(codeOnly))) if (!spans.some(([a, b]) => m.index >= a && m.index < b)) return true;
      return false;
    };
    const servoCount = items.filter((it) => it.k === "global" && it.decl && stripQualifiers(it.decl.type) === "Servo").reduce((n, it) => n + it.decl.decls.length, 0);
    for (const it of items) {
      if (it.k !== "global" || !it.decl || it.decl.decls.length !== 1) continue;
      const type = stripQualifiers(it.decl.type);
      const d = it.decl.decls[0];
      const args = d.args || [];
      const pins = (list) => list.map((a) => resolvePin(a, PIN_OPTIONS));
      let adopt = null;
      if (type === "Servo" && !d.isCtor && servoCount === 1) adopt = { kind: "servo", gen: "myservo" };
      else if (type === "LiquidCrystal" && args.length === 6 && pins(args).every(Boolean)) {
        const m = codeOnly.match(new RegExp("\\b" + d.name + "\\s*\\.\\s*begin\\s*\\(\\s*(\\d+)\\s*,\\s*(\\d+)\\s*\\)"));
        const size = m ? m[1] + "x" + m[2] : null;
        if (size === "16x2") adopt = { kind: "lcd", gen: "lcd", prefix: "lcd", pins: pins(args) };
        if (size === "20x4") adopt = { kind: "lcd", gen: "lcd20x4", prefix: "lcd2004", pins: pins(args) };
      } else if (type === "LiquidCrystal_I2C" && args.length === 3 && args[0].k === "num" && args[0].v.toLowerCase() === "0x27") {
        const size = intOf(args[1]) + "x" + intOf(args[2]);
        if (size === "16x2") adopt = { kind: "lcdi2c", gen: "lcdI2c", prefix: "lcd1602_i2c" };
        if (size === "20x4") adopt = { kind: "lcdi2c", gen: "lcd20x4I2c", prefix: "lcd2004_i2c" };
      } else if (type === "Adafruit_NeoPixel" && args.length === 3 && intOf(args[0]) > 0 && resolvePin(args[1], PIN_OPTIONS) && norm(args[2]) === "NEO_GRB+NEO_KHZ800") {
        adopt = { kind: "neopixel", gen: "strip", count: intOf(args[0]), pin: resolvePin(args[1], PIN_OPTIONS) };
      } else if (type === "Stepper" && args.length === 5 && intOf(args[0]) === 200 && pins(args.slice(1)).every(Boolean)) {
        adopt = { kind: "stepper", gen: "myStepper" };
        const [a, b, c, e2] = pins(args.slice(1));
        setupPrepend.push(() => count({ type: "stepper_attach", fields: { A_PLUS: a, A_MINUS: b, B_PLUS: c, B_MINUS: e2 } }));
      } else if (type === "Adafruit_SSD1306" && args.length === 4 && intOf(args[0]) === 128 && intOf(args[1]) === 64 && norm(args[2]) === "&Wire" && intOf(args[3]) === -1) {
        adopt = { kind: "ssd1306", gen: "oled" };
      } else if (type === "Adafruit_ILI9341" && args.length === 2 && pins(args).every(Boolean)) {
        adopt = { kind: "ili9341", gen: "tft", pins: pins(args) };
      } else if (type === "HX711" && !d.isCtor) adopt = { kind: "hx711", gen: "scale" };
      else if (type === "RTC_DS1307" && !d.isCtor) adopt = { kind: "ds1307", gen: "rtc" };
      else if (type === "Adafruit_MPU6050" && !d.isCtor) adopt = { kind: "mpu", gen: "mpu" };
      else if (type === "Keypad" && d.init) {
        // Keypad k = Keypad(makeKeymap(keys), rowPins, colPins, ROWS, COLS);
        const c = callOf(d.init);
        const km = c && c.fn === "Keypad" && c.args.length === 5 ? callOf(c.args[0]) : null;
        if (km && km.fn === "makeKeymap" && km.args[0].k === "id" && c.args[1].k === "id" && c.args[2].k === "id") {
          const keysItem = globalDecl(km.args[0].v);
          const rowItem = globalDecl(c.args[1].v);
          const colItem = globalDecl(c.args[2].v);
          const keysD = keysItem && keysItem.decl.decls.find((x) => x.name === km.args[0].v);
          const rowD = rowItem && rowItem.decl.decls.find((x) => x.name === c.args[1].v);
          const colD = colItem && colItem.decl.decls.find((x) => x.name === c.args[2].v);
          const keymap = keysD && keysD.isList ? codeOnly.slice(keysD.listS, keysD.listE).replace(/\s+/g, "") : "";
          const rp = (listInts(rowD) || []).map((v) => resolvePin({ k: /^\d+$/.test(v) ? "num" : "id", v }, PIN_OPTIONS));
          const cp = (listInts(colD) || []).map((v) => resolvePin({ k: /^\d+$/.test(v) ? "num" : "id", v }, PIN_OPTIONS));
          if (keymap === STD_KEYMAP && rp.length === 4 && cp.length === 4 && rp.concat(cp).every(Boolean)) {
            adopt = { kind: "keypad", gen: "keypad" };
            setupPrepend.push(() => count({ type: "keypad_setup", fields: { R1: rp[0], R2: rp[1], R3: rp[2], R4: rp[3], C1: cp[0], C2: cp[1], C3: cp[2], C4: cp[3] } }));
            // The keymap / pin arrays (and ROWS/COLS) now live inside the block.
            const spans = [[it.s, it.e], [keysItem.s, keysItem.e], [rowItem.s, rowItem.e], [colItem.s, colItem.e]];
            for (const extra of [keysItem, rowItem, colItem]) {
              if (extra.decl.decls.every((x) => !usedOutside(x.name, spans))) droppedGlobals.add(extra);
            }
            for (const sizeName of c.args.slice(3).filter((a) => a.k === "id").map((a) => a.v)) {
              const sizeItem = globalDecl(sizeName);
              if (sizeItem && sizeItem.decl.decls.every((x) => !usedOutside(x.name, spans.concat([[sizeItem.s, sizeItem.e]])))) droppedGlobals.add(sizeItem);
            }
          }
        }
      }
      if (!adopt) continue;
      objects.set(d.name, adopt);
      if (d.name !== adopt.gen) renames.set(d.name, adopt.gen);
      droppedGlobals.add(it);
    }

    // ---- MPU6050: sensors_event_t a, g, t; mpu.getEvent(&a, &g, &t); a.acceleration.x …
    const mpuRoles = new Map(); // event var → "accel" | "gyro" | "temp"
    const mpuName = [...objects].find(([, o]) => o.kind === "mpu");
    if (mpuName) {
      const re = new RegExp("\\b" + mpuName[0] + "\\s*\\.\\s*getEvent\\s*\\(\\s*&\\s*(\\w+)\\s*,\\s*&\\s*(\\w+)\\s*,\\s*&\\s*(\\w+)\\s*\\)", "g");
      let m;
      while ((m = re.exec(codeOnly))) { mpuRoles.set(m[1], "accel"); mpuRoles.set(m[2], "gyro"); mpuRoles.set(m[3], "temp"); }
    }
    const MPU_FIELD = { accel: { x: "accelX", y: "accelY", z: "accelZ" }, gyro: { x: "gyroX", y: "gyroY", z: "gyroZ" } };
    // The event variables (and the getEvent call) can go once every use is a block.
    const mpuVarsAllMapped = [...mpuRoles.keys()].every((v) => {
      const all = (codeOnly.match(new RegExp("\\b" + v + "\\b", "g")) || []).length;
      const mapped = (codeOnly.match(new RegExp("\\b" + v + "\\s*\\.\\s*(acceleration\\s*\\.\\s*[xyz]|gyro\\s*\\.\\s*[xyz]|temperature)\\b", "g")) || []).length;
      const getEvents = (codeOnly.match(new RegExp("&\\s*" + v + "\\b", "g")) || []).length;
      const decls = (codeOnly.match(new RegExp("sensors_event_t[^;]*\\b" + v + "\\b", "g")) || []).length;
      return all === mapped + getEvents + decls;
    });

    // ---- ultrasonic: trigger pulse + pulseIn(echo) / 58 → "distance (cm)"
    const TRIGGER = [["digitalWrite", "LOW"], ["delayMicroseconds", "2"], ["digitalWrite", "HIGH"], ["delayMicroseconds", "10"], ["digitalWrite", "LOW"]];
    const isTrigger = (list, i) => {
      let trig = null;
      for (let k = 0; k < TRIGGER.length; k++) {
        const st = list[i + k];
        const c = st && st.k === "expr" && callOf(st.expr);
        if (!c || c.fn !== TRIGGER[k][0] || c.obj) return null;
        if (c.fn === "digitalWrite") {
          const p = resolvePin(c.args[0], PIN_OPTIONS);
          if (!p || isLevel(c.args[1]) !== TRIGGER[k][1] || (trig && trig !== p)) return null;
          trig = p;
        } else if (norm(c.args[0]) !== TRIGGER[k][1]) return null;
      }
      return trig;
    };
    // pulseIn(ECHO, HIGH) / 58  |  / 58.0  |  * 0.034 / 2  |  * 0.0343 / 2
    const distanceExpr = (e) => {
      if (!e) return null;
      if (e.k === "paren") return distanceExpr(e.inner);
      const t = norm(e);
      const m = t.match(/^\(?pulseIn\((\w+),HIGH\)\)?(\/58(\.0)?|\*0\.034\/2(\.0)?|\*0\.0343\/2(\.0)?)$/);
      return m ? resolvePin({ k: /^\d+$/.test(m[1]) ? "num" : "id", v: m[1] }, PIN_OPTIONS) : null;
    };
    const valueOf = (st) => (st && st.k === "decl" && st.decls.length === 1 ? st.decls[0].init : st && st.k === "expr" && st.expr.k === "assign" && st.expr.op === "=" ? st.expr.value : null);
    // Walks every statement list in every function, for the pre-scans below.
    const allLists = [];
    const collect = (st) => {
      if (!st) return;
      if (st.k === "block") { allLists.push(st.body); st.body.forEach(collect); return; }
      ["then", "other", "body"].forEach((k) => st[k] && (st[k].k === "block" ? collect(st[k]) : (allLists.push([st[k]]), collect(st[k]))));
    };
    items.filter((it) => it.k === "function" && it.bodyOk).forEach((it) => collect(it.body));
    let ultrasonic = null;
    for (const list of allLists) {
      for (let i = 0; i < list.length; i++) {
        const trig = isTrigger(list, i);
        const echo = trig && distanceExpr(valueOf(list[i + 5]));
        if (echo) { ultrasonic = { trig, echo }; break; }
      }
      if (ultrasonic) break;
    }

    // ---- L298N / L293D: digitalWrite(IN1, …); digitalWrite(IN2, …); analogWrite(ENA, speed)
    const motors = {};
    const motorPins = (m, a, b, en) => {
      if (a && b && en) motors[m] = { in1: a, in2: b, en };
    };
    motorPins("A", pinOfPart(/^custom-l298n$/, /^IN1$/), pinOfPart(/^custom-l298n$/, /^IN2$/), pinOfPart(/^custom-l298n$/, /^ENA$/));
    motorPins("B", pinOfPart(/^custom-l298n$/, /^IN3$/), pinOfPart(/^custom-l298n$/, /^IN4$/), pinOfPart(/^custom-l298n$/, /^ENB$/));
    if (!motors.A) motorPins("A", pinOfPart(/^custom-l293d$/, /^IN1$/), pinOfPart(/^custom-l293d$/, /^IN2$/), pinOfPart(/^custom-l293d$/, /^EN1,2$/));
    if (!motors.B) motorPins("B", pinOfPart(/^custom-l293d$/, /^IN3$/), pinOfPart(/^custom-l293d$/, /^IN4$/), pinOfPart(/^custom-l293d$/, /^EN3,4$/));
    const cv = (n) => (constValues.has(n) ? constValues.get(n) : null);
    if (!motors.A && !Object.keys(pinParts).length) motorPins("A", cv("IN1"), cv("IN2"), cv("ENA"));
    if (!motors.B && !Object.keys(pinParts).length) motorPins("B", cv("IN3"), cv("IN4"), cv("ENB"));
    const motorTriple = (list, i) => {
      const cs = [0, 1, 2].map((k) => list[i + k] && list[i + k].k === "expr" && callOf(list[i + k].expr));
      if (!cs.every((c) => c && !c.obj)) return null;
      if (cs[0].fn !== "digitalWrite" || cs[1].fn !== "digitalWrite" || cs[2].fn !== "analogWrite") return null;
      const p = cs.map((c) => resolvePin(c.args[0], PIN_OPTIONS));
      for (const [m, mp] of Object.entries(motors)) {
        if (p[0] !== mp.in1 || p[1] !== mp.in2 || p[2] !== mp.en) continue;
        const a = isLevel(cs[0].args[1]);
        const b = isLevel(cs[1].args[1]);
        if (a === "HIGH" && b === "LOW") return { m, dir: "1", speed: cs[2].args[1] };
        if (a === "LOW" && b === "HIGH") return { m, dir: "-1", speed: cs[2].args[1] };
        if (a === "LOW" && b === "LOW") return { m, stop: true };
      }
      return null;
    };
    const motorUsed = new Set();
    for (const list of allLists) for (let i = 0; i < list.length; i++) { const t = motorTriple(list, i); if (t) motorUsed.add(t.m); }
    for (const m of Object.keys(motors)) if (!motorUsed.has(m)) delete motors[m];
    const motorSetupDone = new Set();
    const ultrasonicSetupDone = { done: false };

    // ---- RGB LED: digitalWrite(R, …); digitalWrite(G, …); digitalWrite(B, …)
    const rgbTriple = (list, i) => {
      const cs = [0, 1, 2].map((k) => list[i + k] && list[i + k].k === "expr" && callOf(list[i + k].expr));
      if (!cs.every((c) => c && !c.obj && c.fn === "digitalWrite" && c.args.length === 2 && isLevel(c.args[1]))) return null;
      const p = cs.map((c) => resolvePin(c.args[0], PIN_OPTIONS));
      if (!p.every(Boolean)) return null;
      const roles = p.map((pin) => (pinParts[pin] || []).find((x) => x.tag === "wokwi-rgb-led"));
      if (!roles[0] || roles[0].pin !== "R" || !roles[1] || roles[1].pin !== "G" || !roles[2] || roles[2].pin !== "B") return null;
      return count({ type: "rgb_led_set", fields: { R_PIN: p[0], R_STATE: isLevel(cs[0].args[1]), G_PIN: p[1], G_STATE: isLevel(cs[1].args[1]), B_PIN: p[2], B_STATE: isLevel(cs[2].args[1]) } });
    };

    const ILI_COLORS = ["ILI9341_BLACK", "ILI9341_WHITE", "ILI9341_RED", "ILI9341_GREEN", "ILI9341_BLUE", "ILI9341_YELLOW", "ILI9341_CYAN", "ILI9341_MAGENTA"];
    const KEYS = ["1", "2", "3", "A", "4", "5", "6", "B", "7", "8", "9", "C", "*", "0", "#", "D"];
    const RTC_FIELDS = ["hour", "minute", "second", "day", "month", "year"];

    // Several statements → one block (returns { n, block } or null).
    function extSequence(list, i) {
      const c0 = list[i] && list[i].k === "expr" && callOf(list[i].expr);
      const c1 = list[i + 1] && list[i + 1].k === "expr" && callOf(list[i + 1].expr);
      const c2 = list[i + 2] && list[i + 2].k === "expr" && callOf(list[i + 2].expr);
      const o = c0 && c0.obj && objects.get(c0.obj);
      if (o && c1 && c1.obj === c0.obj) {
        // setCursor(col, row); print(text) → "print … at column … row"
        if ((o.kind === "lcd" || o.kind === "lcdi2c" || o.kind === "ssd1306") && c0.fn === "setCursor" && c0.args.length === 2 && c1.fn === "print" && c1.args.length === 1) {
          const type = o.kind === "ssd1306" ? "ssd1306_print" : o.prefix + "_print";
          return { n: 2, block: count({ type, inputs: { TEXT: { block: expr(c1.args[0]) }, COL: { block: expr(c0.args[0]) }, ROW: { block: expr(c0.args[1]) } } }) };
        }
        if (o.kind === "lcdi2c" && c0.fn === "init" && c1.fn === "backlight" && !c0.args.length && !c1.args.length) {
          return { n: 2, block: count({ type: o.prefix + "_setup" }) };
        }
        if (o.kind === "ili9341" && c0.fn === "setCursor" && c1.fn === "setTextColor" && c2 && c2.obj === c0.obj && c2.fn === "print" && c1.args.length === 1 && c1.args[0].k === "id" && ILI_COLORS.includes(c1.args[0].v)) {
          return { n: 3, block: count({ type: "ili9341_print", fields: { COLOR: c1.args[0].v }, inputs: { TEXT: { block: expr(c2.args[0]) }, X: { block: expr(c0.args[0]) }, Y: { block: expr(c0.args[1]) } } }) };
        }
      }
      if (ultrasonic) {
        const trig = isTrigger(list, i);
        const next = list[i + 5];
        if (trig === ultrasonic.trig && distanceExpr(valueOf(next)) === ultrasonic.echo) {
          const distance = count({ type: "ultrasonic_distance" });
          if (next.k === "decl") {
            const d = next.decls[0];
            const type = stripQualifiers(next.type);
            const known = vars.has(d.name);
            addVar(d.name, type);
            if (type !== "int" && !known) globalsExtra.push(`${type} ${d.name};`);
            return { n: 6, block: setVar(d.name, distance) };
          }
          if (isVar(next.expr.target)) return { n: 6, block: setVar(next.expr.target.v, distance) };
        }
      }
      const mt = motorTriple(list, i);
      if (mt && motors[mt.m]) {
        if (mt.stop) return { n: 3, block: count({ type: "motor_driver_stop", fields: { M: mt.m } }) };
        return { n: 3, block: count({ type: "motor_driver_run", fields: { M: mt.m, DIR: mt.dir }, inputs: { SPEED: { block: expr(mt.speed) } } }) };
      }
      const rgb = rgbTriple(list, i);
      if (rgb) return { n: 3, block: rgb };
      return null;
    }

    // One statement → extension block(s): returns an array, or null when no rule applies.
    function extStatement(st) {
      const c = callOf(st.expr);
      if (!c) return null;
      const a = c.args;
      if (c.obj && objects.has(c.obj)) {
        const o = objects.get(c.obj);
        const k = o.kind;
        if (k === "servo" && c.fn === "attach" && a.length === 1 && resolvePin(a[0], PIN_OPTIONS)) return [count({ type: "servo_attach", fields: { PIN: resolvePin(a[0], PIN_OPTIONS) } })];
        if (k === "servo" && c.fn === "write" && a.length === 1) return [count({ type: "servo_write", inputs: { ANGLE: { block: expr(a[0]) } } })];
        if (k === "lcd" && c.fn === "begin") return [count({ type: o.prefix + "_setup", fields: { RS: o.pins[0], E: o.pins[1], D4: o.pins[2], D5: o.pins[3], D6: o.pins[4], D7: o.pins[5] } })];
        if ((k === "lcd" || k === "lcdi2c") && c.fn === "clear" && !a.length) return [count({ type: o.prefix + "_clear" })];
        if (k === "lcdi2c" && c.fn === "init" && !a.length) return [count({ type: o.prefix + "_setup" })];
        if (k === "neopixel" && c.fn === "begin" && !a.length) return [count({ type: "neopixel_attach", fields: { COUNT: o.count, PIN: o.pin } })];
        if (k === "neopixel" && c.fn === "show" && !a.length) return [count({ type: "neopixel_show" })];
        if (k === "neopixel" && c.fn === "setPixelColor") {
          let rgb = a.length === 4 ? a.slice(1) : null;
          const col = a.length === 2 && callOf(a[1]);
          if (col && col.obj === c.obj && col.fn === "Color" && col.args.length === 3) rgb = col.args;
          if (rgb) return [count({ type: "neopixel_set_pixel", inputs: { INDEX: { block: expr(a[0]) }, R: { block: expr(rgb[0]) }, G: { block: expr(rgb[1]) }, B: { block: expr(rgb[2]) } } })];
        }
        if (k === "stepper" && c.fn === "setSpeed" && a.length === 1) return [count({ type: "stepper_set_speed", inputs: { RPM: { block: expr(a[0]) } } })];
        if (k === "stepper" && c.fn === "step" && a.length === 1) return [count({ type: "stepper_step", inputs: { STEPS: { block: expr(a[0]) } } })];
        if (k === "ssd1306" && c.fn === "begin" && a.length === 2 && norm(a[0]) === "SSD1306_SWITCHCAPVCC" && norm(a[1]).toLowerCase() === "0x3c") return [count({ type: "ssd1306_setup" })];
        if (k === "ssd1306" && c.fn === "clearDisplay" && !a.length) return [count({ type: "ssd1306_clear" })];
        if (k === "ssd1306" && c.fn === "display" && !a.length) return [count({ type: "ssd1306_show" })];
        if (k === "ili9341" && c.fn === "begin" && !a.length) return [count({ type: "ili9341_setup", fields: { CS: o.pins[0], DC: o.pins[1] } })];
        if (k === "ili9341" && c.fn === "fillScreen" && a.length === 1 && a[0].k === "id" && ILI_COLORS.includes(a[0].v)) return [count({ type: "ili9341_fill_screen", fields: { COLOR: a[0].v } })];
        if (k === "ili9341" && c.fn === "drawPixel" && a.length === 3 && a[2].k === "id" && ILI_COLORS.includes(a[2].v)) return [count({ type: "ili9341_draw_pixel", fields: { COLOR: a[2].v }, inputs: { X: { block: expr(a[0]) }, Y: { block: expr(a[1]) } } })];
        if (k === "hx711" && c.fn === "begin" && a.length === 2 && resolvePin(a[0], PIN_OPTIONS) && resolvePin(a[1], PIN_OPTIONS)) return [count({ type: "hx711_setup", fields: { DT: resolvePin(a[0], PIN_OPTIONS), SCK: resolvePin(a[1], PIN_OPTIONS) } })];
        if (k === "ds1307" && c.fn === "begin" && !a.length) return [count({ type: "ds1307_setup" })];
        if (k === "mpu" && c.fn === "begin" && !a.length) return [count({ type: "mpu6050_setup" })];
        if (k === "mpu" && c.fn === "getEvent" && mpuVarsAllMapped) return [];
        // White text is part of the OLED set-up block (without it Adafruit_SSD1306 draws nothing).
        if (k === "ssd1306" && c.fn === "setTextColor" && a.length === 1 && /^(SSD1306_)?WHITE$/.test(norm(a[0]))) return [];
        return null;
      }
      if (c.obj === "IrReceiver" && c.fn === "begin" && a.length >= 1 && resolvePin(a[0], PIN_OPTIONS)) return [count({ type: "ir_receiver_setup", fields: { PIN: resolvePin(a[0], PIN_OPTIONS) } })];
      if (c.obj === "IrReceiver" && c.fn === "resume" && !a.length) return [count({ type: "ir_resume" })];
      if (!c.obj && c.fn === "pinMode" && a.length === 2) {
        const pin = resolvePin(a[0], PIN_OPTIONS);
        if (ultrasonic && (pin === ultrasonic.trig || pin === ultrasonic.echo)) {
          if (ultrasonicSetupDone.done) return [];
          ultrasonicSetupDone.done = true;
          return [count({ type: "ultrasonic_setup", fields: { TRIG: ultrasonic.trig, ECHO: ultrasonic.echo } })];
        }
        for (const [m, mp] of Object.entries(motors)) {
          if (pin !== mp.in1 && pin !== mp.in2 && pin !== mp.en) continue;
          if (motorSetupDone.has(m)) return [];
          motorSetupDone.add(m);
          return [count({ type: "motor_driver_setup", fields: { M: m, IN1: mp.in1, IN2: mp.in2, EN: mp.en } })];
        }
      }
      if (!c.obj && c.fn === "digitalWrite" && a.length === 2 && isLevel(a[1]) && (a[1].k === "id")) {
        const pin = resolvePin(a[0], PIN_OPTIONS);
        for (const [tagRe, ownRe, type, extra] of WRITE_RULES) {
          const part = pin && partOn(pin, tagRe, ownRe);
          if (part) return [count({ type, fields: { ...(extra ? extra(part.pin) : {}), PIN: pin, STATE: a[1].v } })];
        }
      }
      return null;
    }

    // One expression → extension block, or null.
    function extExpr(e) {
      const t = norm(e);
      // sensor modules (exact formulas of the "sensor module" block)
      let m = t.match(/^\(?analogRead\((A[0-5])\)\*500\.0\/1023\.0\)?$/);
      if (m) return count({ type: "sensor_module_analog", fields: { KIND: "LM35", PIN: m[1] } });
      m = t.match(/^constrain\(map\(analogRead\((A[0-5])\),1023,307,0,100\),0,100\)$/);
      if (m) return count({ type: "sensor_module_analog", fields: { KIND: "SOIL", PIN: m[1] } });
      m = t.match(/^constrain\(map\(analogRead\((A[0-5])\),0,696,0,100\),0,100\)$/);
      if (m) return count({ type: "sensor_module_analog", fields: { KIND: "WATER", PIN: m[1] } });
      if (e.k === "binary" && (e.op === "==" || e.op === "!=")) {
        // digitalRead(pin) == LOW / HIGH
        for (const [x, y] of [[e.l, e.r], [e.r, e.l]]) {
          const c = callOf(x);
          const lvl = isLevel(y);
          if (c && !c.obj && c.fn === "digitalRead" && lvl) {
            const level = (e.op === "==") === (lvl === "HIGH") ? "HIGH" : "LOW";
            const b = readBlock(c.args[0], level);
            if (b) return b;
          }
          // keypad.getKey() == '5'
          if (c && c.obj && objects.get(c.obj) && objects.get(c.obj).kind === "keypad" && c.fn === "getKey" && e.op === "==" && y.k === "chr") {
            const key = y.v.slice(1, -1);
            if (KEYS.includes(key)) return count({ type: "keypad_key_pressed", fields: { KEY: key } });
          }
        }
      }
      if (e.k === "unary" && e.op === "!") {
        const c = callOf(e.arg);
        if (c && !c.obj && c.fn === "digitalRead") { const b = readBlock(c.args[0], "LOW"); if (b) return b; }
      }
      const c = callOf(e);
      if (c && !c.obj && c.fn === "digitalRead" && c.args.length === 1) { const b = readBlock(c.args[0], "HIGH"); if (b) return b; }
      if (c && !c.obj && c.fn === "analogRead" && c.args.length === 1) {
        const pin = resolvePin(c.args[0], ANALOG_PINS);
        for (const [tagRe, ownRe, type, extra] of ANALOG_RULES) {
          if (pin && partOn(pin, tagRe, ownRe)) return count({ type, fields: { ...(extra || {}), PIN: pin } });
        }
      }
      if (c && c.obj === "IrReceiver" && c.fn === "decode" && !c.args.length) return count({ type: "ir_received" });
      if (c && c.obj === "SD" && c.fn === "begin" && c.args.length === 1 && resolvePin(c.args[0], PIN_OPTIONS)) return count({ type: "sd_begin", fields: { PIN: resolvePin(c.args[0], PIN_OPTIONS) } });
      if (c && c.obj && objects.get(c.obj) && objects.get(c.obj).kind === "hx711" && c.fn === "read" && !c.args.length) return count({ type: "hx711_read" });
      // rtc.now().hour()
      if (e.k === "call" && !e.args.length && e.callee.k === "member" && RTC_FIELDS.includes(e.callee.prop)) {
        const inner = callOf(e.callee.obj);
        if (inner && inner.obj && objects.get(inner.obj) && objects.get(inner.obj).kind === "ds1307" && inner.fn === "now" && !inner.args.length) {
          return count({ type: "ds1307_read", fields: { FIELD: e.callee.prop } });
        }
      }
      // IrReceiver.decodedIRData.command
      if (t === "IrReceiver.decodedIRData.command") return count({ type: "ir_command" });
      // a.acceleration.x / g.gyro.y / t.temperature (after mpu.getEvent(&a, &g, &t))
      if (e.k === "member" && mpuVarsAllMapped) {
        if (e.prop === "temperature" && e.obj.k === "id" && mpuRoles.get(e.obj.v) === "temp") return count({ type: "mpu6050_read", fields: { FIELD: "temp" } });
        if (e.obj.k === "member" && e.obj.obj.k === "id") {
          const role = mpuRoles.get(e.obj.obj.v);
          const field = role && MPU_FIELD[role] && ((role === "accel" && e.obj.prop === "acceleration") || (role === "gyro" && e.obj.prop === "gyro")) ? MPU_FIELD[role][e.prop] : null;
          if (field) return count({ type: "mpu6050_read", fields: { FIELD: field } });
        }
      }
      return null;
    }
    // ================= end of extension blocks =================

    function expr(e) {
      const ext = extExpr(e);
      if (ext) return ext;
      switch (e.k) {
        case "num":
          if (/^\d+(\.\d+)?$/.test(e.v)) return number(Number(e.v));
          return rawExpr(e);
        case "str":
          return count({ type: "text", fields: { TEXT: e.v } });
        case "id":
          if (e.v === "true" || e.v === "false") return count({ type: "logic_boolean", fields: { BOOL: e.v.toUpperCase() } });
          if (e.v === "HIGH" || e.v === "LOW") return count({ type: "arduino_level", fields: { LEVEL: e.v } });
          if (vars.has(e.v)) return varGet(e.v);
          return rawExpr(e);
        case "paren":
          return expr(e.inner);
        case "unary":
          if (e.op === "!") return count({ type: "logic_negate", inputs: { BOOL: { block: expr(e.arg) } } });
          if (e.op === "-" && e.arg.k === "num" && /^\d+(\.\d+)?$/.test(e.arg.v)) return number(-Number(e.arg.v));
          return rawExpr(e);
        case "binary":
          if (COMPARE[e.op]) return count({ type: "logic_compare", fields: { OP: COMPARE[e.op] }, inputs: { A: { block: expr(e.l) }, B: { block: expr(e.r) } } });
          if (e.op === "&&" || e.op === "||") return count({ type: "logic_operation", fields: { OP: e.op === "&&" ? "AND" : "OR" }, inputs: { A: { block: expr(e.l) }, B: { block: expr(e.r) } } });
          if (ARITH[e.op]) return count({ type: "math_arithmetic", fields: { OP: ARITH[e.op] }, inputs: { A: { block: expr(e.l) }, B: { block: expr(e.r) } } });
          if (e.op === "%") return count({ type: "math_modulo", inputs: { DIVIDEND: { block: expr(e.l) }, DIVISOR: { block: expr(e.r) } } });
          return rawExpr(e);
        case "call": {
          const name = e.callee.k === "id" ? e.callee.v : null;
          if (name === "digitalRead" && e.args.length === 1) {
            const pin = resolvePin(e.args[0], PIN_OPTIONS);
            if (pin) return count({ type: "digital_read", fields: { PIN: pin } });
          }
          if (name === "analogRead" && e.args.length === 1) {
            const pin = resolvePin(e.args[0], ANALOG_PINS);
            if (pin) return count({ type: "analog_read", fields: { PIN: pin } });
          }
          if (name === "millis" && e.args.length === 0) return count({ type: "arduino_millis" });
          if (name === "map" && e.args.length === 5) {
            const [v, a, b, c, d] = e.args.map(expr);
            return count({ type: "arduino_map", inputs: { VALUE: { block: v }, FROM_LOW: { block: a }, FROM_HIGH: { block: b }, TO_LOW: { block: c }, TO_HIGH: { block: d } } });
          }
          if (name && functions.has(name) && functions.get(name).kind === "int" && e.args.length === functions.get(name).params.length) {
            const fn = functions.get(name);
            const inputs = {};
            e.args.forEach((a, i) => { inputs["ARG" + i] = { block: expr(a) }; });
            return count({ type: "procedures_callreturn", extraState: { name, params: fn.params }, inputs });
          }
          return rawExpr(e);
        }
        default:
          return rawExpr(e);
      }
    }

    // Comments written just before a statement (or at the end of its line)
    // become that block's comment bubble.
    function commentsFor(s, e, after) {
      const found = comments.filter((c) => !usedComments.has(c) && ((c.e <= s && c.s >= after) || (c.s >= e && !src.slice(e, c.s).includes("\n"))));
      found.forEach((c) => usedComments.add(c));
      return found.map((c) => c.text).filter(Boolean).join("\n");
    }

    // ctx: { loop: true when directly inside a Blockly loop block }
    function statements(list, ctx, after) {
      const out = [];
      let prevEnd = after;
      for (let i = 0; i < list.length; i++) {
        const st = list[i];
        const seq = extSequence(list, i);
        let blocks;
        if (seq) {
          blocks = [seq.block];
          i += seq.n - 1;
        } else blocks = statement(st, ctx);
        if (blocks.length) {
          const note = commentsFor(st.s, st.e, prevEnd);
          if (note) blocks[0].icons = { comment: { text: note, pinned: false, height: 80, width: 200 } };
        }
        out.push(...blocks);
        prevEnd = list[i].e;
      }
      return out;
    }
    const body = (st, ctx) => statements(st.k === "block" ? st.body : [st], ctx, st.s);

    function statement(st, ctx) {
      switch (st.k) {
        case "empty":
          return [];
        case "block":
          return statements(st.body, ctx, st.s);
        case "raw":
        case "label":
          return [rawStmt(st.s, st.e)];
        case "break":
        case "continue":
          if (ctx.loop) return [count({ type: "controls_flow_statements", fields: { FLOW: st.k.toUpperCase() } })];
          return [rawStmt(st.s, st.e)];
        case "return":
          return [rawStmt(st.s, st.e)];
        case "decl":
          return declaration(st);
        case "expr":
          return exprStatement(st);
        case "if": {
          const inputs = {};
          let n = 0;
          let node = st;
          for (;;) {
            inputs["IF" + n] = { block: expr(node.cond) };
            const d = chain(body(node.then, ctx));
            if (d) inputs["DO" + n] = { block: d };
            n++;
            if (node.other && node.other.k === "if") { node = node.other; continue; }
            break;
          }
          const hasElse = !!node.other;
          if (hasElse) {
            const d = chain(body(node.other, ctx));
            if (d) inputs.ELSE = { block: d };
          }
          return [count({ type: "controls_if", extraState: n > 1 || hasElse ? { elseIfCount: n - 1, hasElse } : undefined, inputs })];
        }
        case "while": {
          const d = chain(body(st.body, { loop: true }));
          return [count({ type: "controls_whileUntil", fields: { MODE: "WHILE" }, inputs: { BOOL: { block: expr(st.cond) }, ...(d ? { DO: { block: d } } : {}) } })];
        }
        case "dowhile":
          return [wrap("do {", "} while (" + text(st.cond.s, st.cond.e) + ");", body(st.body, { loop: false }))];
        case "switch":
          return [wrap(text(st.s, st.headE) + " {", "}", statements(st.body.body, { loop: false }, st.body.s))];
        case "for":
          return forLoop(st, ctx);
        default:
          return [rawStmt(st.s, st.e)];
      }
    }

    function wrap(head, foot, inner) {
      const d = chain(inner);
      return count({ type: "arduino_code_wrap", fields: { HEAD: head, FOOT: foot }, inputs: d ? { DO: { block: d } } : {} });
    }

    function forLoop(st, ctx) {
      const asWrap = () => [wrap(text(st.s, st.headE) + " {", "}", body(st.body, { loop: false }))];
      // for (int i = A; i < B; i++)
      let v = null;
      let from = null;
      if (st.init && st.init.k === "decl" && st.init.decls.length === 1 && stripQualifiers(st.init.type) === "int" && st.init.decls[0].init) {
        v = st.init.decls[0].name;
        from = st.init.decls[0].init;
      } else if (st.init && st.init.k === "expr" && st.init.expr.k === "assign" && st.init.expr.op === "=" && st.init.expr.target.k === "id") {
        v = st.init.expr.target.v;
        from = st.init.expr.value;
      }
      const c = st.cond;
      const u = st.update;
      if (!v || !c || !u || c.k !== "binary" || !["<", "<=", ">", ">="].includes(c.op) || c.l.k !== "id" || c.l.v !== v) return asWrap();
      let step = null;
      if ((u.k === "postfix" || u.k === "unary") && (u.op === "++" || u.op === "--") && u.arg.k === "id" && u.arg.v === v) step = u.op === "++" ? 1 : -1;
      else if (u.k === "assign" && (u.op === "+=" || u.op === "-=") && u.target.k === "id" && u.target.v === v && u.value.k === "num" && /^\d+$/.test(u.value.v)) {
        step = Number(u.value.v) * (u.op === "+=" ? 1 : -1);
      }
      if (!step) return asWrap();
      const up = step > 0;
      if (up !== (c.op === "<" || c.op === "<=")) return asWrap();
      const usesVar = new RegExp("\\b" + v + "\\b").test(codeOnly.slice(st.body.s, st.body.e));
      // "do this N times" when the counter isn't used inside.
      if (!usesVar && step === 1 && c.op === "<" && from.k === "num" && from.v === "0") {
        const d = chain(body(st.body, { loop: true }));
        return [count({ type: "controls_repeat_ext", inputs: { TIMES: { block: expr(c.r) }, ...(d ? { DO: { block: d } } : {}) } })];
      }
      // "count with i from A to B by S" — Blockly's version is inclusive and
      // picks its direction from A and B, so only literal bounds are safe.
      const lit = (e) => (e.k === "num" && /^\d+$/.test(e.v) ? Number(e.v) : e.k === "unary" && e.op === "-" && e.arg.k === "num" && /^\d+$/.test(e.arg.v) ? -Number(e.arg.v) : null);
      const a = lit(from);
      let b = lit(c.r);
      if (a === null || b === null) return asWrap();
      if (c.op === "<") b -= 1;
      if (c.op === ">") b += 1;
      if (up ? b < a : b > a) return asWrap(); // loop body never runs
      const by = Math.abs(step);
      if ((Math.abs(b - a) % by) !== 0) {
        // Blockly stops at the last value <= B; same as C++ for literal bounds.
      }
      addVar(v, "int");
      const d = chain(body(st.body, { loop: true }));
      return [count({
        type: "controls_for",
        fields: { VAR: { id: vars.get(v).id } },
        inputs: { FROM: { block: number(a) }, TO: { block: number(b) }, BY: { block: number(by) }, ...(d ? { DO: { block: d } } : {}) },
      })];
    }

    function setVar(name, valueBlock) {
      return count({ type: "variables_set", fields: { VAR: { id: vars.get(name).id } }, inputs: { VALUE: { block: valueBlock } } });
    }

    function declaration(st) {
      const type = stripQualifiers(st.type);
      // sensors_event_t a, g, t; — not needed once every reading is an MPU6050 block
      if (type === "sensors_event_t" && mpuVarsAllMapped && st.decls.every((d) => mpuRoles.has(d.name))) return [];
      const isStatic = /\bstatic\b/.test(st.type);
      const simple = isScalarType(st.type) && !/[*&]/.test(st.type) && st.decls.every((d) => !d.isArray && !d.isCtor && !d.isList);
      if (!simple || isStatic) {
        if (isStatic && simple) {
          // A static local keeps its value between calls — the same as a
          // global variable, which is what blocks variables are.
          globalsExtra.push(text(st.s, st.e).replace(/^static\s+/, ""));
          st.decls.forEach((d) => addVar(d.name, type));
          return [];
        }
        return [rawStmt(st.s, st.e)];
      }
      const out = [];
      for (const d of st.decls) {
        const known = vars.get(d.name);
        addVar(d.name, type);
        // Blocks variables are global ints; other types get declared at the top.
        if (type !== "int" && !known) globalsExtra.push(`${type} ${d.name};`);
        if (d.init) out.push(setVar(d.name, expr(d.init)));
      }
      return out;
    }

    function exprStatement(st) {
      const ext = extStatement(st);
      if (ext) return ext;
      const e = st.expr;
      if (e.k === "assign" && isVar(e.target)) {
        const name = e.target.v;
        if (e.op === "=") return [setVar(name, expr(e.value))];
        if (e.op === "+=") return [count({ type: "math_change", fields: { VAR: { id: vars.get(name).id } }, inputs: { DELTA: { block: expr(e.value) } } })];
        const op = { "-=": "MINUS", "*=": "MULTIPLY", "/=": "DIVIDE" }[e.op];
        if (op) return [setVar(name, count({ type: "math_arithmetic", fields: { OP: op }, inputs: { A: { block: varGet(name) }, B: { block: expr(e.value) } } }))];
        if (e.op === "%=") return [setVar(name, count({ type: "math_modulo", inputs: { DIVIDEND: { block: varGet(name) }, DIVISOR: { block: expr(e.value) } } }))];
        return [rawStmt(st.s, st.e)];
      }
      if ((e.k === "postfix" || e.k === "unary") && (e.op === "++" || e.op === "--") && isVar(e.arg)) {
        return [count({ type: "math_change", fields: { VAR: { id: vars.get(e.arg.v).id } }, inputs: { DELTA: { block: number(e.op === "++" ? 1 : -1) } } })];
      }
      if (e.k === "call") {
        const name = e.callee.k === "id" ? e.callee.v : e.callee.k === "member" && e.callee.obj.k === "id" ? e.callee.obj.v + "." + e.callee.prop : null;
        const a = e.args;
        switch (name) {
          case "pinMode": {
            const pin = resolvePin(a[0], PIN_OPTIONS);
            const mode = a[1] && a[1].k === "id" && ["OUTPUT", "INPUT", "INPUT_PULLUP"].includes(a[1].v) ? a[1].v : null;
            if (pin && mode && a.length === 2) return [count({ type: "pin_mode", fields: { PIN: pin, MODE: mode } })];
            break;
          }
          case "digitalWrite": {
            const pin = resolvePin(a[0], PIN_OPTIONS);
            const state = a[1] && a[1].k === "id" && (a[1].v === "HIGH" || a[1].v === "LOW") ? a[1].v : null;
            if (pin && state && a.length === 2) return [count({ type: "digital_write", fields: { PIN: pin, STATE: state } })];
            break;
          }
          case "analogWrite": {
            const pin = resolvePin(a[0], PWM_PINS);
            if (pin && a.length === 2) return [count({ type: "analog_write", fields: { PIN: pin }, inputs: { VALUE: { block: expr(a[1]) } } })];
            break;
          }
          case "delay":
            if (a.length === 1) return [count({ type: "arduino_delay", inputs: { MS: { block: expr(a[0]) } } })];
            break;
          case "Serial.begin":
            if (a.length === 1 && a[0].k === "num" && BAUDS.includes(a[0].v)) return [count({ type: "serial_begin", fields: { BAUD: a[0].v } })];
            break;
          case "Serial.print":
          case "Serial.println":
            if (a.length <= 1) {
              const value = a.length ? expr(a[0]) : count({ type: "text", fields: { TEXT: "" } });
              if (!a.length && name === "Serial.print") break;
              return [count({ type: "serial_print", fields: { NEWLINE: name === "Serial.println" ? "TRUE" : "FALSE" }, inputs: { VALUE: { block: value } } })];
            }
            break;
          default:
            if (name && functions.has(name) && functions.get(name).kind === "void" && a.length === functions.get(name).params.length) {
              const inputs = {};
              a.forEach((x, i) => { inputs["ARG" + i] = { block: expr(x) }; });
              return [count({ type: "procedures_callnoreturn", extraState: { name, params: functions.get(name).params }, inputs })];
            }
        }
      }
      return [rawStmt(st.s, st.e)];
    }

    // Plain "int count = 0;" globals become blocks variables (global ints),
    // set at the start of setup().
    for (const it of items) {
      if (it.k !== "global" || !it.decl || droppedGlobals.has(it) || it.decl.type.trim() !== "int") continue;
      const ds = it.decl.decls;
      if (!ds.every((d) => !d.isArray && !d.isCtor && !d.isList && (!d.init || intOf(d.init) !== null))) continue;
      droppedGlobals.add(it);
      setupPrepend.unshift(...ds.filter((d) => d.init).map((d) => () => setVar(d.name, number(intOf(d.init)))));
    }

    // ---- pass 2: build ----
    const globalsExtra = []; // declarations added for non-int locals
    const globalsBlocks = [];
    const topBlocks = [];
    let setupBlock = null;
    let loopBlock = null;
    let prevEnd = 0;
    const leading = (s) => {
      // Comments between the previous item and this one.
      const lines = src.slice(prevEnd, s).split("\n").map((l) => l.trim()).filter((l) => l && !/^\/\/\s*Generated from Blocks/.test(l));
      comments.filter((c) => c.s >= prevEnd && c.e <= s).forEach((c) => usedComments.add(c));
      return lines;
    };
    const codeLines = (lines) => lines.map((l) => count({ type: "arduino_code", fields: { CODE: l } }));

    for (const it of items) {
      if (droppedGlobals.has(it)) {
        // an object/array that an extension block now declares itself
        globalsBlocks.push(...codeLines(leading(it.s)));
        comments.filter((c) => c.s >= it.s && c.e <= it.e).forEach((c) => usedComments.add(c));
        prevEnd = it.e;
        continue;
      }
      if (it.k === "function" && it.bodyOk && (it.name === "setup" || it.name === "loop") && it.params.length === 0) {
        const note = leading(it.s).filter((l) => /^(\/\/|\/\*|\*)/.test(l)).map((l) => l.replace(/^\/\/\s?|^\/\*+\s?|\*+\/$|^\*\s?/g, "")).join("\n").trim();
        const inner = statements(it.body.body, { loop: false }, it.body.s);
        if (it.name === "setup") inner.unshift(...setupPrepend.map((make) => make()));
        const d = chain(inner);
        const hat = count({ type: it.name === "setup" ? "arduino_setup" : "arduino_loop", inputs: d ? { DO: { block: d } } : {} });
        if (note) hat.icons = { comment: { text: note, pinned: false, height: 80, width: 220 } };
        if (it.name === "setup") setupBlock = hat; else loopBlock = hat;
      } else if (it.k === "function" && it.bodyOk && functions.has(it.name)) {
        const fn = functions.get(it.name);
        const note = leading(it.s).filter((l) => /^(\/\/|\/\*|\*)/.test(l)).map((l) => l.replace(/^\/\/\s?|^\/\*+\s?|\*+\/$|^\*\s?/g, "")).join("\n").trim();
        fn.params.forEach((p) => addVar(p, "int"));
        let list = it.body.body.slice();
        let ret = null;
        if (fn.kind === "int" && list.length && list[list.length - 1].k === "return" && list[list.length - 1].expr) ret = list.pop().expr;
        const d = chain(statements(list, { loop: false }, it.body.s));
        const block = count({
          type: fn.kind === "int" ? "procedures_defreturn" : "procedures_defnoreturn",
          fields: { NAME: it.name },
          extraState: fn.params.length ? { params: fn.params.map((p) => ({ name: p, id: vars.get(p).id })) } : undefined,
          inputs: { ...(d ? { STACK: { block: d } } : {}), ...(ret ? { RETURN: { block: expr(ret) } } : {}) },
        });
        if (note) block.icons = { comment: { text: note, pinned: false, height: 80, width: 220 } };
        topBlocks.push(block);
      } else if (it.k === "function" && it.bodyOk) {
        // Other functions (float/long/String… or non-int parameters): the
        // header stays as text, the body still becomes blocks.
        globalsBlocks.push(...codeLines(leading(it.s)));
        it.params.forEach((p) => { if (p.name && isScalarType(p.type) && !/[*&]/.test(p.type) && !p.isArray) addVar(p.name, stripQualifiers(p.type)); });
        globalsBlocks.push(wrap(text(it.s, it.headE) + " {", "}", statements(it.body.body, { loop: false }, it.body.s)));
      } else {
        // #include, #define, global variables, objects, arrays, structs…
        globalsBlocks.push(...codeLines(leading(it.s)));
        globalsBlocks.push(...codeLines(src.slice(it.s, it.e).split("\n").map((l) => l.trimEnd()).filter((l) => l.trim())));
        comments.filter((c) => c.s >= it.s && c.e <= it.e).forEach((c) => usedComments.add(c));
      }
      prevEnd = it.e;
    }
    // Declarations needed by non-int locals go right after the #includes.
    if (globalsExtra.length) {
      const extra = codeLines([...new Set(globalsExtra)].filter((l) => !globalsBlocks.some((b) => b.fields && b.fields.CODE === l)));
      let at = 0;
      while (at < globalsBlocks.length && globalsBlocks[at].type === "arduino_code" && /^\s*(#|\/\/|\/\*|\*)/.test(globalsBlocks[at].fields.CODE)) at++;
      globalsBlocks.splice(at, 0, ...extra);
    }

    // #include lines an extension block adds by itself.
    const EXT_INCLUDES = [
      [/^servo_/, ["Servo.h"]], [/^lcd_|^lcd2004_(setup|print|clear)$/, ["LiquidCrystal.h"]], [/_i2c_/, ["Wire.h", "LiquidCrystal_I2C.h"]],
      [/^neopixel_/, ["Adafruit_NeoPixel.h"]], [/^stepper_/, ["Stepper.h"]], [/^ssd1306_/, ["Adafruit_GFX.h", "Adafruit_SSD1306.h"]],
      [/^ili9341_/, ["Adafruit_GFX.h", "Adafruit_ILI9341.h"]], [/^hx711_/, ["HX711.h"]], [/^ds1307_/, ["RTClib.h"]],
      [/^mpu6050_/, ["Adafruit_MPU6050.h", "Adafruit_Sensor.h"]], [/^ir_/, ["IRremote.hpp"]], [/^sd_begin$/, ["SD.h"]], [/^keypad_/, ["Keypad.h"]],
    ];
    const autoIncludes = new Set();
    for (const t of usedTypes) for (const [re, files] of EXT_INCLUDES) if (re.test(t)) files.forEach((x) => autoIncludes.add("#include<" + x + ">"));
    for (let i = globalsBlocks.length - 1; i >= 0; i--) {
      const b = globalsBlocks[i];
      if (b.type === "arduino_code" && autoIncludes.has(b.fields.CODE.replace(/\s+/g, ""))) globalsBlocks.splice(i, 1);
    }

    if (!setupBlock) {
      const d = chain(setupPrepend.map((make) => make()));
      setupBlock = count({ type: "arduino_setup", inputs: d ? { DO: { block: d } } : {} });
    }
    if (!loopBlock) loopBlock = count({ type: "arduino_loop" });
    const blocks = [];
    let y = 20;
    if (globalsBlocks.length) {
      const d = chain(globalsBlocks);
      blocks.push(count({ type: "arduino_globals", x: 20, y, inputs: { DO: { block: d } } }));
      y += 40 + globalsBlocks.length * 30;
    }
    setupBlock.x = 20; setupBlock.y = y; blocks.push(setupBlock);
    loopBlock.x = 20; loopBlock.y = y + 200; blocks.push(loopBlock);
    topBlocks.forEach((b, i) => { b.x = 620; b.y = 20 + i * 220; blocks.push(b); });

    const workspace = {
      blocks: { languageVersion: 0, blocks },
      variables: [...vars.entries()].map(([name, v]) => ({ name, id: v.id })),
    };
    return { workspace, stats: { blocks: stats.blocks, code: stats.code }, types: [...usedTypes] };
  }

  function chain(list) {
    if (!list.length) return null;
    for (let i = 0; i < list.length - 1; i++) {
      let last = list[i];
      while (last.next) last = last.next.block;
      last.next = { block: list[i + 1] };
    }
    return list[0];
  }

  const api = { convert, tokenize, ParseError };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.ArduinoTextToBlocks = api;
})(typeof window !== "undefined" ? window : globalThis);
