// Who is watching. The face beside Settings in the top bar is a menu that switches user; a browser that hasn't chosen
// among several is asked. Settings → Users has the current user's profile and the list of all users.
import { FACES } from '@magplay/api-contract'
import type { User, UsersResponse } from '@magplay/api-contract'
import { api } from './api.ts'
import { avatar } from './avatar.ts'
import { el, fill, menu, menuSeparator } from './ui.ts'
import { snack } from './snack.ts'
import { watchHistory } from './history.ts'
import { clearWithUndo } from './undo.ts'

export const loadUsers = (): Promise<UsersResponse> => api<UsersResponse>('/api/users', { cache: 'no-store' })

const reason = (err: unknown): string => err instanceof Error ? err.message : String(err)

/** Every page's data belongs to the user, so choosing one reloads. */
function choose (userId: string): void {
  api('/api/session', { method: 'POST', json: { userId } }).then(() => { location.reload() }, (err: unknown) => { snack(`Couldn’t switch: ${reason(err)}`, 'error') })
}

const userButton = (user: User, className: string): HTMLButtonElement => {
  const button = el('button', { type: 'button', className }, el('span', { textContent: user.name }))
  button.prepend(avatar(user))
  button.addEventListener('click', () => { choose(user.id) })
  return button
}

/** The first visit, before the menu has anyone to show: there is nothing behind it to go back to. */
function ask (users: User[]): void {
  const heading = el('h2', { id: 'who-title', textContent: 'Who’s watching?' })
  const manage = el('a', { href: '/settings#users', textContent: 'Manage users' })
  const dialog = el('dialog', { className: 'who' }, heading, el('div', { className: 'profiles' }, ...users.map(user => userButton(user, 'profile'))), manage)
  dialog.setAttribute('aria-labelledby', heading.id)
  dialog.setAttribute('closedby', 'none')
  dialog.addEventListener('cancel', e => { e.preventDefault() })
  document.body.append(dialog)
  dialog.showModal()
}

export async function mountUsers (): Promise<void> {
  const bar = document.querySelector('.topbar-end') ?? document.querySelector('.topbar-row')
  if (!bar) return
  const { users, current } = await loadUsers()
  const user = users.find(u => u.id === current)
  const choices = users.map(u => {
    const item = userButton(u, 'user-choice')
    item.setAttribute('role', 'menuitemradio')
    item.setAttribute('aria-checked', String(u.id === current))
    return item
  })
  const label = user ? `Switch user (${user.name})` : 'Who’s watching?'
  bar.append(menu(user ? avatar(user) : '?', [...choices, menuSeparator(), el('a', { href: '/settings#users', textContent: 'Profile and users' })], { className: 'user-switch', title: label, ariaLabel: label }))
  // Settings stays usable without a choice: it is where “Manage users” leads
  if (!user && location.pathname !== '/settings') ask(users)
}

/** Names and faces show in several places, the top bar included, so a change reads the page again. */
function apply (run: () => Promise<unknown>): void {
  run().then(() => { location.reload() }, (err: unknown) => { snack(reason(err), 'error') })
}

const patch = (user: User, json: Partial<Pick<User, 'name' | 'face'>>): Promise<unknown> => api(`/api/users/${user.id}`, { method: 'PATCH', json })

function nameForm (lead: HTMLElement[], label: string, value: string, submit: string, run: (name: string) => Promise<unknown>): HTMLFormElement {
  const input = el('input', { type: 'text', value, maxLength: 40, required: true, autocomplete: 'off' })
  input.setAttribute('aria-label', label)
  const form = el('form', { className: 'row user-row' }, el('div', { className: 'user-name' }, ...lead, input), el('button', { className: 'button', textContent: submit }))
  form.addEventListener('submit', e => {
    e.preventDefault()
    apply(() => run(input.value))
  })
  return form
}

