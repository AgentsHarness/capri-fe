import { createContext } from 'react'
import type { HostSession } from '../api/types/sessions'

export type Overviews = Map<string, { rows?: HostSession[]; stale: boolean }>
export const HostOverviews = createContext<Overviews>(new Map())
