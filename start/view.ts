/*
| Edge globals shared by the admin views.
*/
import edge from 'edge.js'
import { formatDate } from '#services/format_date'

edge.global('formatDate', formatDate)
