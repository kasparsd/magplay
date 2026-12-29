// Adding a second user, choosing who is watching, and deleting them again.
import { test, expect } from './fixtures.js'

test('a second user is asked for, has their own history, and can be deleted', async ({ page, app }) => {
  await page.goto(`${app.origin}/settings#users`)
  await expect(page.getByRole('button', { name: 'Switch user (magplay)' })).toBeVisible()
  await page.getByRole('textbox', { name: 'New user’s name' }).fill('Kids')
  await page.getByRole('button', { name: 'Add user' }).click()
  await expect(page.getByRole('button', { name: 'Delete Kids' })).toBeVisible()
  const [first] = (await (await page.request.get(`${app.origin}/api/users`)).json()).users
  try {
    // This browser hasn't said who it is
    await page.goto(app.origin)
    const who = page.getByRole('dialog', { name: 'Who’s watching?' })
    await expect(who).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(who).toBeVisible()
    await who.getByRole('button', { name: 'Kids' }).click()
    await expect(page.getByRole('button', { name: 'Switch user (Kids)' })).toBeVisible()
    await page.request.put(`${app.origin}/api/progress/${app.ih}/0`, { data: { position: 8, duration: 90, completed: false } })
    const files = async () => Object.keys((await (await page.request.get(`${app.origin}/api/progress/${app.ih}`)).json()).files)
    expect(await files()).toEqual(['0'])

    // Their own name and avatar are on their profile
    await page.getByRole('button', { name: /^Switch user/ }).click()
    await page.getByRole('link', { name: 'Profile and users' }).click()
    await page.getByRole('button', { name: 'Change avatar' }).click()
    await page.getByRole('button', { name: 'Robot 2' }).click()
    await page.getByRole('button', { name: 'Change avatar' }).click()
    await expect(page.getByRole('button', { name: 'Robot 2' })).toHaveAttribute('aria-pressed', 'true')
    await page.getByRole('textbox', { name: 'Your name' }).fill('Children')
    await page.locator('#users').getByRole('button', { name: 'Save' }).click()
    await expect(page.getByRole('button', { name: 'Switch user (Children)' })).toBeVisible()
    await page.getByRole('button', { name: /^Switch user/ }).click()
    await page.getByRole('menuitemradio', { name: first.name }).click()
    await expect(page.getByRole('button', { name: `Switch user (${first.name})` })).toBeVisible()
    expect(await files()).toEqual([])
  } finally {
    // The worker's other tests expect one user
    const { users } = await (await page.request.get(`${app.origin}/api/users`)).json()
    for (const user of users.slice(1)) await page.request.delete(`${app.origin}/api/users/${user.id}`, { headers: { 'Content-Type': 'application/json' } })
  }
  await page.goto(app.origin)
  await expect(page.getByRole('dialog')).toHaveCount(0)
})
