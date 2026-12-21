export const isCodeFile = (name: string) => /\.(jsonc?|ya?ml|toml|xml|html?|s?css|[cm]?js|jsx|tsx?|py|rb|go|rs|swift|kt|java|c|h|cc|cpp|m|sh|zsh|bash|fish|sql|graphql|proto|lua|php|pl|r|ini|cfg|conf|env)$/i.test(name)

export type NoteRef = {
  start: number
  value: string
  label?: string
  url?: string
  github?: 'pull' | 'issues'
  card?: string
  file?: string
}

export function webUrl(value: string) {
  return /^https?:\/\/[^\s]+$/i.test(value) && URL.canParse(value)
}

// Notes live in pelota/notes/. Picker links use paths relative to that folder.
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
  // Resolve whole paths only. A line suffix, URL or absolute path isn't a file mention.
  const path = /(?:^|[\s([{"'“‘])(?:`([^`\n]+)`|((?:\.\/)?[\p{L}\p{N}_@./+-]+\.[\p{L}\p{N}_-]+))(?=$|[\s)\]},"'”’!?;]|[.:](?=\s|$))/gu
  for (const match of text.matchAll(path)) {
    const value = match[1] ?? match[2]!
    const file = value.replace(/^\.\//, '')
    if (!/\.[\w-]+$/.test(file) || /[:\\\0]/.test(file) || file.split('/').some(p => !p || p === '..' || p === '.')) continue
    refs.push({ start: match.index + match[0].indexOf(value), value, file })
  }
  refs.sort((a, b) => a.start - b.start || b.value.length - a.value.length)
  let end = 0
  return refs.filter(({ start, value }) => {
    if (start < end) return false
    end = start + value.length
    return true
  })
}
