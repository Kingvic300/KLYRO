/**
 * Keeps the page behind a pop-up from scrolling. The lock goes on <html>, not <body>: the page clips sideways on <html>, so a
 * hidden <body> becomes a scroll box of its own and everything sticky (the menu, the header) comes loose and scrolls away.
 * Counted, so two pop-ups can be open and close in any order.
 */
let open = 0
let before = { overflow: '', scrollbarGutter: '' }

/** Call when it opens; call what it returns when it closes. */
export function lockScroll(): () => void {
  const page = document.documentElement
  if (open++ === 0) {
    before = { overflow: page.style.overflow, scrollbarGutter: page.style.scrollbarGutter }
    // Keep the scrollbar's space, so nothing moves sideways when it goes.
    if (window.innerWidth > page.clientWidth) page.style.scrollbarGutter = 'stable'
    page.style.overflow = 'hidden'
  }
  let held = true
  return () => {
    if (!held) return
    held = false
    if (--open === 0) Object.assign(page.style, before)
  }
}
