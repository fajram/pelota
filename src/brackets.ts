type Bracket = { node: Node; offset: number; position: number; row: number }
type Pair = { left: Bracket; right: Bracket; guides: HTMLElement[] }

function range({ node, offset }: Bracket) {
  const r = new Range()
  r.setStart(node, offset)
  r.setEnd(node, offset + 1)
  return r
}

// Index the syntax layer once per edit. Caret moves only touch the previous and next pair.
export function trackBrackets(input: HTMLTextAreaElement, paint: HTMLElement, gutter: HTMLElement | null) {
  const pairs = new Map<number, Pair>()
  const stack: Bracket[] = []
  const nodes = document.createTreeWalker(paint, NodeFilter.SHOW_TEXT)
  const text = input.value
  let position = 0
  let row = 0
  for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
    const part = node.nodeValue!
    const skip = node.parentElement?.closest('.hljs-string, .hljs-comment, .hljs-regexp')
    for (let offset = 0; offset < part.length; offset++, position++) {
      const char = part[offset]!
      if (char === '\n') row++
      if (skip) continue
      if ('([{'.includes(char)) stack.push({ node, offset, position, row })
      const kind = ')]}'.indexOf(char)
      if (kind < 0) continue
      const left = stack.pop()
      if (!left || text[left.position] !== '([{'[kind]) continue
      const pair: Pair = { left, right: { node, offset, position, row }, guides: [] }
      pairs.set(left.position, pair)
      pairs.set(position, pair)
    }
  }

  // Each guide lives in the line-number mirror, only in leading whitespace.
  // Wrapped continuations start at column zero, so leave those rows clear.
  const guides: HTMLElement[] = []
  if (gutter) {
    const lines = text.split('\n')
    const indent = lines.map(line => {
      let column = 0
      for (const char of line) {
        if (char === ' ') column++
        else if (char === '\t') column += 2 - column % 2
        else break
      }
      return column
    })
    const starts = new Map<number, Pair>()
    for (const [at, pair] of pairs) {
      const { left, right } = pair
      if (at === left.position && right.row > left.row + 1 && indent[left.row] === indent[right.row]) {
        starts.set(left.row, pair)
      }
    }
    const blocks: Pair[] = []
    for (let i = 0; i < lines.length; i++) {
      while (blocks.length && blocks.at(-1)!.right.row <= i) blocks.pop()
      const limit = lines[i]!.trim() ? indent[i]! : Infinity
      for (const pair of blocks) {
        const column = indent[pair.left.row]!
        if (column >= limit) break
        const guide = document.createElement('i')
        guide.style.left = column + 0.5 + 'ch'
        gutter.children[i]?.append(guide)
        pair.guides.push(guide)
        guides.push(guide)
      }
      const start = starts.get(i)
      const parent = blocks.at(-1)
      if (start && (!parent || indent[parent.left.row]! < indent[i]!)) blocks.push(start)
    }
  }

  let active: Pair | undefined
  const mark = () => {
    const caret = input.selectionStart
    const next = document.activeElement === input && input.selectionEnd === caret
      ? pairs.get(caret - 1) ?? pairs.get(caret) : undefined
    if (active === next) return
    active?.guides.forEach(g => g.classList.remove('active'))
    active = next
    active?.guides.forEach(g => g.classList.add('active'))
    if (!CSS.highlights) return
    if (active) CSS.highlights.set('pair', new Highlight(range(active.left), range(active.right)))
    else CSS.highlights.delete('pair')
  }
  mark()
  input.addEventListener('selectionchange', mark)
  input.addEventListener('focus', mark)
  input.addEventListener('blur', mark)
  return () => {
    CSS.highlights?.delete('pair')
    guides.forEach(g => g.remove())
    input.removeEventListener('selectionchange', mark)
    input.removeEventListener('focus', mark)
    input.removeEventListener('blur', mark)
  }
}
