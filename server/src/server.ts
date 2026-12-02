import express from "express";
import cookieParser from "cookie-parser";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Mistral } from "@mistralai/mistralai";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PORT = Number(process.env.PORT ?? 3000);
const MISTRAL_API_KEY = process.env.MISTRAL_API_KEY ?? "";
const SPOTIFY_CLIENT_ID = process.env.SPOTIFY_CLIENT_ID ?? "";
const SPOTIFY_CLIENT_SECRET = process.env.SPOTIFY_CLIENT_SECRET ?? "";
const SPOTIFY_REDIRECT_URI =
  process.env.SPOTIFY_REDIRECT_URI ?? `http://localhost:${PORT}/callback`;

const SPOTIFY_SCOPES = [
  "user-read-private",
  "user-read-email",
  "user-top-read",
  "user-read-recently-played",
].join(" ");

if (!MISTRAL_API_KEY) {
  console.warn("[warn] MISTRAL_API_KEY manquante : le chat ne fonctionnera pas.");
}
if (!SPOTIFY_CLIENT_ID || !SPOTIFY_CLIENT_SECRET) {
  console.warn("[warn] Identifiants Spotify manquants : les stats ne fonctionneront pas.");
}

const mistral = new Mistral({ apiKey: MISTRAL_API_KEY });

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use(express.static(path.join(__dirname, "..", "public")));

type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

app.post("/api/chat", async (req, res) => {
  const messages = req.body?.messages;
  if (!Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ error: "messages requis (tableau non vide)" });
  }
  for (const m of messages as ChatMessage[]) {
    if (!m?.role || typeof m?.content !== "string") {
      return res.status(400).json({ error: "chaque message doit avoir role et content" });
    }
  }
  try {
    const completion = await mistral.chat.complete({
      model: "mistral-small-latest",
      messages: messages as ChatMessage[],
    });
    const reply = completion.choices?.[0]?.message?.content ?? "";
    res.json({ reply });
  } catch (err) {
    console.error(err);
    res.status(502).json({ error: "Erreur lors de l'appel à l'API Mistral" });
  }
});

interface SpotifySession {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

const sessions = new Map<string, SpotifySession>();
const pendingAuth = new Map<string, { verifier: string }>();

function base64Url(buffer: Buffer): string {
  return buffer.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

app.get("/api/spotify/login", (req, res) => {
  const state = crypto.randomBytes(16).toString("hex");
  const verifier = base64Url(crypto.randomBytes(48));
  const challenge = base64Url(crypto.createHash("sha256").update(verifier).digest());
  pendingAuth.set(state, { verifier });

  const params = new URLSearchParams({
    client_id: SPOTIFY_CLIENT_ID,
    response_type: "code",
    redirect_uri: SPOTIFY_REDIRECT_URI,
    scope: SPOTIFY_SCOPES,
    state,
    code_challenge_method: "S256",
    code_challenge: challenge,
  });
  res.redirect(`https://accounts.spotify.com/authorize?${params.toString()}`);
});

app.get("/callback", async (req, res) => {
  const { code, state, error } = req.query as Record<string, string | undefined>;
  if (error || !code || !state) {
    return res.status(400).send(`Autorisation Spotify refusée ou invalide (${error ?? "pas de code"})`);
  }
  const pending = pendingAuth.get(state);
  if (!pending) {
    return res.status(400).send("État OAuth inconnu ou expiré, réessayez.");
  }
  pendingAuth.delete(state);

  const tokenRes = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: `Basic ${Buffer.from(`${SPOTIFY_CLIENT_ID}:${SPOTIFY_CLIENT_SECRET}`).toString("base64")}`,
    },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: SPOTIFY_REDIRECT_URI,
      code_verifier: pending.verifier,
    }),
  });
  if (!tokenRes.ok) {
    return res.status(502).send("Échec de l'échange du code contre un token Spotify.");
  }
  const token = (await tokenRes.json()) as {
    access_token: string;
    refresh_token: string;
    expires_in: number;
  };

  const sid = crypto.randomBytes(16).toString("hex");
  sessions.set(sid, {
    accessToken: token.access_token,
    refreshToken: token.refresh_token,
    expiresAt: Date.now() + token.expires_in * 1000,
  });
  res.cookie("sid", sid, { httpOnly: true, sameSite: "lax" });
  res.redirect("/");
});

async function spotifyFetch(sid: string, spotifyPath: string): Promise<Response> {
  const session = sessions.get(sid);
  if (!session) throw new Error("not-authenticated");

  if (Date.now() > session.expiresAt - 60_000) {
    const tokenRes = await fetch("https://accounts.spotify.com/api/token", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: `Basic ${Buffer.from(`${SPOTIFY_CLIENT_ID}:${SPOTIFY_CLIENT_SECRET}`).toString("base64")}`,
      },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: session.refreshToken,
      }),
    });
    if (!tokenRes.ok) throw new Error("not-authenticated");
    const token = (await tokenRes.json()) as { access_token: string; expires_in: number; refresh_token?: string };
    session.accessToken = token.access_token;
    if (token.refresh_token) session.refreshToken = token.refresh_token;
    session.expiresAt = Date.now() + token.expires_in * 1000;
  }

  return fetch(`https://api.spotify.com/v1${spotifyPath}`, {
    headers: { Authorization: `Bearer ${session.accessToken}` },
  });
}

app.get("/api/spotify/stats", async (req, res) => {
  const sid = req.cookies?.sid as string | undefined;
  if (!sid || !sessions.has(sid)) {
    return res.status(401).json({ error: "non connecté à Spotify" });
  }
  try {
    const [profileRes, topArtistsRes, topTracksRes, recentRes] = await Promise.all([
      spotifyFetch(sid, "/me"),
      spotifyFetch(sid, "/me/top/artists?time_range=medium_term&limit=10"),
      spotifyFetch(sid, "/me/top/tracks?time_range=medium_term&limit=10"),
      spotifyFetch(sid, "/me/player/recently-played?limit=10"),
    ]);

    if (profileRes.status === 401) {
      return res.status(401).json({ error: "session Spotify expirée, reconnectez-vous" });
    }

    const profile = (await profileRes.json()) as { display_name?: string };
    const artists = ((await topArtistsRes.json()) as { items: unknown[] }).items ?? [];
    const tracks = ((await topTracksRes.json()) as { items: unknown[] }).items ?? [];
    const recent = ((await recentRes.json()) as { items: unknown[] }).items ?? [];

    res.json({ profile: profile.display_name ?? "", topArtists: artists, topTracks: tracks, recentlyPlayed: recent });
  } catch (err) {
    if ((err as Error).message === "not-authenticated") {
      return res.status(401).json({ error: "non connecté à Spotify" });
    }
    console.error(err);
    res.status(502).json({ error: "Erreur lors de l'appel à l'API Spotify" });
  }
});

app.get("/api/spotify/logout", (req, res) => {
  const sid = req.cookies?.sid as string | undefined;
  if (sid) sessions.delete(sid);
  res.clearCookie("sid");
  res.json({ ok: true });
});

app.listen(PORT, () => {
  console.log(`Serveur démarré sur http://localhost:${PORT}`);
});
