// Shared by the page's <dialog class="sheet"> elements (the language picker, comparing tried pages).

/**
 * Open as a modal. The page behind can't scroll then, so its scrollbar goes (components.css); its width is
 * kept as padding, so the page doesn't move sideways.
 */
export function openModal(dialog: HTMLDialogElement): void {
  const root = document.documentElement;
  root.style.setProperty('--scrollbar', `${innerWidth - root.clientWidth}px`);
  dialog.showModal();
}

/**
 * Close with an exit transition: mark the dialog as closing (CSS fades it out while it is still in
 * the top layer), wait for that to finish, then really close it. Esc should go through here too:
 * call it from the dialog's `cancel` event and prevent the default.
 */
export async function closeAnimated(dialog: HTMLDialogElement, value?: string): Promise<void> {
  if (!dialog.open || dialog.hasAttribute('data-closing')) return;
  dialog.setAttribute('data-closing', '');
  getComputedStyle(dialog).opacity; // flush styles so the exit transition exists before we look
  const running = dialog.getAnimations({ subtree: true });
  await Promise.race([
    Promise.allSettled(running.map((a) => a.finished)),
    new Promise((resolve) => setTimeout(resolve, 500)),
  ]);
  dialog.removeAttribute('data-closing');
  dialog.close(value);
}
