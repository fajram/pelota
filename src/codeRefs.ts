// Match whole project paths only. Keep surrounding punctuation and Markdown intact.
export function codeRefs(text: string) {
  const refs: { start: number; value: string; file: string; line?: number }[] = []
  const token = /(?:^|[\s([{"'])(?:`([^`\n]+)`|([\w.@+/-]+(?::\d+)?))(?=$|[\s)\]},"'!?;]|[.:](?=\s|$))/gu
  for (const match of text.matchAll(token)) {
    const value = match[1] ?? match[2]!.replace(/\.$/, '')
    // Quoted editor references also cover extensionless files and routes like [id]/page.tsx.
    const quoted = match[1] && /^(?:\.\/)?([^:\\\r\n]+):([1-9]\d{0,7})$/.exec(value)
    const parts = quoted || /^(?:\.\/)?((?:[\w.@+ -]+\/)*[\w.@+ -]+\.[a-zA-Z][\w-]*)(?::([1-9]\d{0,7}))?$/.exec(value)
    if (!parts) continue
    const [, file, line] = parts
    if (!file || file.split('/').some((p) => !p || p === '..' || p === '.')) continue
    if (!line && !file.includes('/') && !/\.(?:[cm]?[jt]sx?|css|scss|html|json|md|py|rs|go|swift|rb|java|kt|vue|svelte|sh|sql|ya?ml|toml|cpp|h|c)$/i.test(file)) continue
    refs.push({ start: match.index + match[0].indexOf(value), value, file, line: line ? Number(line) : undefined })
  }
  return refs
}

export const codeReferenceGuide =
  'When a code link clarifies an implementation decision, include one verified project-relative file and line (src/app.ts:42) on that post-it. Use backticks for paths with spaces. Never create a post-it just for a link.'

export type NoteRef = {
  start: number
  value: string
  label?: string
  url?: string
  github?: 'pull' | 'issues'
  card?: string
  file?: string
  line?: number
}

export function webUrl(value: string) {
  return /^https?:\/\/[^\s]+$/i.test(value) && URL.canParse(value)
}

// Notes live in pelota/notes/. Picker links use paths relative to that folder.
// Also accept the same project-root paths as bare references.
function markdownFile(target: string) {
  try {
    const path = decodeURIComponent(target)
    const file = path.startsWith('../../') ? path.slice(6) : path.startsWith('../') ? 'pelota/' + path.slice(3) : path.replace(/^\.\//, '')
    if (!file || /[:\\\0]/.test(file) || file.split('/').some(p => !p || p === '..' || p === '.')) return
    return file
  } catch {
    return
  }
}

export function markdownLink(label: string, target: string) {
  return '[' + label.replace(/[\\[\]]/g, '\\$&') + '](' + target.replace(/\(/g, '%28').replace(/\)/g, '%29') + ')'
}

// Explicit links own their entire span, including labels that look like filenames.
export function postItRefs(text: string, files: { name: string; id: string }[] = []) {
  const refs: NoteRef[] = []
  const markdown = /\[((?:\\.|[^\]\\\n])+)\]\(((?:[^\s()]|\([^()\s]*\))+)\)/gu
  for (const match of text.matchAll(markdown)) {
    const target = match[2]!
    const label = match[1]!.replace(/\\([\\[\]])/g, '$1')
    const ref = { start: match.index, value: match[0], label }
    refs.push(webUrl(target) ? { ...ref, url: target } : { ...ref, file: markdownFile(target) })
  }
  for (const match of text.matchAll(/(?:^|[\s([{"'“‘`<])(https?:\/\/[^\s<>"'”’`]+)/giu)) {
    let value = match[1]!.replace(/[.,;:!?\]}]+$/, '')
    if (!value.includes('(')) value = value.replace(/\)+$/, '')
    if (!webUrl(value)) continue
    const ref: NoteRef = { start: match.index + match[0].indexOf(value), value, url: value }
    const path = /^https:\/\/github\.com\/[\w-]+\/[\w.-]+\/(pull|issues)\/([1-9]\d*)(?:[/?#]|$)/i.exec(value)
    if (path) {
      ref.github = path[1]!.toLowerCase() === 'pull' ? 'pull' : 'issues'
      ref.label = (ref.github === 'pull' ? 'PR' : 'Issue') + ' #' + path[2]
    }
    refs.push(ref)
  }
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
