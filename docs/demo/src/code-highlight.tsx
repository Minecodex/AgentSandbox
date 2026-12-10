export function colored(line: string) {
  return line
    .split(
      /("(?:[^"\\]|\\.)*"|'[^']*'|\b(?:let|const|await|return|if|err|nil|new|async|true|false)\b|\b\d+\b)/g,
    )
    .map((part, i) => {
      const cls = /^["']/.test(part)
        ? "str"
        : /^\d+$/.test(part)
          ? "num"
          : /^(let|const|await|return|if|err|nil|new|async|true|false)$/.test(part)
            ? "kw"
            : "";
      return (
        <span className={cls} key={i}>
          {part}
        </span>
      );
    });
}
