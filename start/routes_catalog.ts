/*
|--------------------------------------------------------------------------
| Catalogue routes for the website's Browse / title pages
|--------------------------------------------------------------------------
|
| Server-side pass-throughs for sources a browser cannot call directly
| (no CORS), used by the website's Browse, title and source-picker pages.
| Signed-in website users only. All GET (the `/api/*` CSRF exemption is not
| needed) and each one talks to a single fixed upstream.
*/
import router from '@adonisjs/core/services/router'
import { middleware } from '#start/kernel'

const CatalogController = () => import('#controllers/catalog_controller')

router
  .group(() => {
    router.get('/imdb/episodes', [CatalogController, 'imdbEpisodes']).as('catalog.imdbEpisodes')
    router.get('/cinema/list', [CatalogController, 'cinemaList']).as('catalog.cinemaList')
    router.get('/cinema/search', [CatalogController, 'cinemaSearch']).as('catalog.cinemaSearch')
    router.get('/cinema/title/:type/:id', [CatalogController, 'cinemaTitle']).as('catalog.cinemaTitle')
    router.get('/cinema/season/:id', [CatalogController, 'cinemaSeason']).as('catalog.cinemaSeason')
  })
  .prefix('/api/catalog')
  .use(middleware.webAuth())
