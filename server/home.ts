import { homedir } from 'node:os'
import { join } from 'node:path'

/** Where Primer keeps everything: ~/.primer (PRIMER_HOME overrides). */
export const primerHome = () => process.env.PRIMER_HOME || join(homedir(), '.primer')
