// Users. There are no passwords yet: choosing one says whose history a browser or app uses.

export interface User {
  /** 32 hex characters. */
  id: string
  name: string
  /** Which of the faces drawn from their name, below FACES. */
  face: number
}

/** Three animals, three robots and three pixel heads. */
export const FACES = 9

/** GET /api/users: everyone, and who this browser is. `current` is null until one of several is chosen. */
export interface UsersResponse {
  users: User[]
  current: string | null
}

export type UserListKind = 'watchlist' | 'playlist'

/** GET /api/lists: the user's lists and everyone's public ones. */
export interface UserList {
  id: string
  userId: string
  kind: UserListKind
  name: string
  public: boolean
  /** Films and episodes by their work key, in order. */
  items: string[]
}
