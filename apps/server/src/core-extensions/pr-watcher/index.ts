/**
 * PR Watcher has no screen of its own: a person sees each watch as a line in
 * the chat that asked, and each change as a wake (spec `one-wake-and-watchers`
 * §11.7). Every mini app needs a client entry, so this one adds nothing.
 */
export function activate(): () => void {
  return () => {};
}
