// Where Kiln keeps what belongs to one machine: kiln.config.json,
// kiln.local.json, .env and the state/ folder.
//
// That is the folder these source files are in, unless the environment
// variable KILN_HOME names another one. The tests set it to a throwaway folder,
// so they never read or write the real config, credentials or state. The code
// itself, node_modules and packs/ are always read from the source folder.

import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

export const KILN_HOME = process.env.KILN_HOME || dirname(fileURLToPath(import.meta.url))
