// The light on the edge of the upload panel, a file's card, a question or the credit under a mouse: shades of the
// brand's blue, as a bevelled edge splits it (components.css, "Under the pointer"). This only says where the
// pointer is.

/** Follow the pointer over the cards. Without this the light would stay in the card's corner. */
export function initPrism(): void {
  if (!matchMedia('(hover: hover) and (pointer: fine)').matches) return;
  document.addEventListener(
    'pointermove',
    ({ target, clientX, clientY }) => {
      const card =
        target instanceof Element && target.closest<HTMLElement>('.panel, .job, .faq details, .credit');
      if (!card) return;
      const box = card.getBoundingClientRect();
      card.style.setProperty('--px', `${clientX - box.left}px`);
      card.style.setProperty('--py', `${clientY - box.top}px`);
    },
    { passive: true },
  );
}
