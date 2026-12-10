'use client'

import { useEffect, useLayoutEffect, useRef } from 'react'
import type { Editor } from '@tiptap/core'
import { useEditorState } from '@tiptap/react'
import { ToolButton } from '@/components/ui/ToolButton'
import { BlockButtons, SecondaryMarkButtons, TextMarkButtons, formatFlags, useLinkEditing } from './formatActions'
import { LinkPicker } from './LinkPicker'
import { deleteLine } from './extensions/deleteLine'
import { indentListItem, outdentListItem } from './extensions/lists'
import { SlashList } from './SlashMenu'
import { useSlashMenu } from './useSlashMenu'
import { TableControls, useTableState } from './TableMenu'
import { useScrollFade } from './useScrollFade'

/** The format menu for touch screens: the same actions as the bubble, on a bar
 *  that sits on top of the keyboard for as long as the page is being edited.
 *
 *  A bubble over the selection fights the phone for the same few pixels — the
 *  system's own copy and paste callout draws there too — and it only appears
 *  once text is selected, which on glass means dragging handles about first.
 *  Here the bar is always in reach, so formatting works the way it does in any
 *  notes app: select and tap, or tap and then type.
 *
 *  The / block menu opens on the bar too, as `blocks`. Pinned to the caret it
 *  had a few hundred pixels between the keyboard and the top of the screen to
 *  find room in, and usually ended up half behind the keys. */
