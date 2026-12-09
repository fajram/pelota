// Copy buttons: data-copy holds the text. Each copy is a Plausible "Copy" event, with the command and the page.
{
  for (const b of document.querySelectorAll('.copy')) {
    const idle = b.textContent
    const label = b.ariaLabel
    b.addEventListener('click', async () => {
      window.plausible?.('Copy', { props: { command: b.dataset.copy, page: location.pathname } })
      try { await navigator.clipboard.writeText(b.dataset.copy); b.textContent = 'Copied'; b.ariaLabel = 'Copied' }
      catch { b.ariaLabel = 'Select it to copy' }
      setTimeout(() => { b.textContent = idle; b.ariaLabel = label }, 1600)
    })
  }
}

// The hero is drawn at 1600 × 1070 (the app's real sizes), its windows 1494 wide: scale them to the width it gets,
// then play its story: Claude Code leaves a post-it, Codex answers with another, Finder shows the files.
for (const z of document.querySelectorAll('.hz')) {
  const fit = () => z.style.setProperty('--hz', z.clientWidth / 1494)
  new ResizeObserver(fit).observe(z)
  fit()
  const scene = z.querySelector('.hs')
  const steps = [1100, 700, 900, 800, 700, 900, 1400, 800, 900, 1000, 800, 900] // wait before each step 1–12
  const all = () => { for (let n = 1; n <= 12; n++) scene.classList.add('s' + n) }
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) { all(); continue }
  let timer
  const play = (n = 0) => {
    if (n === 0) scene.classList.remove('hot', ...Array.from({ length: 12 }, (_, i) => 's' + (i + 1)))
    if (n === 12) { timer = setTimeout(() => play(0), 5200); return }
    timer = setTimeout(() => {
      scene.classList.add('s' + (n + 1))
      if (n + 1 === 12) { scene.classList.add('hot'); setTimeout(() => scene.classList.remove('hot'), 1600) }
      play(n + 1)
    }, steps[n])
  }
  play()
  // Only play while it's on screen.
  new IntersectionObserver(([e]) => { clearTimeout(timer); if (e.isIntersecting) play(); else all() }).observe(z)
}
