// A guide's only code of ours: the top bar's theme button (ADR 56, 58). The page reads the same without it.
import { initThemeToggle } from './theme';

const button = document.querySelector<HTMLButtonElement>('#theme-toggle');
if (button) initThemeToggle(button);
