/** Every distinct web link in a piece of text, such as a shared post. */
export function extractLinks(text: string): string[] {
  const matches = text.match(/https?:\/\/[^\s"'<>]+/gi) ?? [];
  return [...new Set(matches.map((link) => link.replace(/[),.;]+$/, '')))];
}
