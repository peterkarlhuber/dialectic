// Safe Markdown rendering (F-055): raw HTML disabled, only http(s)/mailto links, KaTeX math (trust off),
// then DOMPurify as defence in depth. Agent and report text is untrusted.
import MarkdownIt from 'markdown-it';
import katex from 'katex';
import DOMPurify from 'dompurify';

const md = new MarkdownIt({ html: false, linkify: true, typographer: false, breaks: false });
md.validateLink = (url: string) => /^(https?:|mailto:|#)/i.test(url.trim());

function renderMath(src: string, display: boolean): string {
  try { return katex.renderToString(src, { displayMode: display, throwOnError: false, trust: false, strict: 'ignore', maxSize: 50, maxExpand: 500, output: 'htmlAndMathml' }); }
  catch { return `<code class="math-error" title="formula could not be rendered">${md.utils.escapeHtml(src)}</code>`; }
}

// $$…$$ blocks and $…$ / \(...\) inline math.
md.block.ruler.before('fence', 'math_block', (state, start, end, silent) => {
  const pos = state.bMarks[start]! + state.tShift[start]!; const max = state.eMarks[start]!;
  if (state.src.slice(pos, pos + 2) !== '$$') return false;
  let line = start; let content = state.src.slice(pos + 2, max);
  let found = content.trimEnd().endsWith('$$') && content.trim().length > 2;
  if (found) content = content.trimEnd().slice(0, -2);
  else {
    const lines: string[] = [content];
    while (++line < end) {
      const l = state.src.slice(state.bMarks[line]! + state.tShift[line]!, state.eMarks[line]!);
      if (l.trimEnd().endsWith('$$')) { lines.push(l.trimEnd().slice(0, -2)); found = true; break; }
      lines.push(l);
    }
    content = lines.join('\n');
  }
  if (!found) return false;
  if (silent) return true;
  const tok = state.push('math_block', 'div', 0); tok.content = content; tok.map = [start, line + 1];
  state.line = line + 1; return true;
}, { alt: ['paragraph', 'reference', 'blockquote', 'list'] });
md.inline.ruler.after('escape', 'math_inline', (state, silent) => {
  const s = state.src; const p = state.pos;
  let open = '', close = '';
  if (s.startsWith('$$', p)) { // inline $$…$$ → display math
    const e = s.indexOf('$$', p + 2); if (e <= p + 2) return false;
    if (!silent) { const t = state.push('math_inline_display', 'div', 0); t.content = s.slice(p + 2, e); }
    state.pos = e + 2; return true;
  }
  if (s[p] === '$' && s[p + 1] !== '$') { open = '$'; close = '$'; } else if (s.startsWith('\\(', p)) { open = '\\('; close = '\\)'; } else return false;
  const startC = p + open.length; const endC = s.indexOf(close, startC);
  if (endC < 0 || endC === startC) return false;
  const content = s.slice(startC, endC);
  if (open === '$' && (/^\s|\s$/.test(content) || /^\d/.test(s.slice(endC + 1, endC + 2)))) return false; // avoid "$5 and $6"
  if (!silent) { const t = state.push('math_inline', 'span', 0); t.content = content; }
  state.pos = endC + close.length; return true;
});
md.renderer.rules.math_block = (tokens, i) => `<div class="math">${renderMath(tokens[i]!.content, true)}</div>`;
md.renderer.rules.math_inline = (tokens, i) => renderMath(tokens[i]!.content, false);
md.renderer.rules.math_inline_display = (tokens, i) => `<span class="math math-display">${renderMath(tokens[i]!.content, true)}</span>`;
const defaultLink = md.renderer.rules.link_open ?? ((t, i, o, _e, self) => self.renderToken(t, i, o));
md.renderer.rules.link_open = (tokens, i, o, e, self) => { tokens[i]!.attrSet('rel', 'noopener noreferrer nofollow'); tokens[i]!.attrSet('target', '_blank'); return defaultLink(tokens, i, o, e, self); };

export function renderMarkdown(src: string): string {
  return DOMPurify.sanitize(md.render(src ?? ''), { USE_PROFILES: { html: true, mathMl: true, svg: true }, ADD_ATTR: ['target'], FORBID_TAGS: ['style', 'form', 'input', 'iframe', 'object', 'embed'] });
}
