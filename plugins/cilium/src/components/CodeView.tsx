import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import type { Lines } from '@spechtlabs/backstage-plugin-cilium-common';

type Token = { text: string; className?: string };

const REF =
  /^(component|resource|api|cilium|system|group|user):[\w.-]+\/[\w.-]+$/;

/** A YAML scalar after a key or a list dash. */
function scalar(text: string): Token[] {
  const out: Token[] = [];
  // A comment after the value: ` # …`, outside quotes.
  let value = text;
  let comment = '';
  if (!/^["']/.test(text)) {
    const at = text.search(/\s#/);
    if (at >= 0) {
      value = text.slice(0, at);
      comment = text.slice(at);
    }
  }
  const trimmed = value.trim();
  let className: string | undefined;
  if (/^(".*"|'.*')$/.test(trimmed)) className = 'cl-t-string';
  else if (/^-?\d+(\.\d+)?$/.test(trimmed)) className = 'cl-t-number';
  else if (/^(true|false|null|~)$/.test(trimmed)) className = 'cl-t-literal';
  else if (/^(\{\}|\[\])$/.test(trimmed)) className = 'cl-t-punct';
  else if (REF.test(trimmed)) className = 'cl-t-ref';
  if (value) out.push({ text: value, className });
  if (comment) out.push({ text: comment, className: 'cl-t-comment' });
  return out;
}

/** YAML, one line at a time: what the rendered manifests use. */
export function tokenize(line: string): Token[] {
  if (/^\s*#/.test(line)) return [{ text: line, className: 'cl-t-comment' }];
  if (/^---\s*$/.test(line)) return [{ text: line, className: 'cl-t-doc' }];
  const tokens: Token[] = [];
  const indent = /^\s*/.exec(line)![0];
  if (indent) tokens.push({ text: indent });
  let rest = line.slice(indent.length);
  while (rest.startsWith('- ') || rest === '-') {
    tokens.push({ text: rest.slice(0, 2), className: 'cl-t-punct' });
    rest = rest.slice(2);
  }
  const key = /^("[^"]*"|'[^']*'|[^\s"'#][^:#]*?):(?=\s|$)/.exec(rest);
  if (key) {
    tokens.push({ text: key[1], className: 'cl-t-key' });
    tokens.push({ text: ':', className: 'cl-t-punct' });
    rest = rest.slice(key[0].length);
    const space = /^\s*/.exec(rest)![0];
    if (space) tokens.push({ text: space });
    rest = rest.slice(space.length);
  }
  if (rest) tokens.push(...scalar(rest));
  return tokens;
}

const inside = (n: number, ranges: Lines[]) =>
  ranges.some(([from, to]) => n >= from && n <= to);

/**
 * YAML with line numbers. `highlight` marks lines; the first marked line is
 * scrolled into view.
 */
export function CodeView(props: {
  text: string;
  highlight?: Lines[];
  /** The first line's number, for an excerpt. */
  start?: number;
  /** Where a line number links to. */
  lineHref?: (line: number) => string;
  size?: 'full' | 'short';
  label?: string;
}) {
  const container = useRef<HTMLDivElement>(null);
  const start = props.start ?? 1;
  const highlight = useMemo(() => props.highlight ?? [], [props.highlight]);
  const lines = useMemo(
    () => props.text.replace(/\n$/, '').split('\n').map(tokenize),
    [props.text],
  );

  useEffect(() => {
    const first = highlight[0]?.[0];
    const box = container.current;
    if (!first || !box) return;
    const element = box.querySelector<HTMLElement>(`[data-line="${first}"]`);
    if (!element) return;
    // Scroll the code box only, not the page; not in jsdom.
    box.scrollTo?.({ top: Math.max(0, element.offsetTop - 60) });
  }, [highlight]);

  return (
    <div
      ref={container}
      className={`cl-code${props.size === 'full' ? ' cl-code-scroll' : ''}${
        props.size === 'short' ? ' cl-code-short' : ''
      }`}
      role="region"
      aria-label={props.label ?? 'Rendered file'}
      // It scrolls: the keyboard needs to reach it.
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
      tabIndex={0}
      style={{ position: 'relative' }}
    >
      <div className="cl-code-inner">
        {lines.map((tokens, i) => {
          const n = start + i;
          const number: ReactNode = props.lineHref ? (
            <a className="cl-code-number" href={props.lineHref(n)}>
              {n}
            </a>
          ) : (
            <span className="cl-code-number">{n}</span>
          );
          return (
            <div
              key={n}
              data-line={n}
              className={`cl-code-line${
                inside(n, highlight) ? ' cl-code-line-on' : ''
              }`}
            >
              {number}
              <span className="cl-code-text">
                {tokens.map((t, j) =>
                  t.className ? (
                    <span key={j} className={t.className}>
                      {t.text}
                    </span>
                  ) : (
                    t.text
                  ),
                )}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** The lines of `range`. */
export function excerpt(text: string, range: Lines) {
  const all = text.split('\n');
  const from = Math.max(1, range[0]);
  const to = Math.min(all.length, range[1]);
  return { start: from, text: all.slice(from - 1, to).join('\n') };
}

export function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/yaml' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}
