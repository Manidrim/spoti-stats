# spoti-stats

App Mistral (déployée avec le Mistral CLI) : chat avec l'API Mistral (`mistral-small-latest`, SDK TypeScript officiel) + statistiques Spotify (top artistes, top titres, écoutes récentes) via OAuth.

## Structure

- `server/` : serveur Express/Node standalone — sert l'interface (`public/`) et expose `/api/chat` (Mistral) et `/api/spotify/*` (OAuth PKCE + stats). La clé `MISTRAL_API_KEY` reste côté serveur.
- `mistral.json` : déclaration de l'app Mistral (module `server`, route `/`, port 3000).
- `deploy/docker/Dockerfile.server` : image du module.

## Développement local

```bash
cd server
cp .env.example .env   # renseigner MISTRAL_API_KEY et les identifiants Spotify
npm install
npm run dev            # http://localhost:3000
```

`mistral dev` (depuis la racine) démarre aussi le module via la stack locale Mistral.

## Déploiement sur Mistral Studio

```bash
git push origin HEAD   # mistral deploy build le commit poussé
mistral deploy         # nécessite `mistral login`
```

Puis publier l'environnement `production` dans le catalogue Apps (Vibe) depuis les paramètres de l'app dans Mistral Studio, ou avec `mistral apps publish`.

## Configuration requise en production (Studio > Secrets)

- `MISTRAL_API_KEY`
- `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET`
- `SPOTIFY_REDIRECT_URI` : `<URL publique de l'app déployée>/callback`, à enregistrer aussi dans les réglages de l'app Spotify sur [developer.spotify.com/dashboard](https://developer.spotify.com/dashboard)

Aucune valeur secrète n'est committée (`.env` est gitignoré).
