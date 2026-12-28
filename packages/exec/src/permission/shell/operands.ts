import type { SyntaxNode } from './parser.js';

// Whether the host can say what an operand expands to. Decided on the PARSE TREE, not on argv text, so
// quoting is visible: a single-quoted string and a double-quoted string without an expansion are
// resolved, an unquoted word that holds a glob character is not, and neither is any expansion other
// than exactly `$HOME` or `${HOME}` (the one the host resolves). A host-built argument that carries a
// bracketed filter graph in single quotes is therefore not flagged.

const EXPANSION_KINDS: ReadonlySet<string> = new Set(['simple_expansion', 'expansion']);
const EXACT_HOME = /^(\$HOME|\$\{HOME\})$/;
const GLOB_CHAR = /[*?[]/;
// A brace expansion: a comma list or a range between braces (`{a,b}`, `{1..3}`); a lone `{}` is literal.
// A comma counts between the first `{` and the last `}`, because bash takes `{a,{}}` and even `{},}` for lists;
// a range counts inside one pair, so `HEAD@{1}..HEAD@{0}` is none. One pass each, linear in a run of commas.
export function hasBraceExpansion(text: string): boolean {
  const first = text.indexOf('{');
  const last = text.lastIndexOf('}');
  if (first === -1 || last < first) return false;
  if (text.slice(first, last).includes(',')) return true;
  let open = -1;
  for (let i = first; i <= last; i++) {
    if (text[i] === '{') open = i;
    else if (text[i] === '}') {
      if (open !== -1 && text.slice(open, i).includes('..')) return true;
      open = -1;
    }
  }
  return false;
}

const kidsOf = (node: SyntaxNode): SyntaxNode[] =>
  node.namedChildren.filter((child): child is SyntaxNode => child !== null);

const withoutEscapes = (text: string): string => text.replace(/\\./g, '');

const QUOTED_OR_EXPANSION: ReadonlySet<string> = new Set(['string', 'raw_string', 'expansion']);

// The text of a concatenation as the shell would see its braces: quoted pieces and `${...}` collapse to a
// placeholder, because a comma or brace of theirs makes no list.
function braceSkeleton(node: SyntaxNode): string {
  return kidsOf(node)
    .map((kid) => (QUOTED_OR_EXPANSION.has(kid.type) ? 'Q' : withoutEscapes(kid.text)))
    .join('');
}

// An unquoted glob character or brace expansion anywhere in the node. Used on its own for the
// command-name position, where an expansion is refused by a separate rule.
export function hasUnquotedGlobOrBrace(node: SyntaxNode): boolean {
  switch (node.type) {
    case 'word':
      return (
        GLOB_CHAR.test(withoutEscapes(node.text)) || hasBraceExpansion(withoutEscapes(node.text))
      );
    case 'concatenation':
      return kidsOf(node).some(hasUnquotedGlobOrBrace) || hasBraceExpansion(braceSkeleton(node));
    case 'command_name':
      return kidsOf(node).some(hasUnquotedGlobOrBrace);
    default:
      return false;
  }
}

// `scoped` is true inside the scope of an assignment, where `HOME` may have been reassigned and the
// exact-`$HOME` exemption no longer holds.
export function isUnresolved(node: SyntaxNode, scoped: boolean): boolean {
  if (EXPANSION_KINDS.has(node.type)) return scoped || !EXACT_HOME.test(node.text);
  switch (node.type) {
    case 'word':
      return hasUnquotedGlobOrBrace(node);
    case 'concatenation':
      return (
        kidsOf(node).some((kid) => isUnresolved(kid, scoped)) ||
        hasBraceExpansion(braceSkeleton(node))
      );
    case 'string':
      return kidsOf(node).some((kid) => EXPANSION_KINDS.has(kid.type) && isUnresolved(kid, scoped));
    default:
      return false;
  }
}

// The same test on argv TEXT, for a root that did not come from a tree (the exec-time re-gate builds
// roots with literal argv and the floor must give the same answer for rm). An expansion that is not
// exactly `$HOME` or `${HOME}`, or a brace expansion, is unresolved.
export function textIsUnresolved(token: string): boolean {
  const withoutHome = token.replace(/\$\{HOME\}|\$HOME(?![A-Za-z0-9_])/g, '');
  return withoutHome.includes('$') || withoutHome.includes('`') || hasBraceExpansion(token);
}

// A relative operand with a `..` component: with no working directory the floor cannot resolve it, so
// the root that holds one is opaque. An operand anchored at `~`, `$HOME` or `/` is resolved lexically
// by the floor instead.
export function isRelativeDotDot(token: string): boolean {
  if (ANCHORED.test(token)) return false;
  return token.split('/').includes('..');
}

const ANCHORED = /^(~|\$HOME|\$\{HOME\}|\/)/;

// Whether a command's argv names a path by a relative operand: one with no `~`, `$HOME` or `/` anchor. An
// option token (`-rf`) is not an operand, except after `--`. With a working directory the host does not
// model (after a `cd`, or under a wrapper option that sets the directory or the root), such an operand
// names a place the host cannot see.
export function hasRelativeOperand(argv: readonly string[]): boolean {
  let options = true;
  for (const token of argv.slice(1)) {
    if (options && token === '--') {
      options = false;
      continue;
    }
    if (options && token.startsWith('-')) continue;
    if (!ANCHORED.test(token)) return true;
  }
  return false;
}
