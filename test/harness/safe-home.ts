// Loaded before every test file (bunfig.toml). Kiln's home is the source folder unless KILN_HOME names another, so a
// test that reached home.ts before setting it would read and write the real config, credentials and state. This
// names a throwaway folder first. A test that needs its own home still sets one before it loads Kiln's modules.

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.KILN_HOME ||= mkdtempSync(join(tmpdir(), 'kiln-test-home-'))