export function MobileToolbar({ editor, pageId }: { editor: Editor; pageId: string }) {
  const { slash, pick, hover } = useSlashMenu()
  const blocks = slash && (
    <SlashList
      state={slash}
      onSelect={pick}
      onHover={hover}
      className="max-h-[var(--blocks-height,312px)] p-1.5"
    />
  )
  const link = useLinkEditing(editor)
  const barRef = useRef<HTMLDivElement>(null)
  const table = useTableState(editor)
  const tableRow = useScrollFade()
  const formatRow = useScrollFade()

  const state = useEditorState({
    editor,
    selector: ({ editor: instance }) => ({
      ...formatFlags(instance),
      focused: instance.isFocused,
      // The same places the bubble stays away from: the title takes no marks,
      // and a code block takes none either.
      hidden: instance.isActive('title') || instance.isActive('codeBlock'),
      selected: !instance.state.selection.empty,
      canIndent: indentListItem(instance.state),
      canOutdent: outdentListItem(instance.state),
      canDelete: deleteLine(instance.state),
      canUndo: instance.can().undo(),
      canRedo: instance.can().redo(),
    }),
  })

  const inList = state.canIndent || state.canOutdent

  // The link field takes focus from the page while it is open, so it has to
  // keep the bar up on its own. The block menu opens wherever '/' was typed,
  // code blocks included, so it brings the bar up even where the formatting
  // stays hidden.
  const formatting = !state.hidden && (state.focused || link.open)
  const visible = formatting || Boolean(blocks)

  // `position: fixed` pins to the layout viewport, which on iOS carries on
  // underneath the keyboard, so `bottom: 0` would put the bar behind the keys.
  // The visual viewport is the part actually on screen; the bar is moved to
  // its foot whenever it changes.
  useLayoutEffect(() => {
    const bar = barRef.current
    if (!visible || !bar) return
    const viewport = window.visualViewport

    const place = () => {
      const bottom = viewport ? viewport.offsetTop + viewport.height : window.innerHeight
      // With the keyboard up the home indicator is behind it, and padding for
      // it would only float the bar off the keys.
      bar.dataset.keyboard = String(viewport ? window.innerHeight - viewport.height > 120 : false)
      // The block menu takes a little under half of what is on screen, and
      // scrolls past that. The rest is left for the line being typed on.
      const height = viewport ? viewport.height : window.innerHeight
      bar.style.setProperty('--blocks-height', `${Math.min(312, Math.round(height * 0.45))}px`)
      // Read once, after the writes that can change it and before the ones
      // that cannot, so placing the bar lays the page out only the once.
      const barHeight = bar.offsetHeight
      bar.style.transform = `translateY(${bottom - barHeight}px)`
      // The page scrolls inside a box as tall as the layout viewport, so on
      // the last line it has already run out of scroll with the keyboard and
      // the bar still over it. The page pads its foot by this much for as long
      // as the bar is up, which leaves room to lift that line clear.
      document.documentElement.style.setProperty(
        '--toolbar-inset',
        `${Math.max(0, window.innerHeight - bottom) + barHeight}px`,
      )
    }

    place()
    const observer = new ResizeObserver(place)
    observer.observe(bar)
    viewport?.addEventListener('resize', place)
    viewport?.addEventListener('scroll', place)
    return () => {
      observer.disconnect()
      viewport?.removeEventListener('resize', place)
      viewport?.removeEventListener('scroll', place)
      document.documentElement.style.removeProperty('--toolbar-inset')
    }
  }, [visible])

  // The browser keeps the caret above the keyboard, not above the bar, so the
  // line being typed on would otherwise slide under it at the foot of the
  // screen. It is lifted a little further than just clear, so some blank page
  // shows below the line. Only a caret just behind the bar is nudged: one
  // that is further off was scrolled away from on purpose. The bar growing
  // counts too, which is the block menu opening over the line.
  //
  // The browser's own part comes in steps as the keyboard opens: the visual
  // viewport shrinks, then pans up to the caret, and sometimes the page
  // scrolls itself instead, which fires neither. Each step is checked, with
  // one more look once the keyboard has settled.
  useEffect(() => {
    if (!visible) return
    let frame = 0
    let settle = 0
    let lastHeight = window.visualViewport?.height ?? window.innerHeight
    // Looked up once: finding it reads the computed style of every ancestor.
    const scroller = scrollParent(editor.view.dom)

    const keepCaretClear = () => {
      const bar = barRef.current
      if (!bar || !editor.isFocused) return
      let caret: { top: number; bottom: number }
      try {
        caret = editor.view.coordsAtPos(editor.state.selection.head)
      } catch {
        return
      }
      // Where the bar comes to rest, not where it is drawn: while it rises
      // in with the keyboard it is drawn up to its own height lower, which
      // would leave the line under it once it arrives.
      const viewport = window.visualViewport
      const bottom = viewport ? viewport.offsetTop + viewport.height : window.innerHeight
      const top = bottom - bar.offsetHeight
      const overlap = caret.bottom - (top - 40)
      if (overlap <= 0 || caret.bottom > bottom + 200) return
      scroller?.scrollBy({ top: overlap })
    }

    const schedule = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(keepCaretClear)
    }

    const resized = () => {
      schedule()
      const height = window.visualViewport?.height ?? window.innerHeight
      if (height < lastHeight) {
        clearTimeout(settle)
        settle = window.setTimeout(schedule, 350)
      }
      lastHeight = height
    }

    editor.on('selectionUpdate', schedule)
    editor.on('update', schedule)
    window.visualViewport?.addEventListener('resize', resized)
    window.visualViewport?.addEventListener('scroll', schedule)
    const observer = new ResizeObserver(schedule)
    if (barRef.current) observer.observe(barRef.current)
    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(settle)
      observer.disconnect()
      editor.off('selectionUpdate', schedule)
      editor.off('update', schedule)
      window.visualViewport?.removeEventListener('resize', resized)
      window.visualViewport?.removeEventListener('scroll', schedule)
    }
  }, [visible, editor])

  // A phone keyboard keeps '/' a layer or two down, so the bar types it for
  // you. The slash menu only opens after a space or at the start of a line,
  // so a caret straight after a word gets a space first. Typing it over a
  // selection would delete the text, so the caret moves to its end instead.
  const openBlocks = () => {
    const { to } = editor.state.selection
    const $to = editor.state.doc.resolve(to)
    const before = $to.parent.textBetween(Math.max(0, $to.parentOffset - 1), $to.parentOffset, undefined, '\0')
    editor
      .chain()
      .focus()
      .setTextSelection(to)
      .insertContent(/^[ \n\0]?$/.test(before) ? '/' : ' /')
      .run()
  }

  if (!visible) return null

  return (
    <div
      ref={barRef}
      role="toolbar"
      aria-label="Formatting"
      // Leaving the link field for anywhere but the bar or the page is leaving
      // the editor altogether, and the bar goes with it.
      onBlur={(event) => {
        const next = event.relatedTarget
        if (next instanceof Node && (barRef.current?.contains(next) || editor.view.dom.contains(next))) return
        link.close()
      }}
      className="rise-in with-keyboard fixed inset-x-0 top-0 z-40 border-t border-line bg-raised pb-[env(safe-area-inset-bottom)] shadow-[var(--shadow-soft)] data-[keyboard=true]:pb-0"
    >
      {/* The list slides up out of the formatting row the way the keyboard
          slides up out of the screen's edge, clipped so it never passes over
          the row on its way. */}
      {blocks && (
        <div className="overflow-hidden border-b border-line">
          <div className="rise-in with-keyboard">{blocks}</div>
        </div>
      )}
      {!formatting ? null : link.open ? (
        <div
          // Padded as the formatting row is, so the bar keeps its height and
          // nothing under it moves when the field opens.
          className="flex items-start gap-0.5 px-1.5 py-1"
        >
          <LinkPicker
            className="min-w-0 flex-1 pt-1"
            initialHref={link.value}
            onApply={link.apply}
            onUnset={link.clear}
            onClose={link.dismiss}
          />
          <ToolButton icon="x" label="Close" onClick={link.dismiss} />
        </div>
      ) : (
        <>
          {/* Inside a table its controls get a row of their own above the
              formatting, rather than a bubble over the grid that the keyboard,
              the system callout and the caret all compete with. */}
          {table && (
            <div
              ref={tableRow}
              role="group"
              aria-label="Table"
              className="scroll-fade flex items-center gap-0.5 overflow-x-auto border-b border-line px-1.5 py-1 [scrollbar-width:none]"
            >
              <TableControls editor={editor} state={table} />
            </div>
          )}
          {/* One row that scrolls as a whole, so on a narrow screen as many
              buttons show as fit, whichever they are. Its right-hand margin
              is an item rather than padding, which Safari leaves off the end
              of a row that scrolls. The ends fade out while there is more
              past them, so a button half off the edge reads as the row
              carrying on rather than being cut short. */}
          <div
            ref={formatRow}
            className="scroll-fade flex items-center gap-0.5 overflow-x-auto py-1 pl-1.5 [scrollbar-width:none] after:w-1 after:shrink-0 after:content-['']"
          >
            <ToolButton icon="slash" label="Insert block" onClick={openBlocks} />
            {inList && (
              <>
                <span className={SEPARATOR} />
                <ToolButton
                  icon="outdent"
                  label="Outdent"
                  disabled={!state.canOutdent}
                  onClick={() => editor.chain().focus().command(({ state, dispatch }) => outdentListItem(state, dispatch)).run()}
                />
                <ToolButton
                  icon="indent"
                  label="Indent"
                  disabled={!state.canIndent}
                  onClick={() => editor.chain().focus().command(({ state, dispatch }) => indentListItem(state, dispatch)).run()}
                />
              </>
            )}
            <span className={SEPARATOR} />
            <TextMarkButtons editor={editor} flags={state} />
            <span className={SEPARATOR} />
            <ToolButton
              icon="trash"
              label="Delete line"
              disabled={!state.canDelete}
              onClick={() => editor.chain().focus().command(({ state, dispatch }) => deleteLine(state, dispatch)).run()}
            />
            <ToolButton icon="undo" label="Undo" disabled={!state.canUndo} onClick={() => editor.chain().focus().undo().run()} />
            <ToolButton icon="redo" label="Redo" disabled={!state.canRedo} onClick={() => editor.chain().focus().redo().run()} />
            <span className={SEPARATOR} />
            <BlockButtons editor={editor} flags={state} />
            <span className={SEPARATOR} />
            <SecondaryMarkButtons
              editor={editor}
              pageId={pageId}
              flags={state}
              onLink={link.start}
              selected={state.selected}
            />
          </div>
        </>
      )}
    </div>
  )
}

const SEPARATOR = 'mx-1 h-6 w-px shrink-0 bg-line'

function scrollParent(node: HTMLElement): HTMLElement | null {
  for (let element = node.parentElement; element; element = element.parentElement) {
    const { overflowY } = getComputedStyle(element)
    if (overflowY === 'auto' || overflowY === 'scroll') return element
  }
  return null
}
