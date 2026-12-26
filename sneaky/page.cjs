// Renders structs-webapp's pages to static HTML, with the Sneaky Produnktions overlay
// applied: the game (templates/game/index.html.twig on templates/base.html.twig)
// and the public Sector Blitz leaderboard (templates/sector_blitz/index.html.twig),
// once for /sector-blitz and once per sector, as webapp's routes serve it, for
// the latest contest. The pages of one contest (/sector-blitz/contest/<contest>)
// can't be rendered ahead, for any contest number, and are not served.
//
// Only what those templates use is understood: blocks, comments, path() of
// their routes, the sector, the asset() calls and the included preview tags. Anything else
// Twig-shaped stops the build, so a template change upstream is noticed rather
// than shipped half-rendered.
//
// webapp also serves robots.txt and sitemap.xml from templates, since they
// name the host: they are rendered here too, for this site's.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {UPSTREAM_SRC, patch} = require('./overlay.cjs');

const BASE = 'templates/base.html.twig';
const GAME = 'templates/game/index.html.twig';
const LEADERBOARD = 'templates/sector_blitz/index.html.twig';
const META = 'templates/_page_meta.html.twig';
const ROBOTS = 'templates/crawler/robots.txt.twig';
const SITEMAP = 'templates/crawler/sitemap.xml.twig';
const LEADERBOARD_CONTROLLER = 'src/Controller/SectorBlitzController.php';
const BLOCK = /{%\s*block\s+(\w+)\s*%}([\s\S]*?){%\s*endblock\s*%}/g;

// Symfony's routes, as this site serves them.
const ROUTES = {app_game: '/', app_sector_blitz: '/sector-blitz', app_sitemap: '/sitemap.xml'};

// A page's search and link preview tags, included with its title and description.
const INCLUDE_META = /{{\s*include\('_page_meta\.html\.twig',\s*{\s*title:\s*'([^']*)',\s*description:\s*'([^']*)',?\s*},\s*with_context\s*=\s*false\)\s*}}/g;

// The game's description; the leaderboard's template gives its own.
const DESCRIPTION = "The Sneaky Produnktions Structs Guild.";

// This site's own address, as its guild.json gives it: link previews,
// robots.txt and the sitemap need absolute URLs.
const ORIGIN = 'https://' + JSON.parse(fs.readFileSync(path.join(__dirname, 'public/guild.json'), 'utf8')).guild.webapp;

const HEAD = `<link rel="icon" href="/favicon.ico" sizes="48x48">
        <link rel="icon" type="image/png" href="/sneaky/img/favicon-32x32.png" sizes="32x32">
        <link rel="apple-touch-icon" href="/sneaky/img/apple-touch-icon.png">
        <link rel="stylesheet" href="/sneaky/sneaky.css">
    </head>`;

