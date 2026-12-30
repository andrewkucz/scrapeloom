/** The text around the first match, with the match marked. */
export function Match({ text, query }: { text: string; query: string }) {
  const needle = query.trim().replace(/\s+/g, " ").toLowerCase();
  const i = text.toLowerCase().indexOf(needle);
  if (i === -1) return <span className="hit-text">{text.slice(0, 100)}</span>;
  const from = Math.max(0, i - 30);
  return (
    <span className="hit-text">
      {from > 0 && "…"}
      {text.slice(from, i)}
      <mark>{text.slice(i, i + needle.length)}</mark>
      {text.slice(i + needle.length, i + needle.length + 80)}
    </span>
  );
}
