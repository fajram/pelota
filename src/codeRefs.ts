// Match whole project paths only. Keep surrounding punctuation and Markdown intact.
export function codeRefs(text: string) {
  const refs: { start: number; value: string; file: string; line?: number }[] = []
  const token = /(?:^|[\s([{"'])(?:`([^`\n]+)`|([\w.@+/-]+(?::\d+)?))(?=$|[\s)\]},"'!?;]|[.:](?=\s|$))/gu
  for (const match of text.matchAll(token)) {
    const value = match[1] ?? match[2]!.replace(/\.$/, '')
    const parts = /^(?:\.\/)?((?:[\w.@+ -]+\/)*[\w.@+ -]+\.[a-zA-Z][\w-]*)(?::([1-9]\d{0,7}))?$/.exec(value)
    if (!parts) continue
    const [, file, line] = parts
    if (!file || file.split('/').some((p) => p === '..' || p === '.')) continue
    if (!line && !file.includes('/') && !/\.(?:[cm]?[jt]sx?|css|scss|html|json|md|py|rs|go|swift|rb|java|kt|vue|svelte|sh|sql|ya?ml|toml|cpp|h|c)$/i.test(file)) continue
    refs.push({ start: match.index + match[0].indexOf(value), value, file, line: line ? Number(line) : undefined })
  }
  return refs
}

export const codeReferenceGuide =
  'When a code link clarifies an implementation decision, include one verified project-relative file and line (src/app.ts:42) on that post-it. Use backticks for paths with spaces. Never create a post-it just for a link.'

// Match board filenames literally, including spaces. Prefer the longest match
// over a shorter filename or a code link starting inside it.
export function postItRefs(text: string, files: { name: string; id: string }[]) {
  const refs: { start: number; value: string; card?: string }[] = []
  for (const { name, id } of files) {
    if (!name) continue
    for (let start = text.indexOf(name); start >= 0; start = text.indexOf(name, start + name.length)) {
      if (start && !/[\s([{"'“‘`]/u.test(text[start - 1]!)) continue
      if (!/^(?:$|[\s)\]},"'”’`!?;]|[.:](?=\s|$))/u.test(text.slice(start + name.length))) continue
      refs.push({ start, value: name, card: id })
    }
  }
  refs.push(...codeRefs(text))
  refs.sort((a, b) => a.start - b.start || b.value.length - a.value.length)
  let end = 0
  return refs.filter(({ start, value }) => {
    if (start < end) return false
    end = start + value.length
    return true
  })
}