/** Every face the name offers: animals, then robots, then pixel heads. */
function faces (user: User): HTMLElement {
  return el('div', { className: 'faces' }, ...Array.from({ length: FACES }, (_, face) => {
    const button = el('button', { type: 'button', className: 'face' }, avatar({ name: user.name, face }))
    button.setAttribute('aria-label', `${['Animal', 'Robot', 'Pixel head'][Math.floor(face / 3)]} ${face % 3 + 1}`)
    button.setAttribute('aria-pressed', String(face === user.face))
    button.addEventListener('click', () => { apply(() => patch(user, { face })) })
    return button
  }))
}

/** Their face, which opens the others to choose from. */
function facePicker (user: User): HTMLElement[] {
  const popover = el('div', { id: 'face-picker', className: 'face-picker' }, faces(user))
  popover.setAttribute('popover', '')
  const button = el('button', { type: 'button', className: 'face current-face', title: 'Change avatar' }, avatar(user))
  button.setAttribute('aria-label', 'Change avatar')
  button.setAttribute('popovertarget', popover.id)
  return [button, popover]
}

/** A settings row like the schema's: what it is, and its control. */
const row = (className: string, label: string, help: string, ...control: HTMLElement[]): HTMLElement =>
  el('div', { className: `row ${className}` },
    el('div', { className: 'row-text' }, el('span', { className: 'row-label', textContent: label }), help && el('p', { className: 'help', textContent: help })),
    el('div', { className: 'row-control' }, ...control))

function historyRow (): HTMLElement {
  const button = el('button', { type: 'button', className: 'button danger', textContent: 'Clear watch history' })
  button.addEventListener('click', () => { clearWithUndo('Watch history cleared', () => watchHistory.forget()).catch(console.error) })
  return row('user-row', 'Watch history', 'Forget your saved playback positions and plays, on every device. Favorites and lists stay.', button)
}

/** What is the current user's own. */
function profileCard (): HTMLElement {
  const box = el('div', { className: 'card' })
  const show = (...rows: HTMLElement[]): void => { fill(box, el('div', { className: 'card-head' }, el('h3', { textContent: 'Your profile' })), ...rows) }
  loadUsers().then(({ users, current }) => {
    const user = users.find(u => u.id === current)
    if (!user) return show(el('p', { className: 'row', textContent: 'Choose who’s watching to see your profile.' }))
    const name = nameForm(facePicker(user), 'Your name', user.name, 'Save', value => patch(user, { name: value }))
    name.className = 'name-form'
    show(row('wide', 'Name and avatar', '', name), historyRow())
  }, (err: unknown) => { show(el('p', { className: 'row', textContent: `Couldn’t load your profile: ${reason(err)}` })) })
  return box
}

/** Everyone, to add and remove. */
function userList (): HTMLElement {
  const box = el('div', { className: 'card' })
  const remove = (user: User): HTMLButtonElement => {
    const button = el('button', { type: 'button', className: 'button danger', textContent: 'Delete' })
    button.setAttribute('aria-label', `Delete ${user.name}`)
    button.addEventListener('click', () => {
      // Takes their history with it, and there is no undo
      if (!confirm(`Delete ${user.name}? Their watch history and lists go too, and this can’t be undone.`)) return
      apply(() => api(`/api/users/${user.id}`, { method: 'DELETE' }))
    })
    return button
  }
  loadUsers().then(({ users }) => {
    fill(box, el('div', { className: 'card-head' }, el('h3', { textContent: 'All users' })),
      ...users.map(user => el('div', { className: 'row user-row' },
        el('div', { className: 'user-name' }, el('span', { className: 'face' }, avatar(user)), el('span', { textContent: user.name })),
        users.length > 1 && remove(user))),
      nameForm([el('span', { className: 'face' })], 'New user’s name', '', 'Add user', name => api('/api/users', { method: 'POST', json: { name } })))
  }, (err: unknown) => { fill(box, el('p', { className: 'row', textContent: `Couldn’t load users: ${reason(err)}` })) })
  return box
}

/** Settings → Users. */
export const userSettings = (): HTMLElement[] => [profileCard(), userList()]
