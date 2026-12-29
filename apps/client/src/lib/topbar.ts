// Shared top-bar behaviour, imported by every page: the search box text, the status button and the Settings gear.
import { searchPlaceholder } from './search-prompt.ts'
import { mountStatusMenu, onStatus } from './status-menu.ts'
import { mountUsers } from './users.ts'

mountStatusMenu()
mountUsers().catch(console.error)

const search = document.querySelector<HTMLInputElement>('.topsearch input[name="q"]')
// An unreachable server says nothing about its sources, so the text stays as it was
onStatus(({ checks, reachable }) => { if (search && reachable) search.placeholder = searchPlaceholder(checks) })
