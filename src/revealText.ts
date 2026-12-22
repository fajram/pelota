export function revealText(el: HTMLTextAreaElement, start: number, end: number) {
  el.setSelectionRange(start, end)
  // Measure wrapped lines at the current editor width.
  const measure = document.createElement('pre')
  measure.style.cssText = 'visibility:hidden;height:auto;bottom:auto'
  if (!el.closest('.code-editor')) {
    measure.className = 'doc-editor'
    Object.assign(measure.style, { position: 'absolute', whiteSpace: 'pre-wrap', overflowWrap: 'break-word' })
  }
  measure.style.width = el.clientWidth + 'px'
  measure.textContent = el.value.slice(0, start) + '\u200b'
  el.parentElement!.append(measure)
  el.scrollTop = measure.offsetHeight - 16 - el.clientHeight / 2
  if (el.wrap === 'off') {
    const caret = document.createElement('span')
    measure.append(caret)
    el.scrollLeft = Math.max(0, caret.offsetLeft - el.clientWidth / 3)
  }
  measure.remove()
}

export function textRange(layer: Element, start: number, end: number) {
  const walk = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT)
  const range = new Range()
  let offset = 0
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    const next = offset + node.nodeValue!.length
    if (start >= offset && start < next) range.setStart(node, start - offset)
    if (end <= next) {
      range.setEnd(node, end - offset)
      return range
    }
    offset = next
  }
}
