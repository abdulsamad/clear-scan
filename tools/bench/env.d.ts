interface Window {
  bench: Record<string, (...args: never[]) => Promise<unknown>>;
}
