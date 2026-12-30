// The first screen fills the window until there are files, then shrinks to its content (base.css, ADR 61).
// The layout changes in one step, and what is on the page glides from where it was to where it is now.
// Only transforms move, so the page is laid out once and not on every frame, as animating the height would.

const DURATION = 450;

/** Where each part of `screen` sits in the page, and where the screen ends: neither counts transforms. */
function measure(screen: HTMLElement, parts: readonly HTMLElement[]) {
  return {
    // Its least height is what the style sheet takes away once there are files.
    filled: getComputedStyle(screen).minHeight !== '0px',
    tops: parts.map((part) => part.offsetTop),
    end: screen.offsetTop + screen.offsetHeight,
  };
}

/** Glide the page whenever `screen` stops or starts filling the window. Resizing the window just resizes. */
export function initFirstScreen(screen: HTMLElement): void {
  const parts = [...screen.children] as HTMLElement[];
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let last = measure(screen, parts);

  const glide = (el: Element | undefined, from: number, easing: string): void => {
    if (!el || !from) return;
    el.animate([{ transform: `translateY(${from}px)` }, { transform: 'none' }], {
      duration: DURATION,
      easing,
    });
  };

  // Called after layout and before the page is painted, so nothing is seen in its new place first.
  new ResizeObserver(() => {
    const before = last;
    last = measure(screen, parts);
    if (before.filled === last.filled || reduced.matches) return;
    const easing = getComputedStyle(screen).getPropertyValue('--ease-in-out').trim() || 'ease-in-out';
    for (const [i, top] of last.tops.entries()) glide(parts[i], (before.tops[i] ?? top) - top, easing);
    // What follows moves with the screen's end: the files come up from the fold.
    for (let el = screen.nextElementSibling; el; el = el.nextElementSibling)
      glide(el, before.end - last.end, easing);
  }).observe(screen);
}
