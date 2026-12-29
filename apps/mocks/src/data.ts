// Sample data: Blender open movies, and made-up release facts.
export interface Title { id: string, name: string, year: number, minutes: number, genre: string, blurb: string }

export const TITLES: Title[] = [
  { id: 'sintel', name: 'Sintel', year: 2010, minutes: 15, genre: 'Fantasy', blurb: 'A young wanderer crosses mountains and deserts looking for the small dragon she raised.' },
  { id: 'tears', name: 'Tears of Steel', year: 2012, minutes: 12, genre: 'Science fiction', blurb: 'In a future Amsterdam, a group of scientists tries to undo one bad breakup to save the world.' },
  { id: 'bunny', name: 'Big Buck Bunny', year: 2008, minutes: 10, genre: 'Comedy', blurb: 'A large and gentle rabbit has had enough of three rodents and plans his answer.' },
  { id: 'spring', name: 'Spring', year: 2019, minutes: 8, genre: 'Fantasy', blurb: 'A shepherd girl and her dog face ancient spirits to bring the next season.' },
  { id: 'cosmos', name: 'Cosmos Laundromat', year: 2015, minutes: 12, genre: 'Comedy', blurb: 'On a lonely island, a sheep meets a salesman who offers him any life he likes.' },
  { id: 'sprite', name: 'Sprite Fright', year: 2021, minutes: 10, genre: 'Horror comedy', blurb: 'Rowdy teenagers in a forest learn that the little locals do not like litter.' },
  { id: 'elephants', name: 'Elephants Dream', year: 2006, minutes: 11, genre: 'Surreal', blurb: 'Two people explore a strange machine that only one of them can see.' },
  { id: 'charge', name: 'Charge', year: 2022, minutes: 4, genre: 'Action', blurb: 'An old man breaks into a guarded factory to steal the energy he needs.' },
]

export const byId = (id: string): Title => TITLES.find(t => t.id === id) ?? TITLES[0]!

export const RELEASES = [
  { quality: '1080p', codec: 'H.264', audio: 'AAC 5.1', size: '1.1 GB', seeds: 84, plays: 'Plays directly' },
  { quality: '2160p', codec: 'HEVC HDR', audio: 'AC3 5.1', size: '6.4 GB', seeds: 31, plays: 'Plays directly' },
  { quality: '720p', codec: 'H.264', audio: 'AAC 2.0', size: '420 MB', seeds: 52, plays: 'Plays directly' },
  { quality: '1080p', codec: 'AV1', audio: 'Opus 2.0', size: '610 MB', seeds: 9, plays: 'Server converts' },
]
