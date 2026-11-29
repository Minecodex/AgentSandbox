// Deterministic browser fixture. Its only mutable state is a virtual directory and a string map.
interface State { cwd: string; env: Record<string, string> }
const name = /^[A-Za-z_][A-Za-z0-9_]*$/;
// Bound the browser fixture's temporary strings and persisted environment independently of trace capture.
const maxCharacters = 1024 * 1024;

export function absoluteDirectory(value: unknown): value is string {
  return typeof value === "string" && value.length <= maxCharacters &&
    value.startsWith("/") && !/[\0\r\n]/.test(value);
}
function resolveDirectory(cwd: string, path: string): string {
  const parts: string[] = [];
  for (const segment of (path.startsWith("/") ? path : cwd + "/" + path).split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") parts.pop();
    else parts.push(segment);
  }
  return "/" + parts.join("/");
}

export function shellFixture(initial: State, command: string, directory?: string) {
  let cwd = resolveDirectory(initial.cwd, directory ?? initial.cwd);
  const env = new Map(Object.entries(initial.env));
  const output: string[] = [];
  let expanded = command.length, outputLength = 0;
  function appendOutput(value: string) {
    outputLength += value.length + 1;
    if (outputLength > maxCharacters) return false;
    output.push(value);
    return true;
  }
  const failure = () => ({
    stdout: [...output, "离线 Shell 不支持此命令或语法 / Unsupported offline shell command or syntax"].join("\n"),
    exitCode: 127, next: initial,
  });
  let words: string[] = [], word = "", hasWord = false, quote = "";
  if (expanded > maxCharacters) return failure();
  function endWord() {
    if (hasWord) words.push(word);
    word = "";
    hasWord = false;
  }
  function execute(): boolean {
    endWord();
    const [op, ...args] = words;
    words = [];
    if (op === undefined) return true;
    switch (op) {
      case "echo":
        return appendOutput(args.join(" "));
      case "pwd":
        if (args.length) return false;
        return appendOutput(cwd);
      case "cd":
        if (args.length !== 1 || !args[0] || args[0].startsWith("-") || /[\0\r\n]/.test(args[0])) return false;
        cwd = resolveDirectory(cwd, args[0]);
        return true;
      case "unset":
        if (!args.length || !args.every(arg => name.test(arg))) return false;
        for (const arg of args) env.delete(arg);
        return true;
      case "export":
        if (!args.length) return false;
        for (const arg of args) {
          const split = arg.indexOf("="), key = arg.slice(0, split);
          if (split < 1 || !name.test(key)) return false;
          env.set(key, arg.slice(split + 1));
        }
        return true;
      default:
        return false;
    }
  }
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (c === "\0") return failure();
    if (!quote && (c === ";" || c === "\n")) {
      if (c === ";" && !hasWord && !words.length) return failure();
      if (!execute()) return failure();
    } else if (!quote && /\s/.test(c)) {
      endWord();
    } else if (!quote && (c === "'" || c === '"')) {
      quote = c;
      hasWord = true;
    } else if (quote && c === quote) {
      quote = "";
    } else if (quote !== "'" && c === "\\") {
      const escaped = command[++i];
      if (escaped === undefined) return failure();
      if (escaped === "\n") continue;
      word += quote === '"' && !['"', "\\", "$", "\x60"].includes(escaped) ? "\\" + escaped : escaped;
      hasWord = true;
    } else if (quote !== "'" && c === "$") {
      const braced = command[i + 1] === "{";
      const suffix = command.slice(i + (braced ? 2 : 1));
      const match = /^[A-Za-z_][A-Za-z0-9_]*/.exec(suffix);
      if (!match || (braced && suffix[match[0].length] !== "}")) return failure();
      const value = match[0] === "PWD" ? cwd : env.get(match[0]) ?? "";
      // Unquoted expansions that require field splitting or globbing are outside this fixture.
      if (!quote && (!value || /[\s*?\[\]]/.test(value))) return failure();
      expanded += value.length;
      if (expanded > maxCharacters) return failure();
      word += value;
      hasWord = true;
      i += match[0].length + (braced ? 2 : 0);
    } else {
      if ((!quote && /[|&<>()*?\[\]{}~#]/.test(c)) || (quote !== "'" && c === "\x60")) return failure();
      word += c;
      hasWord = true;
    }
  }
  if (quote || !execute()) return failure();
  let retained = cwd.length;
  for (const [key, value] of env) retained += key.length + value.length;
  if (retained > maxCharacters) return failure();
  return { stdout: output.join("\n"), exitCode: 0, next: { cwd, env: Object.fromEntries(env) } };
}
