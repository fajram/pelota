import { Marked } from 'marked'
import DOMPurify from 'dompurify'

// Keep previews local. Never load embedded resources or pass through raw HTML.
const markdown = new Marked({
  renderer: {
    html: () => '',
    image: ({ text }) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;'),
  },
})

export function renderMarkdown(text: string) {
  const html = markdown.parse(text, { async: false })
  const body = DOMPurify.sanitize(html, {
    RETURN_DOM: true,
    ALLOWED_TAGS: ['p', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'em', 'strong', 'del', 'ul', 'ol', 'li', 'input', 'blockquote', 'pre', 'code', 'a', 'table', 'thead', 'tbody', 'tr', 'th', 'td'],
    ALLOWED_ATTR: ['href', 'start', 'type', 'checked', 'disabled'],
  })
  if (!body) throw new Error('Invalid Markdown preview')
  for (const link of body.querySelectorAll('a')) {
    if (!/^https?:\/\//i.test(link.getAttribute('href') ?? '')) {
      link.replaceWith(...link.childNodes)
      continue
    }
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
  }
  return body.innerHTML
}
