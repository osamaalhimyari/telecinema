import { test } from '@japa/runner'
import { fileURLToPath } from 'node:url'

/*
 * TopCinema: which title is meant (dune → Dune 2021, not Dune Part Three).
 * The cases are in topcinema_match.cases.mjs, which also runs alone with node.
 */
const file: string = new URL('./topcinema_match.cases.mjs', import.meta.url).href
const { cases } = (await import(file)) as { cases: [string, () => void][] }

test.group(`Sources · topcinema match (${fileURLToPath(file).split(/[\\/]/).pop()})`, () => {
  for (const [name, run] of cases) test(name, () => run())
})
