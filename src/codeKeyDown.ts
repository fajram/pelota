import type { KeyboardEvent } from 'react'

export function codeKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
  if (e.nativeEvent.isComposing || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
  const field = e.currentTarget
  if (field.readOnly || field.selectionStart !== field.selectionEnd) return
  if (e.key !== 'Tab' && e.key !== 'Enter') return
  const before = field.value.slice(0, field.selectionStart)
  const line = before.slice(before.lastIndexOf('\n') + 1)
  const indent = line.match(/^[ \t]*/)?.[0] ?? ''
  const unit = indent.includes('\t') ? '\t' : '  '
  const extra = /[{[(]\s*$/.test(line) ? unit : ''
  const insert = e.key === 'Tab' ? unit : e.key === 'Enter' && (indent || extra) ? '\n' + indent + extra : ''
  // Native text insertion keeps these edits in the textarea's undo history.
  if (insert && document.execCommand('insertText', false, insert)) e.preventDefault()
}
