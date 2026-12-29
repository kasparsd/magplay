// Users, the sessions that say which one is asking, and each user's own preferences, lists and meta. There are no
// passwords yet: a user is a label, not a boundary.
import { createHash, randomBytes } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { FACES } from '@magplay/api-contract'
import type { User, UserList, UserListKind } from '@magplay/api-contract'
import { transaction } from '../db.ts'
import type { Database } from '../db.ts'
import { HttpError } from '../http/errors.ts'

export const SESSION_COOKIE = 'magplay_user'
const DEFAULT_NAME = 'magplay'
const MAX_USERS = 50
const MAX_NAME = 40
const MAX_META_BYTES = 64 * 1024
const MAX_META_KEYS = 2000
/** Dotted, so one program's keys can't be mistaken for another's: 'magplay.volume', 'jellyfin.displayPreferences'. */
const META_KEY = /^[a-z][a-z0-9_-]*(\.[A-Za-z0-9_-]+)+$/
const SEEN_EVERY_MS = 3_600_000

export interface Device { deviceId?: string | undefined, deviceName?: string | undefined, app?: string | undefined, version?: string | undefined }

const hash = (token: string): string => createHash('sha256').update(token).digest('hex')

/** The fields of a Jellyfin app's `MediaBrowser Client="…", DeviceId="…", Token="…"` header. */
export function authorizationFields (req: IncomingMessage): Record<string, string> {
  const header = String(req.headers.authorization ?? req.headers['x-emby-authorization'] ?? '')
  return Object.fromEntries([...header.matchAll(/(\w+)="([^"]*)"/g)].map(([, key, value]) => [key!.toLowerCase(), value!]))
}

/** The session token of a request: an app's header or api_key, else the browser's cookie. */
export function tokenOf (req: IncomingMessage, query?: URLSearchParams): string | null {
  const cookie = new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([a-f0-9]+)`).exec(req.headers.cookie ?? '')?.[1]
  return authorizationFields(req).token || String(req.headers['x-emby-token'] ?? '') || query?.get('api_key') || cookie || null
}

export function createUsers (db: Database) {
  const toUser = (row: unknown): User => ({ ...(row as User) })
  const list = (): User[] => db.prepare('SELECT id, name, face FROM users ORDER BY created_at, name').all().map(toUser)
  const byId = (id: string): User | null => {
    const row = db.prepare('SELECT id, name, face FROM users WHERE id = ?').get(id)
    return row ? toUser(row) : null
  }
  const insert = (name: string): User => {
    const user = { id: randomBytes(16).toString('hex'), name, face: 0 }
    db.prepare('INSERT INTO users (id, name, created_at) VALUES (?, ?, ?)').run(user.id, name, Date.now())
    return user
  }
  if (!list().length) insert(DEFAULT_NAME)

  const byName = (name: string): User | null => {
    const row = db.prepare('SELECT id, name, face FROM users WHERE name = ?').get(name)
    return row ? toUser(row) : null
  }
  function validName (name: unknown, own?: string): string {
    const trimmed = typeof name === 'string' ? name.trim() : ''
    if (!trimmed || [...trimmed].length > MAX_NAME) throw new HttpError(400, `A name has 1 to ${MAX_NAME} characters`)
    const taken = byName(trimmed)
    if (taken && taken.id !== own) throw new HttpError(409, 'That name is taken')
    return trimmed
  }
  const existing = (id: string): User => {
    const user = byId(id)
    if (!user) throw new HttpError(404, 'No such user')
    return user
  }

  const object = (id: string, column: 'config' | 'policy'): Record<string, unknown> => {
    const row = db.prepare(`SELECT ${column} AS value FROM users WHERE id = ?`).get(id) as { value: string } | undefined
    return row ? JSON.parse(row.value) as Record<string, unknown> : {}
  }

  const listRow = (row: unknown): UserList => {
    const { id, userId, kind, name, isPublic } = row as { id: string, userId: string, kind: UserListKind, name: string, isPublic: number }
    const items = db.prepare('SELECT work FROM list_items WHERE list_id = ? ORDER BY position').all(id) as Array<{ work: string }>
    return { id, userId, kind, name, public: isPublic === 1, items: items.map(i => i.work) }
  }
  const LIST = 'SELECT id, user_id AS userId, kind, name, public AS isPublic FROM lists'
  const ownList = (userId: string, id: string): void => {
    if (!db.prepare('SELECT 1 FROM lists WHERE id = ? AND user_id = ?').get(id, userId)) throw new HttpError(404, 'No such list')
  }

  return {
    list,
    byId,
    byName,
    create (name: unknown): User {
      const valid = validName(name)
      if (list().length >= MAX_USERS) throw new HttpError(409, `There can be ${MAX_USERS} users at most`)
      return insert(valid)
    },
    /** Changes the name, the face or both. */
    update (id: string, { name, face }: { name?: unknown, face?: unknown }): User {
      const before = existing(id)
      const next = { id, name: name === undefined ? before.name : validName(name, id), face: before.face }
      if (face !== undefined) {
        if (typeof face !== 'number' || !Number.isInteger(face) || face < 0 || face >= FACES) throw new HttpError(400, 'No such face')
        next.face = face
      }
      db.prepare('UPDATE users SET name = ?, face = ? WHERE id = ?').run(next.name, next.face, id)
      return next
    },
    /** Takes the user's history, lists and everything else along. */
    remove (id: string): void {
      existing(id)
      if (list().length === 1) throw new HttpError(409, 'The last user can’t be deleted')
      db.prepare('DELETE FROM users WHERE id = ?').run(id)
    },

    /** Signs a device in and returns its token; only a hash of it is kept. */
    signIn (userId: string, device: Device = {}): string {
      existing(userId)
      const token = randomBytes(32).toString('hex')
      const now = Date.now()
      transaction(db, () => {
        if (device.deviceId) db.prepare('DELETE FROM sessions WHERE user_id = ? AND device_id = ?').run(userId, device.deviceId)
        db.prepare('INSERT INTO sessions (token_hash, user_id, device_id, device_name, app, version, created_at, seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .run(hash(token), userId, device.deviceId ?? null, device.deviceName ?? null, device.app ?? null, device.version ?? null, now, now)
      })
      return token
    },
    signOut (token: string): void { db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hash(token)) },
    /** Who a request is from. Without a session, the only user when there is one; otherwise nobody. */
    userFor (req: IncomingMessage, query?: URLSearchParams): User | null {
      const token = tokenOf(req, query)
      const session = token ? db.prepare('SELECT user_id AS userId, seen_at AS seenAt FROM sessions WHERE token_hash = ?').get(hash(token)) as { userId: string, seenAt: number } | undefined : undefined
      if (session) {
        const now = Date.now()
        if (now - session.seenAt > SEEN_EVERY_MS) {
          db.prepare('UPDATE sessions SET seen_at = ? WHERE token_hash = ?').run(now, hash(token!))
          db.prepare('UPDATE users SET seen_at = ? WHERE id = ?').run(now, session.userId)
        }
        return byId(session.userId)
      }
      const all = list()
      return all.length === 1 ? all[0]! : null
    },

    config: (id: string) => object(id, 'config'),
    policy: (id: string) => object(id, 'policy'),
    setConfig (id: string, value: Record<string, unknown>): void { db.prepare('UPDATE users SET config = ? WHERE id = ?').run(JSON.stringify(value), id) },
    setPolicy (id: string, value: Record<string, unknown>): void { db.prepare('UPDATE users SET policy = ? WHERE id = ?').run(JSON.stringify(value), id) },

    /** `subject` is '' for the user, else what the values are about: 'work:…', 'list:…', 'display:…'. */
    meta (userId: string, subject: string): Record<string, unknown> {
      const rows = db.prepare('SELECT key, value FROM meta WHERE user_id = ? AND subject = ? ORDER BY key').all(userId, subject) as Array<{ key: string, value: string }>
      return Object.fromEntries(rows.map(r => [r.key, JSON.parse(r.value) as unknown]))
    },
    setMeta (userId: string, subject: string, key: string, value: unknown): void {
      if (!META_KEY.test(key) || key.length > 200 || subject.length > 500) throw new HttpError(400, 'A meta key is namespaced, like plugin.name')
      const text = JSON.stringify(value)
      if (text === undefined || Buffer.byteLength(text) > MAX_META_BYTES) throw new HttpError(400, 'A meta value is JSON of 64 KiB at most')
      const { count } = db.prepare('SELECT COUNT(*) AS count FROM meta WHERE user_id = ?').get(userId) as { count: number }
      if (count >= MAX_META_KEYS && !db.prepare('SELECT 1 FROM meta WHERE user_id = ? AND subject = ? AND key = ?').get(userId, subject, key)) throw new HttpError(409, 'This user has too many meta values')
      db.prepare('INSERT INTO meta (user_id, subject, key, value) VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET value = excluded.value').run(userId, subject, key, text)
    },
    removeMeta (userId: string, subject: string, key: string): void { db.prepare('DELETE FROM meta WHERE user_id = ? AND subject = ? AND key = ?').run(userId, subject, key) },

    /** The user's own lists and everyone's public ones. */
    lists: (userId: string): UserList[] => db.prepare(`${LIST} WHERE user_id = ? OR public = 1 ORDER BY created_at, id`).all(userId).map(listRow),
    /** A user has one watchlist: asking for another returns it. */
    createList (userId: string, { kind, name, public: isPublic }: { kind: unknown, name: unknown, public: unknown }): UserList {
      if (kind !== 'watchlist' && kind !== 'playlist') throw new HttpError(400, 'A list is a watchlist or a playlist')
      if (kind === 'watchlist') {
        const found = db.prepare(`${LIST} WHERE user_id = ? AND kind = 'watchlist'`).get(userId)
        if (found) return listRow(found)
      }
      const title = typeof name === 'string' && name.trim() ? name.trim().slice(0, 200) : kind === 'watchlist' ? 'Watchlist' : ''
      if (!title) throw new HttpError(400, 'Name the playlist')
      const id = randomBytes(16).toString('hex')
      db.prepare('INSERT INTO lists (id, user_id, kind, name, public, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, userId, kind, title, isPublic === true ? 1 : 0, Date.now())
      return listRow(db.prepare(`${LIST} WHERE id = ?`).get(id))
    },
    removeList (userId: string, id: string): void {
      ownList(userId, id)
      db.prepare('DELETE FROM lists WHERE id = ?').run(id)
    },
    addToList (userId: string, id: string, work: string): void {
      ownList(userId, id)
      if (!work || work.length > 500) throw new HttpError(400, 'Invalid item')
      db.prepare('INSERT OR IGNORE INTO list_items (list_id, work, position, added_at) SELECT ?, ?, COALESCE(MAX(position), 0) + 1, ? FROM list_items WHERE list_id = ?').run(id, work, Date.now(), id)
    },
    removeFromList (userId: string, id: string, work: string): void {
      ownList(userId, id)
      db.prepare('DELETE FROM list_items WHERE list_id = ? AND work = ?').run(id, work)
    },
  }
}

export type Users = ReturnType<typeof createUsers>
