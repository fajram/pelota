// copy buttons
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

// hero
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
  // play when visible
  new IntersectionObserver(([e]) => { clearTimeout(timer); if (e.isIntersecting) play(); else all() }).observe(z)
}

// features: each terminal scene plays as one 9 s round, from the top when it scrolls into view
for (const fig of document.querySelectorAll('.duo')) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) break
  const ROUND = 9000, FADE = 600
  let fade, next
  const stop = () => { clearTimeout(fade); clearTimeout(next) }
  const round = () => {
    stop()
    for (const a of fig.getAnimations({ subtree: true })) if (a instanceof CSSAnimation) { a.currentTime = 0; a.play() }
    fig.classList.remove('out')
    fade = setTimeout(() => fig.classList.add('out'), ROUND - FADE)
    next = setTimeout(round, ROUND)
  }
  new IntersectionObserver(([e]) => e.isIntersecting ? round() : stop()).observe(fig)
}
