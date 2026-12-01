// Clearing happens at once and offers Undo instead of asking first.
import type { Undo } from './history.ts'
import { snack } from './snack.ts'

const reason = (err: unknown): string => err instanceof Error ? err.message : String(err)

/** Clears, says so with Undo, and calls `changed` after each so the page can redraw. */
export async function clearWithUndo (message: string, clear: () => Promise<Undo>, changed: () => unknown = () => {}): Promise<void> {
  let undo: Undo
  try {
    undo = await clear()
  } catch (err) {
    snack(`Couldn’t clear: ${reason(err)}`, 'error')
    return
  }
  await changed()
  snack(message, 'success', {
    label: 'Undo',
    run: () => {
      undo().then(changed).catch((err: unknown) => { snack(`Couldn’t undo: ${reason(err)}`, 'error') })
    },
  })
}
