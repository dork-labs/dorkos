/**
 * How Codex reads a glob key on macOS: a port of `seatbelt_regex_for_glob`
 * (codex-rs 0.180, `sandboxing/src/seatbelt.rs`), so a test can ask what a
 * rendered list covers without starting Codex.
 */
const escaped = (char: string) => char.replace(/[\\.+*?()|[\]{}^$#&\-~]/g, '\\$&');
const isPlainName = (name: string) => !['', '.', '..'].includes(name) && !/[*?[\]{}\\]/.test(name);

/** The pattern Codex writes for a glob key. */
export function seatbeltPattern(key: string): string {
  let out = '^';
  let sawGlob = false;
  let depth = 0;
  for (let i = 0; i < key.length; i++) {
    const char = key[i]!;
    if (char === '*') {
      sawGlob = true;
      if (key[i + 1] !== '*') out += '[^/]*';
      else if (key[i + 2] === '/') {
        out += '(.*/)?';
        i += 2;
      } else {
        out += '.*';
        i += 1;
      }
    } else if (char === '?') {
      sawGlob = true;
      out += '[^/]';
    } else if (char === '{') {
      sawGlob = true;
      depth += 1;
      out += '(';
    } else if (char === '}' && depth > 0) {
      depth -= 1;
      out += ')';
    } else if (char === ',' && depth > 0) out += '|';
    else if (char === '[') {
      sawGlob = true;
      const end = key.indexOf(']', i + 1);
      const inner = key.slice(i + 1, end);
      const first = inner[0] === '!' ? '^' : inner[0] === '^' ? '\\^' : inner[0];
      out += `[${first}${inner.slice(1).replaceAll('\\', '\\\\')}]`;
      i = end;
    } else if (char === ']') {
      sawGlob = true;
      out += '\\]';
    } else out += escaped(char);
  }
  if (!sawGlob || isPlainName(key.slice(key.lastIndexOf('/') + 1))) out += '(/.*)?';
  return `${out}$`;
}

/** Whether any of the glob keys covers a path. */
export function coveredBy(keys: readonly string[]): (file: string) => boolean {
  const patterns = keys.map((key) => new RegExp(seatbeltPattern(key)));
  return (file) => patterns.some((pattern) => pattern.test(file));
}

/** One key for each name in a key's `{a,b}` choices. */
function eachChoice(key: string): string[] {
  let open = -1;
  let inClass = false;
  const cuts: number[] = [];
  for (let i = 0; i < key.length; i++) {
    const char = key[i];
    if (inClass) inClass = char !== ']';
    else if (char === '[') inClass = true;
    else if (char === '{') {
      open = i;
      cuts.length = 0;
    } else if (char === ',' && open >= 0) cuts.push(i);
    else if (char === '}' && open >= 0) {
      const edges = [open, ...cuts, i];
      return edges
        .slice(1)
        .map((edge, n) => key.slice(0, open) + key.slice(edges[n]! + 1, edge) + key.slice(i + 1))
        .flatMap(eachChoice);
    }
  }
  return [key];
}

/**
 * A rendered `filesystem` table with every shortened key spelled out again:
 * one key per choice, and a pattern for one path also as that plain path. So
 * a test can look a rule up by path on every platform.
 */
export function spelledOut(table: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, access] of Object.entries(table)) {
    if (typeof access !== 'string') {
      out[key] = access;
      continue;
    }
    for (const one of eachChoice(key)) {
      out[one] = access;
      const plain = one.replace(/\[(.)\]/g, '$1');
      if (plain !== one && !/[*?]/.test(one)) out[plain] = access;
    }
  }
  return out;
}

/** The one profile a load's config carries, {@link spelledOut}. */
export function renderedFiles(config: Record<string, unknown>): Record<string, string> {
  const profiles = config.permissions as Record<string, { filesystem: Record<string, string> }>;
  return spelledOut(Object.values(profiles)[0]!.filesystem);
}
