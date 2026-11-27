interface Window {
  spike: Record<string, (...args: never[]) => Promise<unknown>>;
}
