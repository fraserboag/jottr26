'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from '@/components/ui/Icon'
import { generateUnlockPhrase, matchesUnlockPhrase } from '@/lib/util/unlockPhrase'

/** Friction modal for unlocking a locked note. Requires typing a fresh
 *  3-word random phrase (with copy and paste blocked) before unlocking. */
export function UnlockNoteDialog({
  title,
  onUnlock,
  onClose,
}: {
  title: string
  onUnlock: () => Promise<unknown>
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const running = useRef(false)
  const [phrase] = useState(() => generateUnlockPhrase())
  const [typed, setTyped] = useState('')
  const [pasteBlocked, setPasteBlocked] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const id = useId()

  const matched = matchesUnlockPhrase(typed, phrase)

  useEffect(() => {
    const modal = dialog.current!
    const previousFocus = document.activeElement
    modal.showModal()
    inputRef.current?.focus()
    return () => {
      modal.close()
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) {
        previousFocus.focus({ preventScroll: true })
      }
    }
  }, [])

  const submit = async () => {
    if (running.current || !matched) return
    running.current = true
    setBusy(true)
    setError('')
    try {
      await onUnlock()
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not unlock this note. Please try again.')
    } finally {
      running.current = false
      setBusy(false)
    }
  }

  // Show subtle character-level progress as the user types the phrase.
  const lowerTyped = typed.trimStart().toLowerCase()

  return createPortal(
    <dialog
      ref={dialog}
      role="dialog"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-description`}
      aria-busy={busy}
      onCancel={(event) => {
        event.preventDefault()
        if (!running.current) onClose()
      }}
      onKeyDown={(event) => event.stopPropagation()}
      className="pop-in pointer-events-auto fixed inset-0 m-auto max-h-[calc(100dvh_-_2rem)] w-[calc(100%_-_2rem)] max-w-[380px] overflow-y-auto rounded-2xl border border-line bg-raised p-5 text-[14.5px] text-ink shadow-[var(--shadow-pop)] backdrop:bg-[var(--overlay)]"
    >
      <Icon name="lock" size={22} className="mb-3 text-muted" />
      <h2 id={`${id}-title`} className="text-base font-semibold break-words">
        Unlock &ldquo;{title || 'Untitled'}&rdquo;?
      </h2>
      <p id={`${id}-description`} className="mt-2 leading-relaxed text-muted">
        Type the phrase below to unlock this note for editing.
      </p>

      <div
        aria-label={`Phrase to type: ${phrase}`}
        className="mt-3.5 select-none rounded-lg border border-line bg-sunken px-3 py-2.5 text-center font-mono text-[15px] tracking-wide"
        onCopy={(event) => event.preventDefault()}
        onCut={(event) => event.preventDefault()}
      >
        {phrase.split('').map((char, index) => {
          const typedChar = lowerTyped[index]
          const tone =
            typedChar === undefined
              ? 'text-ink'
              : typedChar === char
                ? 'text-accent'
                : 'text-danger underline decoration-danger'
          return (
            <span key={index} className={tone}>
              {char}
            </span>
          )
        })}
      </div>

      <form
        className="mt-3.5"
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <input
          ref={inputRef}
          type="text"
          value={typed}
          disabled={busy}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          aria-label="Type the unlock phrase"
          placeholder="Type the three words…"
          onChange={(event) => {
            setTyped(event.target.value)
            if (pasteBlocked) setPasteBlocked(false)
          }}
          onPaste={(event) => {
            event.preventDefault()
            setPasteBlocked(true)
          }}
          onDrop={(event) => {
            event.preventDefault()
            setPasteBlocked(true)
          }}
          className="h-9 w-full rounded-lg border border-line bg-surface px-3 font-mono text-[14px] text-ink placeholder:font-sans placeholder:text-faint focus:border-accent focus:outline-none disabled:opacity-50"
        />
        {pasteBlocked && (
          <p className="mt-1.5 text-[12.5px] text-muted">No pasting — you have to type it out.</p>
        )}
        {error && (
          <p role="alert" className="mt-2.5 text-[13px] text-danger">
            {error}
          </p>
        )}

        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="flex h-8 shrink-0 items-center justify-center rounded-md px-3 font-medium text-muted transition-colors hover:bg-[var(--hover)] hover:text-ink disabled:opacity-40"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={!matched || busy}
            className="flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-md bg-sunken px-3 font-medium text-ink shadow-[var(--shadow-subtle)] transition-colors hover:bg-[var(--hover)] disabled:opacity-40"
          >
            {busy ? <Icon name="refresh" size={14} className="animate-spin" /> : <Icon name="unlock" size={14} />}
            Unlock note
          </button>
        </div>
      </form>
    </dialog>,
    document.body,
  )
}