function read(rel, stale) {
  const result = patch(rel, fs.readFileSync(path.join(UPSTREAM_SRC, rel), 'utf8'));
  result.stale.forEach(text => stale.push(`${rel} no longer contains ${JSON.stringify(text)}`));
  return result.code.replace(/{#[\s\S]*?#}/g, '');
}

/**
 * @param {string} indexBundle the built entry, relative to the site root
 * @return {{html: string, stale: string[], dependencies: string[]}}
 */
function renderPage(indexBundle) {
  const stale = [];
  const child = read(GAME, stale);
  const blocks = {};
  for (const [, name, body] of child.matchAll(BLOCK)) {
    blocks[name] = body;
  }

  // The preview tags carry this guild's title (the patched title block) and description.
  const html = finish(read(BASE, stale)
    .replace(BLOCK, (match, name, fallback) => blocks[name] ?? fallback)
    .replace(INCLUDE_META, () => meta(stale, (blocks.title ?? '').trim(), DESCRIPTION, ROUTES.app_game))
    .replace(/{{\s*asset\('js\/index\.js',\s*'webpack'\)\s*}}/g, '/' + indexBundle));

  const dependencies = [BASE, GAME, META].map(rel => path.join(UPSTREAM_SRC, rel));
  return {html, stale, dependencies};
}

/** @return {string[]} the sectors with a page of their own, from the route's requirement */
function leaderboardSectors() {
  const controller = fs.readFileSync(path.join(UPSTREAM_SRC, LEADERBOARD_CONTROLLER), 'utf8');
  const requirement = controller.match(/const string SECTOR\s*=\s*'([\d|]+)'/);
  if (!requirement) {
    throw new Error(`sneaky: page: no sector requirement in ${LEADERBOARD_CONTROLLER}`);
  }
  return requirement[1].split('|');
}

/**
 * @param {string} bundle the built sectorBlitz entry, relative to the site root
 * @return {{pages: Object<string, string>, stale: string[], dependencies: string[]}} html by output path
 */
function renderLeaderboard(bundle) {
  const stale = [];
  const template = read(LEADERBOARD, stale)
    .replace(/{{\s*path\('(\w+)'\)\s*}}/g, (match, route) => {
      if (!(route in ROUTES)) throw new Error(`sneaky: page: unknown route ${route}`);
      return ROUTES[route];
    })
    // Every page here is the latest contest's.
    .replace(/{{\s*contest\s*\?\?\s*''\s*}}/g, '')
    .replace(/{{\s*contest\s*\?\s*path\('app_sector_blitz_contest',\s*{contest:\s*contest}\)\s*:\s*path\('app_sector_blitz'\)\s*}}/g, ROUTES.app_sector_blitz)
    .replace(/{{\s*asset\('js\/sectorBlitz\.js',\s*'webpack'\)\s*}}/g, '/' + bundle);
  const page = sector => finish(template
    .replace(/{{\s*sector\s*\?\?\s*''\s*}}/g, sector)
    .replace(INCLUDE_META, (match, title, description) =>
      meta(stale, title, description, ROUTES.app_sector_blitz + (sector && `/${sector}`))));
  const pages = {'sector-blitz/index.html': page('')};
  for (const sector of leaderboardSectors()) {
    pages[`sector-blitz/${sector}/index.html`] = page(sector);
  }
  const dependencies = [LEADERBOARD, LEADERBOARD_CONTROLLER, META].map(rel => path.join(UPSTREAM_SRC, rel));
  return {pages, stale, dependencies};
}

/**
 * webapp's search and link preview tags (templates/_page_meta.html.twig) for
 * the page this site serves at `pathInfo`. A static page has no query string
 * to give og:url.
 */
function meta(stale, title, description, pathInfo) {
  const values = {
    title,
    description,
    origin: ORIGIN,
    'origin ~ app.request.pathInfo': ORIGIN + pathInfo,
    'origin ~ app.request.requestUri': ORIGIN + pathInfo,
  };
  return read(META, stale)
    .replace(/{%\s*set origin = 'https:\/\/' ~ app\.request\.httpHost\s*%}/, '')
    .replace(/{{\s*([^{}]+?)\s*}}/g, (match, expression) => values[expression] ?? match)
    .trim()
    .split('\n').join('\n        ');
}

/** As webapp's ContentVersionStrategy: a stylesheet's URL changes with its content. */
function stylesheet(rel) {
  const file = [path.join(__dirname, 'public', rel), path.join(UPSTREAM_SRC, 'public', rel)].find(candidate => fs.existsSync(candidate));
  if (!file) {
    throw new Error(`sneaky: page: no stylesheet ${rel}`);
  }
  return `/${rel}?v=${crypto.createHash('md5').update(fs.readFileSync(file)).digest('hex').slice(0, 8)}`;
}

/** @param {string} text a rendered template @return {string} */
function rendered(text) {
  const leftover = text.match(/{[{%][\s\S]*?[}%]}/);
  if (leftover) {
    throw new Error(`sneaky: page: unrendered Twig ${JSON.stringify(leftover[0])}`);
  }
  return text;
}

/**
 * robots.txt and sitemap.xml, which webapp serves from templates.
 *
 * @return {{pages: Object<string, string>, stale: string[], dependencies: string[]}} text by output path
 */
function renderCrawler() {
  const stale = [];
  const route = (match, name) => {
    if (!(name in ROUTES)) throw new Error(`sneaky: page: unknown route ${name}`);
    return ORIGIN + ROUTES[name];
  };
  const robots = read(ROBOTS, stale)
    .replace(/https:\/\/{{\s*app\.request\.httpHost\s*}}{{\s*path\('(\w+)'\)\s*}}/g, route);
  // The leaderboard is always built here, whatever webapp's feature flag says.
  const sitemap = read(SITEMAP, stale)
    .replace(/{%\s*set origin = 'https:\/\/' ~ app\.request\.httpHost\s*%}\n?/, '')
    .replace(/{%\s*if constant\('App\\\\Constant\\\\FeatureFlags::SECTOR_BLITZ'\)\s*%}\n?/, '')
    .replace(/{%\s*endif\s*%}\n?/, '')
    .replace(/{{\s*origin ~ path\('(\w+)'\)\s*}}/g, route);
  const pages = {
    'robots.txt': rendered(robots).trimStart(),
    'sitemap.xml': rendered(sitemap).replace(/\n{2,}/g, '\n'),
  };
  const dependencies = [ROBOTS, SITEMAP].map(rel => path.join(UPSTREAM_SRC, rel));
  return {pages, stale, dependencies};
}

/** Links the stylesheets, adds the icons and the overlay's styles, and checks that no Twig is left. */
function finish(html) {
  html = html
    .replace(/{{\s*asset\('(css\/[\w\/.-]+)'\)\s*}}/g, (match, rel) => stylesheet(rel))
    .replace('</head>', HEAD);
  return rendered(html);
}

module.exports = {renderPage, renderLeaderboard, renderCrawler};
