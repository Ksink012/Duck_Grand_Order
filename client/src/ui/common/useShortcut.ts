import { useEffect } from 'react'

export function useShortcut(handle: (e: KeyboardEvent) => void, allowLog = false) {
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        e.defaultPrevented ||
        e.repeat ||
        e.isComposing ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        (e.target instanceof Element && e.target.closest('input,textarea,select,[contenteditable]')) ||
        document.activeElement?.closest('input,textarea,select,[contenteditable]') ||
        (!(allowLog && e.key.toLowerCase() === 'l') && document.querySelector('dialog[open]'))
      )
        return
      handle(e)
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [handle, allowLog])
}
