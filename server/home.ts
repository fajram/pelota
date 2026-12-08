import { homedir } from 'node:os'
import { join } from 'node:path'

/** Where Pelota keeps everything: ~/.pelota (PELOTA_HOME overrides). */
export const pelotaHome = () => process.env.PELOTA_HOME || join(homedir(), '.pelota')
