// Who is watching, and what is theirs to keep: users, meta and lists.
import { route } from '@magplay/http-kit'
import type { Context, Route } from '@magplay/http-kit'
import type { User, UserList, UsersResponse } from '@magplay/api-contract'
import { SESSION_COOKIE, tokenOf } from '../services/users.ts'
import type { Users } from '../services/users.ts'
import { HttpError } from './errors.ts'
import { json, readJson } from './request.ts'

const YEAR_S = 31_536_000

/** The user a request acts for; several users and no choice yet is a 401. */
export function requireUser (users: Users, { req, query }: Pick<Context, 'req' | 'query'>): User {
  const user = users.userFor(req, query)
  if (!user) throw new HttpError(401, 'Choose who’s watching first')
  return user
}

export function userRoutes (users: Users): Route[] {
  const ok = { ok: true }
  return [
    route('GET', '/api/users', ({ req, res, query }) => json<UsersResponse>(res, 200, { users: users.list(), current: users.userFor(req, query)?.id ?? null })),
    route('POST', '/api/users', async ({ req, res }) => json<User>(res, 200, users.create((await readJson(req)).name))),
    route('PATCH', '/api/users/:id', async ({ req, res, params }) => json<User>(res, 200, users.update(params.id, await readJson(req)))),
    route('DELETE', '/api/users/:id', ({ res, params }) => {
      users.remove(params.id)
      json(res, 200, ok)
    }),
    // Chooses who this browser is. Plain HTTP on a LAN is the usual deployment, so the cookie can't be Secure.
    route('POST', '/api/session', async ({ req, res }) => {
      const { userId } = await readJson(req)
      const token = users.signIn(String(userId), { app: 'web', deviceName: req.headers['user-agent']?.slice(0, 200) })
      const previous = tokenOf(req)
      if (previous) users.signOut(previous)
      res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${YEAR_S}`)
      json(res, 200, ok)
    }),

    // Free key/value pairs about the user, or about ?subject= (a film, a list, a screen)
    route('GET', '/api/meta', ctx => json(ctx.res, 200, users.meta(requireUser(users, ctx).id, ctx.query.get('subject') ?? ''))),
    route('PUT', '/api/meta/:key', async ctx => {
      const user = requireUser(users, ctx)
      users.setMeta(user.id, ctx.query.get('subject') ?? '', ctx.params.key, (await readJson(ctx.req)).value)
      json(ctx.res, 200, ok)
    }),
    route('DELETE', '/api/meta/:key', ctx => {
      users.removeMeta(requireUser(users, ctx).id, ctx.query.get('subject') ?? '', ctx.params.key)
      json(ctx.res, 200, ok)
    }),

    route('GET', '/api/lists', ctx => json<UserList[]>(ctx.res, 200, users.lists(requireUser(users, ctx).id))),
    route('POST', '/api/lists', async ctx => {
      const user = requireUser(users, ctx)
      const body = await readJson(ctx.req)
      json<UserList>(ctx.res, 200, users.createList(user.id, { kind: body.kind, name: body.name, public: body.public }))
    }),
    route('DELETE', '/api/lists/:id', ctx => {
      users.removeList(requireUser(users, ctx).id, ctx.params.id)
      json(ctx.res, 200, ok)
    }),
    route('PUT', '/api/lists/:id/items/:work', ctx => {
      users.addToList(requireUser(users, ctx).id, ctx.params.id, ctx.params.work)
      json(ctx.res, 200, ok)
    }),
    route('DELETE', '/api/lists/:id/items/:work', ctx => {
      users.removeFromList(requireUser(users, ctx).id, ctx.params.id, ctx.params.work)
      json(ctx.res, 200, ok)
    }),
  ]
}
