// Copy buttons: data-copy holds the text.
{
  const check = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 12.5l4 4 8-9"/></svg>'
  for (const b of document.querySelectorAll('.copy')) {
    const idle = b.innerHTML
    const label = b.ariaLabel
    b.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(b.dataset.copy); b.innerHTML = check; b.ariaLabel = 'Copied' }
      catch { b.ariaLabel = 'Select it to copy' }
      setTimeout(() => { b.innerHTML = idle; b.ariaLabel = label }, 1600)
    })
  }
}
